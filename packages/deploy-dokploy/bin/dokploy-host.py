"""Executed over SSH on Dokploy hosts. All credentials stay in memory."""
from contextlib import ExitStack, contextmanager, nullcontext
from datetime import datetime, timezone
import base64
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

DIGEST_RE = re.compile(r'^sha256:[0-9a-f]{64}$')
REVISION_RE = re.compile(r'^[a-f0-9]{40}$')
SOURCE_RE = re.compile(r'^[a-z0-9-]+$')
ACTOR_RE = re.compile(r'^[A-Za-z0-9._:@/-]{1,64}$')
HISTORY_FIELDS = ('action', 'outcome', 'service', 'actor', 'source', 'provenance', 'revision', 'from', 'to', 'deployTitle', 'error')


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def docker(*args):
    res = subprocess.run(['docker', *args], text=True, capture_output=True, timeout=45)
    if res.returncode != 0:
        raise subprocess.CalledProcessError(res.returncode, res.args, output=res.stdout, stderr=res.stderr)
    return res.stdout.strip()


def dokploy(compose_id, method='one', **body):
    url = 'http://127.0.0.1:3000/api/compose.' + method
    payload = None
    if method == 'one':
        url += '?composeId=' + urllib.parse.quote(compose_id, safe='')
    else:
        payload = json.dumps(dict(composeId=compose_id, **body)).encode()
    key = Path('/etc/yunlefun/dokploy-api.token').read_text().strip()
    request = urllib.request.Request(url, payload, {'x-api-key': key, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response) if method == 'one' else None


def _strip_yaml_scalar(value):
    val = value.strip()
    if not val or val.startswith('#'):
        return ''
    if val[0] in ('"', "'"):
        quote = val[0]
        end = val.find(quote, 1)
        if end != -1:
            return val[1:end]
        return val.strip(quote)
    comment_idx = val.find(' #')
    if comment_idx != -1:
        val = val[:comment_idx].rstrip()
    return val


def parse_compose_services(raw):
    """Extract per-service metadata and image line locations from Docker Compose YAML."""
    lines = raw.splitlines(keepends=True)
    services_idx = None
    for idx, line in enumerate(lines):
        if re.match(r'^services:\s*(?:#.*)?$', line.rstrip('\r\n')):
            services_idx = idx
            break
    check(services_idx is not None, 'Missing top-level services block in Compose')

    svc_indent = None
    svc_blocks = []
    cur_name = None
    cur_start = None
    end_idx = len(lines)

    for idx in range(services_idx + 1, len(lines)):
        stripped_eol = lines[idx].rstrip('\r\n')
        stripped = stripped_eol.strip()
        if not stripped or stripped.startswith('#'):
            continue
        indent = len(stripped_eol) - len(stripped_eol.lstrip(' '))
        if indent == 0:
            end_idx = idx
            break
        if svc_indent is None:
            svc_indent = indent
        if indent == svc_indent:
            m = re.match(r'^([A-Za-z0-9_.-]+):\s*(?:#.*)?$', stripped)
            check(m is not None, f'Unexpected line in services block: {stripped}')
            if cur_name is not None:
                svc_blocks.append((cur_name, cur_start, idx))
            cur_name = m.group(1)
            cur_start = idx

    if cur_name is not None:
        svc_blocks.append((cur_name, cur_start, end_idx))

    check(svc_blocks, 'No services defined in Compose')

    parsed = {}
    for svc_name, start, stop in svc_blocks:
        prop_indent = None
        info = {
            'image': None,
            'image_line_idx': None,
            'pull_policy': None,
            'container_name': None,
            'env_files': [],
        }
        idx = start + 1
        while idx < stop:
            stripped_eol = lines[idx].rstrip('\r\n')
            stripped = stripped_eol.strip()
            if not stripped or stripped.startswith('#'):
                idx += 1
                continue
            indent = len(stripped_eol) - len(stripped_eol.lstrip(' '))
            if prop_indent is None:
                prop_indent = indent
            if indent != prop_indent:
                idx += 1
                continue

            m = re.match(r'^([A-Za-z0-9_.-]+):(.*)$', stripped)
            if not m:
                idx += 1
                continue
            key, rest = m.group(1), m.group(2)
            val = _strip_yaml_scalar(rest)

            if key == 'image':
                check(info['image_line_idx'] is None, f'Multiple image entries in service {svc_name}')
                check(bool(val), f'Empty image in service {svc_name}')
                info['image'] = val
                info['image_line_idx'] = idx
            elif key == 'pull_policy':
                info['pull_policy'] = val
            elif key == 'container_name':
                info['container_name'] = val
            elif key == 'env_file':
                if val:
                    info['env_files'].append(val)
                else:
                    sub = idx + 1
                    while sub < stop:
                        sub_eol = lines[sub].rstrip('\r\n')
                        sub_stripped = sub_eol.strip()
                        if not sub_stripped or sub_stripped.startswith('#'):
                            sub += 1
                            continue
                        sub_indent = len(sub_eol) - len(sub_eol.lstrip(' '))
                        if sub_indent < prop_indent or (sub_indent == prop_indent and not sub_stripped.startswith('-')):
                            break
                        item_path = None
                        if sub_stripped.startswith('-'):
                            item_rest = sub_stripped[1:].strip()
                            pm = re.match(r'^path:\s*(.+)$', item_rest)
                            if pm:
                                item_path = _strip_yaml_scalar(pm.group(1))
                            elif not re.match(r'^(?:format|required):\s*', item_rest):
                                item_path = _strip_yaml_scalar(item_rest)
                        else:
                            pm = re.match(r'^path:\s*(.+)$', sub_stripped)
                            if pm:
                                item_path = _strip_yaml_scalar(pm.group(1))
                        if item_path:
                            info['env_files'].append(item_path)
                        sub += 1
                    idx = sub
                    continue
            idx += 1

        parsed[svc_name] = info
    return parsed


def replace_service_images(raw, target_services, local_repo, old_ref, new_ref):
    """Replace `image:` only inside `target_services`, preserving sibling services byte-for-byte."""
    check(target_services and len(set(target_services)) == len(target_services), 'Invalid target services')
    if new_ref != old_ref:
        check(re.fullmatch(re.escape(local_repo) + r':[a-zA-Z0-9_.-]+', new_ref), 'Invalid target image tag')

    parsed = parse_compose_services(raw)
    lines = raw.splitlines(keepends=True)
    replaced = 0

    for svc in target_services:
        check(svc in parsed, f'Missing service {svc} in Dokploy composeFile')
        meta = parsed[svc]
        check(meta['pull_policy'] == 'never', f'Service {svc} must set pull_policy: never')
        check(meta['image'] == old_ref, f'Dokploy composeFile ({meta["image"]}) and running image ({old_ref}) differ for {svc}')
        idx = meta['image_line_idx']
        check(idx is not None, f'Missing image line in {svc}')
        if new_ref != old_ref:
            line = lines[idx]
            eol = '\r\n' if line.endswith('\r\n') else ('\n' if line.endswith('\n') else '')
            indent_match = re.match(r'^(\s*image:\s*)', line)
            check(indent_match is not None, f'Unexpected image line format in {svc}')
            lines[idx] = f'{indent_match.group(1)}{new_ref}{eol}'
        replaced += 1

    check(replaced == len(target_services), 'Image replacement count mismatch')
    if new_ref == old_ref:
        return raw

    changed = ''.join(lines)
    after = parse_compose_services(changed)
    for svc, before_meta in parsed.items():
        if svc in target_services:
            check(after[svc]['image'] == new_ref, f'Failed to update image in {svc}')
        else:
            check(after[svc] == before_meta, f'Unexpected modification to sibling service {svc}')
    return changed


def _json_path(data, path):
    cur = data
    for key in path.split('.'):
        if not isinstance(cur, dict) or key not in cur:
            raise RuntimeError(f'Missing JSON field: {path}')
        cur = cur[key]
    return cur


def _http_call(url, method='GET', headers=None, body=None, timeout=6):
    payload = body.encode() if isinstance(body, str) else body
    request = urllib.request.Request(url, data=payload, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as res:
            return res.status, res.headers, res.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.headers, exc.read()


def run_probes(cfg):
    for probe in cfg.get('probes') or []:
        ptype = probe['type']
        timeout = probe.get('timeoutSeconds', 10)
        if ptype == 'http':
            expected = probe.get('expectedStatus', 200)
            expected_list = expected if isinstance(expected, list) else [expected]
            status, res_headers, body = _http_call(
                probe['url'],
                method=probe.get('method', 'GET'),
                headers=probe.get('headers') or {},
                body=probe.get('body'),
                timeout=timeout,
            )
            check(status in expected_list, f'Probe {probe["url"]} returned HTTP {status}, expected {expected_list}')
            for h_key, h_val in (probe.get('expectedHeaders') or {}).items():
                check(res_headers.get(h_key) == h_val, f'Probe header mismatch for {h_key} on {probe["url"]}')
            if probe.get('jsonAssert'):
                data = json.loads(body.decode('utf-8'))
                for field_path, expected_val in probe['jsonAssert'].items():
                    actual = _json_path(data, field_path)
                    check(actual == expected_val, f'Probe JSON mismatch for {field_path} on {probe["url"]}')
        elif ptype == 'docker-exec':
            subprocess.check_call(
                ['docker', 'exec', probe['container'], *probe['command']],
                timeout=timeout,
                stdout=subprocess.DEVNULL,
            )
        else:
            raise RuntimeError(f'Unknown probe type: {ptype}')


def live(cfg):
    config = dokploy(cfg['composeId'])
    check(
        config.get('appName') == cfg['appName']
        and config.get('composeId') == cfg['composeId']
        and not config.get('pullImages')
        and config.get('sourceType') == 'raw'
        and config.get('composeStatus') == 'done'
        and not any(row['status'] in ('running', 'queued', 'pending') for row in (config.get('deployments') or [])),
        'Dokploy not ready',
    )
    raw = config.get('composeFile') or ''
    parsed = parse_compose_services(raw)
    containers_cfg = cfg.get('containers') or {}

    refs = set()
    iids = set()
    discovered_env_files = []

    for svc in cfg['composeServices']:
        check(svc in parsed, f'Missing service {svc} in Dokploy composeFile')
        meta = parsed[svc]
        svc_container = containers_cfg.get(svc) or {}
        cname = svc_container.get('name') or meta.get('container_name') or f'{cfg["appName"]}-{svc}-1'
        health_mode = svc_container.get('health', 'docker')

        running = [
            line.strip()
            for line in docker(
                'ps',
                '--filter', 'label=com.docker.compose.project=' + cfg['appName'],
                '--filter', 'label=com.docker.compose.service=' + svc,
                '--format', '{{.Names}}',
            ).splitlines()
            if line.strip()
        ]
        check(running == [cname], f'Unexpected replicas for {svc}: {running} (expected {[cname]})')

        info = json.loads(docker('inspect', cname))[0]
        ref = info['Config']['Image']
        iid = info['Image']
        state = info['State']
        check(state.get('Status') == 'running', f'Container {cname} not running: {state.get("Status")}')
        if health_mode == 'docker':
            hc_status = (state.get('Health') or {}).get('Status')
            check(hc_status == 'healthy', f'Container {cname} unhealthy: {hc_status}')
        check(docker('image', 'inspect', '-f', '{{.Id}}', ref) == iid, f'Retagged or missing local image {ref}')

        refs.add(ref)
        iids.add(iid)
        for env_path in meta['env_files']:
            if env_path not in discovered_env_files:
                discovered_env_files.append(env_path)

    check(len(refs) == 1 and len(iids) == 1, f'Target services out of sync: refs={sorted(refs)}')
    ref = next(iter(refs))
    iid = next(iter(iids))
    replace_service_images(raw, cfg['composeServices'], cfg['localRepo'], ref, ref)

    env_files = list(cfg['envFiles']) if cfg.get('envFiles') is not None else discovered_env_files
    env_bytes = b''.join(Path(p).read_bytes() for p in env_files)
    fingerprint = hashlib.sha256(raw.encode() + env_bytes + (config.get('env') or '').encode()).hexdigest()
    return dict(ref=ref, imageId=iid, fingerprint=fingerprint), raw, env_files


def save(state_dir, name, data):
    dest = state_dir / name
    tmp = dest.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, indent=2) + '\n')
    tmp.replace(dest)


def _resolve_actor(d):
    raw = d.get('actor')
    if raw is None or raw == '':
        return 'unknown'
    check(isinstance(raw, str) and ACTOR_RE.fullmatch(raw), 'Invalid actor')
    return raw


def _safe_error(exc):
    """Map exceptions to allowlisted error codes without leaking secrets, env vars, or command args."""
    if isinstance(exc, subprocess.TimeoutExpired):
        return 'command_timeout'
    if isinstance(exc, subprocess.CalledProcessError):
        return f'command_exit_{exc.returncode}'
    if isinstance(exc, OSError):
        return f'os_error_{exc.errno}' if exc.errno is not None else 'os_error'
    if isinstance(exc, RuntimeError):
        msg = str(exc)
        for prefix, code in (
            ('Invalid candidate identity', 'invalid_candidate_identity'),
            ('Insufficient disk space', 'insufficient_disk_space'),
            ('Local image provenance mismatch', 'local_image_provenance_mismatch'),
            ('Image provenance mismatch', 'image_provenance_mismatch'),
            ('Unexpected remoteImage repository', 'unexpected_remote_image'),
            ('Missing remote image repository', 'missing_remote_image'),
            ('Smoke timeout', 'smoke_timeout'),
            ('Isolated container failed', 'smoke_container_failed'),
            ('Production changed during preparation', 'production_drift'),
            ('Concurrent change', 'concurrent_change'),
            ('Another drain is active', 'drain_already_active'),
            ('Could not verify admission block', 'drain_block_unverified'),
            ('Active players or rooms', 'drain_active_traffic'),
            ('Deployment failed', 'deployment_failed'),
            ('Deployment not verified', 'deployment_unverified'),
            ('Restored deployment fingerprint or image mismatch', 'rollback_mismatch'),
            ('Sibling container changed unexpectedly', 'sibling_container_changed'),
            ('Target tag changed or no longer cached', 'target_tag_mismatch'),
            ('Stale approval or no change', 'stale_approval'),
            ('Dokploy not ready', 'dokploy_not_ready'),
            ('Unfinished pending operation exists', 'pending_operation_exists'),
        ):
            if msg.startswith(prefix):
                return code
        m = re.match(r'^Docker pull HTTP (\d{3})\b', msg)
        if m:
            return f'docker_pull_http_{m.group(1)}'
        m = re.match(r'^Capacity probe HTTP (\d{3})\b', msg)
        if m:
            return f'capacity_probe_http_{m.group(1)}'
        m = re.match(r'^Probe \S+ returned HTTP (\d{3})\b', msg)
        if m:
            return f'probe_http_{m.group(1)}'
        if msg.startswith('Docker pull failed'):
            return 'docker_pull_failed'
        if msg.startswith('Probe header mismatch'):
            return 'probe_header_mismatch'
        if msg.startswith('Probe JSON mismatch'):
            return 'probe_json_mismatch'
        if msg.startswith('Unknown probe type'):
            return 'unknown_probe_type'
        if msg.startswith('Unknown smoke mode'):
            return 'unknown_smoke_mode'
    return exc.__class__.__name__


def _append_history(state_dir, entry):
    record = {'timestamp': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')}
    for key in HISTORY_FIELDS:
        val = entry.get(key)
        if val is not None:
            record[key] = val
    line = (json.dumps(record, separators=(',', ':')) + '\n').encode('utf-8')
    history_path = state_dir / 'history.jsonl'
    fd = os.open(history_path, os.O_RDWR | os.O_CREAT, 0o600)
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, 'r+b') as f:
        f.seek(0, os.SEEK_END)
        size = f.tell()
        if size > 0:
            f.seek(size - 1)
            if f.read(1) != b'\n':
                f.write(b'\n')
        f.write(line)
        f.flush()


def _record_history_best_effort(state_dir, entry):
    try:
        _append_history(state_dir, entry)
    except OSError as exc:
        print(f'Warning: failed to write release audit history ({_safe_error(exc)})', file=sys.stderr)


def _read_last_history(state_dir):
    history_path = state_dir / 'history.jsonl'
    if not history_path.exists():
        return None
    try:
        lines = history_path.read_text(encoding='utf-8').splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        stripped = line.strip()
        if not stripped:
            continue
        try:
            data = json.loads(stripped)
        except ValueError:
            continue
        if isinstance(data, dict) and all(isinstance(data.get(k), str) and data.get(k) for k in ('timestamp', 'action', 'outcome')):
            return data
    return None


def _docker_api_version():
    conn = http.client.HTTPConnection('localhost', timeout=10)
    try:
        conn.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.sock.settimeout(10)
        conn.sock.connect('/var/run/docker.sock')
        conn.request('GET', '/version')
        res = conn.getresponse()
        if res.status == 200:
            data = json.loads(res.read().decode('utf-8'))
            ver = data.get('ApiVersion')
            if ver:
                return ver
    except Exception:
        pass
    finally:
        conn.close()
    return '1.48'


def pull(cfg, d):
    ticket = d.pop('ticket', None)
    check(DIGEST_RE.fullmatch(d.get('digest', '')) and DIGEST_RE.fullmatch(d.get('imageId', ''))
          and REVISION_RE.fullmatch(d.get('revision', '')), 'Invalid candidate identity')
    check(shutil.disk_usage('/').free > 8 * 1024**3, 'Insufficient disk space')

    local_ref = d.get('localRef')
    if local_ref:
        info = json.loads(docker('image', 'inspect', local_ref))[0]
        check(
            info['Id'] in (d['digest'], d['imageId'])
            and info['Os'] == 'linux'
            and info['Architecture'] == 'amd64'
            and (info.get('Config') or {}).get('Labels', {}).get('org.opencontainers.image.revision') == d['revision'],
            'Local image provenance mismatch',
        )
        d['configDigest'] = d['imageId']
        d['imageId'] = info['Id']
        return

    remote_image = d.get('remoteImage') or cfg.get('remoteRepo')
    check(isinstance(remote_image, str) and '/' in remote_image, 'Missing remote image repository')
    if cfg.get('remoteRepo'):
        check(remote_image == cfg['remoteRepo'], 'Unexpected remoteImage repository')

    registry_host = remote_image.split('/', 1)[0]
    headers = {}
    if ticket:
        headers['X-Registry-Auth'] = base64.urlsafe_b64encode(
            json.dumps({'registrytoken': ticket, 'serveraddress': registry_host}).encode(),
        ).decode()

    api_ver = _docker_api_version()
    create_path = (
        f'/v{api_ver}/images/create?fromImage='
        + urllib.parse.quote(remote_image, safe='')
        + '&tag='
        + urllib.parse.quote(d['digest'], safe='')
    )
    conn = http.client.HTTPConnection('localhost', timeout=180)
    try:
        conn.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.sock.settimeout(180)
        conn.sock.connect('/var/run/docker.sock')
        conn.request('POST', create_path, headers=headers)
        res = conn.getresponse()
        check(res.status == 200, f'Docker pull HTTP {res.status}')
        for line in res:
            result = json.loads(line)
            check('error' not in result, f'Docker pull failed: {result.get("error")}')
    finally:
        conn.close()

    ref = f'{remote_image}@{d["digest"]}'
    info = json.loads(docker('image', 'inspect', ref))[0]
    # Containerd image store uses the manifest digest while classic Docker uses the config digest.
    check(
        ref in (info.get('RepoDigests') or [])
        and info['Id'] in (d['digest'], d['imageId'])
        and info['Os'] == 'linux'
        and info['Architecture'] == 'amd64'
        and (info.get('Config') or {}).get('Labels', {}).get('org.opencontainers.image.revision') == d['revision'],
        'Image provenance mismatch',
    )
    d['configDigest'] = d['imageId']
    d['imageId'] = info['Id']


def smoke(cfg, iid):
    spec = cfg.get('smoke')
    if not spec or spec.get('mode') == 'none':
        return
    mode = spec['mode']
    env_args = []
    for k, v in (spec.get('env') or {}).items():
        env_args.extend(['-e', f'{k}={v}'])
    limits = ['--memory=' + spec.get('memory', '512m'), '--cpus=' + spec.get('cpus', '0.5')]
    base_args = ['--network', 'none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', *limits, *env_args]
    timeout_sec = spec.get('timeoutSeconds', 60)

    if mode == 'healthcheck':
        cid = docker('run', '-d', *base_args, iid)
        try:
            deadline = time.monotonic() + timeout_sec
            while time.monotonic() < deadline:
                status = docker('inspect', '--format', '{{.State.Status}} {{.State.Health.Status}}', cid)
                if status == 'running healthy':
                    return
                check(status == 'running starting', f'Isolated container failed: {status}')
                time.sleep(2)
            raise RuntimeError('Smoke timeout')
        finally:
            docker('rm', '-f', cid)
    elif mode == 'exec':
        cmd = ['docker', 'run', '--rm', '-i', *base_args, iid, *spec['command']]
        subprocess.run(cmd, input=spec.get('stdinScript'), text=True, check=True, timeout=timeout_sec)
    else:
        raise RuntimeError(f'Unknown smoke mode: {mode}')


def _resolve_stage_provenance(d):
    source = d.get('source') or 'manual'
    check(isinstance(source, str) and SOURCE_RE.fullmatch(source), 'Invalid stage source')
    if d.get('localRef'):
        check(source != 'cnb', 'Manual local staging cannot use source cnb')
        return source, 'manual-local'
    if d.get('provenance') == 'cnb-verified':
        check(source == 'cnb', 'cnb-verified provenance requires source cnb')
        return source, 'cnb-verified'
    check(source != 'cnb', 'Manual staging cannot use source cnb')
    return source, 'manual-remote'


def stage(cfg, state_dir, d, current):
    actor = _resolve_actor(d)
    source, provenance = _resolve_stage_provenance(d)
    try:
        pull(cfg, d)
        smoke(cfg, d['imageId'])
        check(live(cfg)[0] == current, 'Production changed during preparation')
        d['actor'] = actor
        d['source'] = source
        d['provenance'] = provenance
        d['ref'] = f'{cfg["localRepo"]}:{source}-{d["revision"][:12]}-{d["digest"][7:19]}'
        d['previous'] = current
        docker('tag', d['imageId'], d['ref'])
        save(state_dir, 'candidate.json', d)
    except Exception as exc:
        _record_history_best_effort(state_dir, {
            'action': 'stage',
            'outcome': 'failed',
            'service': cfg['lockName'],
            'actor': actor,
            'source': source,
            'provenance': provenance,
            'revision': d.get('revision'),
            'from': {'ref': current['ref'], 'imageId': current['imageId']},
            'error': _safe_error(exc),
        })
        raise
    _record_history_best_effort(state_dir, {
        'action': 'stage',
        'outcome': 'ok',
        'service': cfg['lockName'],
        'actor': actor,
        'source': source,
        'provenance': provenance,
        'revision': d.get('revision'),
        'from': {'ref': current['ref'], 'imageId': current['imageId']},
        'to': {'ref': d['ref'], 'imageId': d['imageId']},
    })
    print('Isolated smoke passed. Candidate:', d['ref'], d['imageId'], f'provenance={provenance}')


@contextmanager
def drain(cfg):
    spec = cfg.get('drain')
    if not spec:
        with nullcontext():
            yield
        return

    path = Path(spec['dynamicFile'])
    check(not path.exists(), 'Another drain is active')
    router = dict(rule=spec['rule'], entryPoints=['websecure'], priority=50000, tls={}, service='noop@internal')
    with path.open('x') as f:
        f.write(json.dumps({'http': {'routers': {spec['routerName']: router}}}))
    try:
        expected_code = spec.get('expectedProbeStatus', 418)
        for _ in range(12):
            time.sleep(1)
            code, _, _ = _http_call(spec['probeUrl'], timeout=5)
            if code == expected_code:
                break
        else:
            raise RuntimeError('Could not verify admission block')

        cap_headers = {'Origin': spec['capacityOrigin']} if spec.get('capacityOrigin') else {}
        for _ in range(3):
            code, _, body = _http_call(spec['capacityUrl'], headers=cap_headers, timeout=6)
            check(code == 200, f'Capacity probe HTTP {code}')
            payload = json.loads(body.decode('utf-8'))
            for field_path in spec['zeroFields']:
                check(_json_path(payload, field_path) == 0, 'Active players or rooms. Retry later.')
            time.sleep(2)
        yield
    finally:
        path.unlink(missing_ok=True)


def _capture_preserved(cfg):
    preserved = {}
    for cname in cfg.get('preserveContainers') or []:
        preserved[cname] = docker('inspect', '-f', '{{.Id}}', cname)
    return preserved


def _verify_preserved(cfg, before):
    for cname, expected_id in before.items():
        actual_id = docker('inspect', '-f', '{{.Id}}', cname)
        check(actual_id == expected_id, f'Sibling container changed unexpectedly: {cname}')


def _inspect_image_id(ref):
    try:
        return docker('image', 'inspect', '-f', '{{.Id}}', ref) or None
    except subprocess.CalledProcessError as exc:
        err = (exc.stderr or exc.output or '').lower()
        if 'no such image' in err or 'no such object' in err:
            return None
        raise RuntimeError(f'Docker inspect failed for {ref}: {(exc.stderr or str(exc)).strip()}') from exc


def _capture_sync_tags(cfg):
    return {tag: _inspect_image_id(tag) for tag in (cfg.get('syncTags') or [])}


def _apply_sync_tags(tags_map):
    for tag, image_id in tags_map.items():
        if image_id:
            docker('tag', image_id, tag)


def _restore_sync_tags(tags_map):
    for tag, image_id in tags_map.items():
        if image_id:
            docker('tag', image_id, tag)
        elif _inspect_image_id(tag) is not None:
            docker('image', 'rm', tag)


def deploy(cfg, raw, target, preserve_before, title=None):
    cid = cfg['composeId']
    dokploy(cid, 'update', composeFile=raw)
    check(dokploy(cid).get('composeFile') == raw, 'Dokploy did not save the expected Compose')
    if title is None:
        title = f'{cfg["lockName"]}-dokploy-' + uuid.uuid4().hex[:12]
    dokploy(cid, 'deploy', title=title)
    for _ in range(90):
        time.sleep(2)
        rows = [row for row in (dokploy(cid).get('deployments') or []) if row.get('title') == title]
        if rows and rows[0].get('status') in ('error', 'failed'):
            raise RuntimeError('Deployment failed: ' + title)
        if not rows or rows[0].get('status') != 'done':
            continue
        try:
            actual, active_raw, _ = live(cfg)
            if active_raw == raw and actual['imageId'] == target['imageId']:
                _verify_preserved(cfg, preserve_before)
                run_probes(cfg)
                return actual
        except (OSError, RuntimeError, subprocess.SubprocessError):
            pass
    raise RuntimeError('Deployment not verified: ' + title)


def plan(cfg, current, raw, target, confirm):
    tag_re = re.escape(cfg['localRepo']) + r':[a-zA-Z0-9_.-]+'
    check(re.fullmatch(tag_re, current.get('ref', '')), 'Current live image is outside configured localRepo')
    check(re.fullmatch(tag_re, target.get('ref', '')), 'Target image is outside configured localRepo')
    check(
        confirm == target.get('imageId')
        and target.get('previous') == current
        and target.get('imageId') != current.get('imageId'),
        'Stale approval or no change',
    )
    check(docker('image', 'inspect', '-f', '{{.Id}}', target['ref']) == target['imageId'], 'Target tag changed or no longer cached')
    return replace_service_images(raw, cfg['composeServices'], cfg['localRepo'], current['ref'], target['ref'])


def switch(cfg, state_dir, request, current, raw, env_files):
    actor = _resolve_actor(request)
    target = {}
    title = None
    result = None
    outcome = 'failed'
    recorded_error = None
    deployment_started = False
    post_deploy_phase = False
    audit_source = None
    audit_provenance = 'unknown'
    audit_revision = None
    audit_to = None

    try:
        pending_file = state_dir / 'pending.json'
        check(not pending_file.exists(), f'Unfinished pending operation exists: {pending_file}')
        name = 'candidate.json' if request['action'] == 'promote' else 'rollback.json'
        target = json.loads((state_dir / name).read_text())
        audit_source = target.get('source')
        audit_provenance = target.get('provenance', 'unknown')
        audit_revision = target.get('revision')
        audit_to = {'ref': target.get('ref'), 'imageId': target.get('imageId')}

        new_raw = plan(cfg, current, raw, target, request['confirm'])
        if request['action'] == 'promote':
            smoke(cfg, target['imageId'])

        preserve_before = _capture_preserved(cfg)
        sync_tags_before = _capture_sync_tags(cfg)
        active_file = state_dir / 'active.json'
        prev_provenance = None
        prev_source = None
        prev_revision = None
        if active_file.exists():
            try:
                active_data = json.loads(active_file.read_text())
                if isinstance(active_data, dict) and active_data.get('imageId') == current['imageId']:
                    prev_provenance = active_data.get('provenance')
                    prev_source = active_data.get('originSource')
                    prev_revision = active_data.get('revision') or active_data.get('source')
            except (OSError, ValueError):
                prev_provenance = None

        backup = state_dir / (str(time.time_ns()) + '-before')
        backup.mkdir(mode=0o700)
        (backup / 'compose.yaml').write_text(raw)
        (backup / 'previous.json').write_text(json.dumps(current, indent=2) + '\n')
        (backup / 'env-files.json').write_text(json.dumps(env_files, indent=2) + '\n')
        for idx, env_path in enumerate(env_files):
            p = Path(env_path)
            shutil.copyfile(p, backup / f'{idx:02d}-{p.name}')

        desired_tags = {tag: target['imageId'] for tag in (cfg.get('syncTags') or [])}
        title = f'{cfg["lockName"]}-dokploy-' + uuid.uuid4().hex[:12]

        with drain(cfg):
            check(live(cfg)[0] == current, 'Concurrent change')
            save(state_dir, 'pending.json', {
                'action': request['action'],
                'title': title,
                'actor': actor,
                'from': current,
                'to': {'ref': target.get('ref'), 'imageId': target.get('imageId'), 'provenance': audit_provenance},
                'backup': str(backup),
                'syncTagsBefore': sync_tags_before,
            })
            deployment_started = True
            try:
                result = deploy(cfg, new_raw, target, preserve_before, title=title)
                _apply_sync_tags(desired_tags)
            except Exception as exc:
                outcome = 'ambiguous'
                recorded_error = _safe_error(exc)
                state = dokploy(cfg['composeId'])
                matching = [row for row in (state.get('deployments') or []) if row.get('title') == title]
                if (
                    state.get('composeFile') == new_raw
                    and state.get('composeStatus') in ('done', 'error')
                    and not any(row.get('status') in ('running', 'queued', 'pending') for row in (state.get('deployments') or []))
                    and len(matching) == 1
                    and matching[0].get('status') in ('done', 'error', 'failed')
                ):
                    rollback_title = f'{cfg["lockName"]}-rollback-' + uuid.uuid4().hex[:12]
                    restored = deploy(cfg, raw, current, preserve_before, title=rollback_title)
                    check(restored == current, 'Restored deployment fingerprint or image mismatch')
                    _restore_sync_tags(sync_tags_before)
                    pending_file.unlink(missing_ok=True)
                    outcome = 'rolled_back'
                    print('Restored previous image')
                else:
                    print('Ambiguous Dokploy state. Inspect pending operation and backup before retry:', pending_file, backup)
                raise
            post_deploy_phase = True
            audit_to = {'ref': result['ref'], 'imageId': result['imageId']}
            rollback_record = dict(current, previous=result)
            if prev_provenance:
                rollback_record['provenance'] = prev_provenance
            if prev_source:
                rollback_record['source'] = prev_source
            if prev_revision:
                rollback_record['revision'] = prev_revision
            save(state_dir, 'rollback.json', rollback_record)
            active_record = {
                **result,
                'source': audit_revision,
                'provenance': audit_provenance,
                'actor': actor,
                'deployTitle': title,
                'backup': str(backup),
            }
            if audit_source is not None:
                active_record['originSource'] = audit_source
            if audit_revision is not None:
                active_record['revision'] = audit_revision
            save(state_dir, 'active.json', active_record)
            pending_file.unlink(missing_ok=True)
        outcome = 'ok'
    except Exception as exc:
        if recorded_error is None:
            recorded_error = _safe_error(exc)
        if outcome == 'rolled_back':
            pass
        elif post_deploy_phase:
            outcome = 'post_deploy_failed'
        elif deployment_started:
            outcome = 'ambiguous'
        raise
    finally:
        _record_history_best_effort(state_dir, {
            'action': request['action'],
            'outcome': outcome,
            'service': cfg['lockName'],
            'actor': actor,
            'source': audit_source,
            'provenance': audit_provenance,
            'revision': audit_revision,
            'from': {'ref': current['ref'], 'imageId': current['imageId']},
            'to': audit_to,
            'deployTitle': title,
            'error': recorded_error,
        })
    print('Verified:', result['ref'], result['imageId'])


def main(d):
    os.umask(0o077)
    cfg = d['config']
    state_dir = Path(cfg['stateDir'])
    release_lock = f'/run/lock/yunlefun-{cfg["lockName"]}-release.lock'

    with ExitStack() as stack:
        for name in [release_lock, '/run/lock/yunlefun-docker-gc.lock', '/var/lib/yunlefun/operation.lock']:
            lock = stack.enter_context(open(name, 'a'))
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

        current, raw, env_files = live(cfg)
        print('Live:', current['ref'], current['imageId'])

        if d['action'] == 'status':
            run_probes(cfg)
            print('Probes:', len(cfg.get('probes') or []), 'ok')
            for tag in cfg.get('syncTags') or []:
                tag_id = _inspect_image_id(tag)
                sync_state = 'matches live' if tag_id == current['imageId'] else ('missing' if tag_id is None else 'drift from live')
                print('SyncTag:', tag, tag_id or 'missing', f'({sync_state})')
            pending_file = state_dir / 'pending.json'
            if pending_file.exists():
                print('Pending:', str(pending_file), 'REQUIRES RECONCILIATION')
            last = _read_last_history(state_dir)
            if last is not None:
                to_ref = (last.get('to') or {}).get('ref') if isinstance(last.get('to'), dict) else None
                print('LastRelease:', last.get('timestamp', 'unknown'), last.get('action', 'unknown'), last.get('outcome', 'unknown'), f"actor={last.get('actor', 'unknown')}", f"to={to_ref or '-'}")
            for name in ['candidate.json', 'rollback.json']:
                state_file = state_dir / name
                if state_file.exists():
                    info = json.loads(state_file.read_text())
                    print(name, info['ref'], info['imageId'], f"provenance={info.get('provenance', 'unknown')}")
                    if info.get('previous') == current and info.get('imageId') != current['imageId']:
                        plan(cfg, current, raw, info, info['imageId'])
                        print('  Ready: only target service images would change')
                    else:
                        print('  Already active or stale')
            return

        state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        if d['action'] == 'stage':
            stage(cfg, state_dir, d, current)
        elif d['action'] in ('promote', 'rollback'):
            switch(cfg, state_dir, d, current, raw, env_files)
        else:
            raise RuntimeError('Unknown operation')


if __name__ == '__main__':
    main(json.load(sys.stdin))
