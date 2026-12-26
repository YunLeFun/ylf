"""Offline safety checks for dokploy-host.py. No credentials, traffic, or real deployment."""
from contextlib import ExitStack
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

HOST_PATH = Path(__file__).resolve().parents[1] / 'bin/dokploy-host.py'
SPEC = importlib.util.spec_from_file_location('dokploy_host', HOST_PATH)
host = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(host)

OLD_ID = 'sha256:' + 'a' * 64
NEW_ID = 'sha256:' + 'b' * 64
TODO_CID = 'container-todo-123'

PLAY_RAW = (
    'services:\n'
    '  play:\n'
    '    image: yunlefun/play-game-server:roll-79fe725\n'
    '    pull_policy: never\n'
    '    env_file:\n'
    '      - path: /etc/yunlefun/play/runtime.env\n'
)

AUTH_RAW = (
    'services:\n'
    '  issuer:\n'
    '    container_name: yunlefun-auth\n'
    '    image: yunlefun/auth:old\n'
    '    pull_policy: never\n'
    '    env_file:\n'
    '    - path: /etc/yunlefun/auth/runtime.env\n'
    '      format: raw\n'
    '    - /etc/yunlefun/auth/account-ops.env\n'
    '  resource:\n'
    '    container_name: yunlefun-todo\n'
    '    image: yunlefun/todo:keep-me\n'
    '    pull_policy: never\n'
    '    env_file:\n'
    '    - path: /etc/yunlefun/auth/sync.env\n'
)

STORAGE_RAW = (
    'services:\n'
    '  api:\n'
    '    container_name: yunlefun-storage\n'
    '    image: yunlefun/storage:old\n'
    '    pull_policy: never\n'
    '    env_file:\n'
    '    - /etc/yunlefun/file-service/api.env\n'
    '  drive-worker:\n'
    '    container_name: yunlefun-drive-worker\n'
    '    image: yunlefun/storage:old\n'
    '    pull_policy: never\n'
    '    env_file:\n'
    '    - /etc/yunlefun/file-service/drive-worker.env\n'
)

PAYMENTS_RAW = (
    'services:\n'
    '  payments:\n'
    '    image: yunlefun/payments:old\n'
    '    container_name: yunlefun-payments\n'
    '    pull_policy: never\n'
)


def make_cfg(base, **overrides):
    cfg = {
        'composeId': 'cid-1',
        'appName': 'app-1',
        'composeServices': ['play'],
        'localRepo': 'yunlefun/play-game-server',
        'stateDir': str(base),
        'lockName': 'play',
        'envFiles': [str(base / 'runtime.env')],
        'smoke': {'mode': 'healthcheck'},
    }
    cfg.update(overrides)
    return cfg


class DokployHostTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        (self.base / 'runtime.env').write_text('test-env\n')
        self.old = dict(ref='yunlefun/play-game-server:roll-79fe725', imageId=OLD_ID, fingerprint='orig')
        self.new = dict(ref='yunlefun/play-game-server:cnb-1234', imageId=NEW_ID, fingerprint='next')
        self.cfg = make_cfg(self.base)
        self.expected_raw = PLAY_RAW.replace(self.old['ref'], self.new['ref'])
        self.state = dict(composeFile=self.expected_raw, composeStatus='done', deployments=[])
        self.deploy = Mock(return_value=self.new)
        self.docker = Mock(side_effect=self._fake_docker)
        self.enterContext(patch.multiple(
            host,
            docker=self.docker,
            smoke=Mock(),
            live=lambda _cfg: (self.old, PLAY_RAW, self.cfg['envFiles']),
            deploy=self.deploy,
            dokploy=lambda _cid: self.state,
        ))
        host.save(self.base, 'candidate.json', dict(self.new, previous=self.old))
        self.request = dict(action='promote', confirm=NEW_ID)

    def _fake_docker(self, *args):
        if args[:3] == ('image', 'inspect', '-f') and args[4] == self.new['ref']:
            return NEW_ID
        if args[:3] == ('image', 'inspect', '-f') and args[4] == self.old['ref']:
            return OLD_ID
        if args[:3] == ('image', 'inspect', '-f') and args[4] == 'yunlefun/main-api:current':
            return OLD_ID
        if args[:3] == ('inspect', '-f', '{{.Id}}') and args[3] == 'yunlefun-todo':
            return TODO_CID
        return ''

    def test_promote_then_rollback_and_backup_env_files(self):
        host.switch(self.cfg, self.base, self.request, self.old, PLAY_RAW, self.cfg['envFiles'])
        self.assertEqual(self.deploy.call_args.args[1], self.expected_raw)

        backup_dirs = [p for p in self.base.iterdir() if p.is_dir() and p.name.endswith('-before')]
        self.assertEqual(len(backup_dirs), 1)
        self.assertEqual((backup_dirs[0] / '00-runtime.env').read_text(), 'test-env\n')

        self.deploy.return_value = self.old
        with patch.object(host, 'live', return_value=(self.new, self.expected_raw, self.cfg['envFiles'])):
            host.switch(self.cfg, self.base, dict(action='rollback', confirm=OLD_ID), self.new, self.expected_raw, self.cfg['envFiles'])
        self.assertEqual(self.deploy.call_args.args[1], PLAY_RAW)
        self.assertEqual(json.loads((self.base / 'active.json').read_text())['imageId'], OLD_ID)

    def test_sibling_service_isolation_and_preserve_containers(self):
        parsed = host.parse_compose_services(AUTH_RAW)
        self.assertEqual(parsed['issuer']['env_files'], ['/etc/yunlefun/auth/runtime.env', '/etc/yunlefun/auth/account-ops.env'])
        self.assertEqual(parsed['resource']['env_files'], ['/etc/yunlefun/auth/sync.env'])

        updated = host.replace_service_images(AUTH_RAW, ['issuer'], 'yunlefun/auth', 'yunlefun/auth:old', 'yunlefun/auth:new')
        self.assertIn('image: yunlefun/auth:new', updated)
        self.assertIn('image: yunlefun/todo:keep-me', updated)

        with self.assertRaises(RuntimeError):
            host._verify_preserved({'preserveContainers': ['yunlefun-todo']}, {'yunlefun-todo': 'changed-id'})

    def test_multi_service_lockstep_and_zero_env_file_parse(self):
        updated = host.replace_service_images(
            STORAGE_RAW,
            ['api', 'drive-worker'],
            'yunlefun/storage',
            'yunlefun/storage:old',
            'yunlefun/storage:new',
        )
        parsed = host.parse_compose_services(updated)
        self.assertEqual(parsed['api']['image'], 'yunlefun/storage:new')
        self.assertEqual(parsed['drive-worker']['image'], 'yunlefun/storage:new')

        payments_parsed = host.parse_compose_services(PAYMENTS_RAW)
        self.assertEqual(payments_parsed['payments']['env_files'], [])

    def test_sync_tags_updated_and_restored_on_failed_rollout(self):
        cfg = make_cfg(self.base, localRepo='yunlefun/main-api', syncTags=['yunlefun/main-api:current'])
        self.old = dict(ref='yunlefun/main-api:old', imageId=OLD_ID, fingerprint='orig')
        self.new = dict(ref='yunlefun/main-api:cnb-1234', imageId=NEW_ID, fingerprint='next')
        raw = 'services:\n  play:\n    image: yunlefun/main-api:old\n    pull_policy: never\n'
        new_raw = raw.replace('old', 'cnb-1234')
        self.state['composeFile'] = new_raw
        host.save(self.base, 'candidate.json', dict(self.new, previous=self.old))

        tagged = []
        calls = 0

        def fake_docker(*args):
            if args[0] == 'tag':
                tagged.append((args[1], args[2]))
                return ''
            if args[:3] == ('image', 'inspect', '-f') and args[4] == self.new['ref']:
                return NEW_ID
            if args[:3] == ('image', 'inspect', '-f') and args[4] == 'yunlefun/main-api:current':
                return OLD_ID
            return ''

        def deploy_side_effect(*_args, title=None, **_kwargs):
            nonlocal calls
            calls += 1
            if calls == 1:
                self.state['deployments'] = [{'title': title, 'status': 'error'}]
                raise RuntimeError('unhealthy')
            return self.old

        with patch.object(host, 'docker', side_effect=fake_docker), patch.object(host, 'live', return_value=(self.old, raw, [])):
            self.deploy.side_effect = deploy_side_effect
            with self.assertRaises(RuntimeError):
                host.switch(cfg, self.base, self.request, self.old, raw, [])
        self.assertIn((OLD_ID, 'yunlefun/main-api:current'), tagged)
        self.assertFalse((self.base / 'pending.json').exists())

    def test_h1_ambiguous_deploy_skips_auto_rollback_and_keeps_pending(self):
        self.deploy.side_effect = RuntimeError('http timeout before job appeared')
        self.state['composeStatus'] = 'done'
        self.state['deployments'] = [{'title': 'unrelated-older', 'status': 'done'}]
        with self.assertRaises(RuntimeError):
            host.switch(self.cfg, self.base, self.request, self.old, PLAY_RAW, self.cfg['envFiles'])
        self.assertEqual(self.deploy.call_count, 1)
        self.assertTrue((self.base / 'pending.json').exists())

        with self.assertRaisesRegex(RuntimeError, 'pending operation'):
            host.switch(self.cfg, self.base, self.request, self.old, PLAY_RAW, self.cfg['envFiles'])

        (self.base / 'pending.json').unlink()
        self.deploy.reset_mock()

        def running_deploy(*_args, title=None, **_kwargs):
            self.state['deployments'] = [{'title': title, 'status': 'running'}]
            raise RuntimeError('poll timeout')

        self.deploy.side_effect = running_deploy
        with self.assertRaises(RuntimeError):
            host.switch(self.cfg, self.base, self.request, self.old, PLAY_RAW, self.cfg['envFiles'])
        self.assertEqual(self.deploy.call_count, 1)
        self.assertTrue((self.base / 'pending.json').exists())

    def test_m5_stage_provenance_enforced(self):
        rev = 'a' * 40
        base_d = dict(digest=NEW_ID, imageId=NEW_ID, revision=rev, localRef='yunlefun/play-game-server:dev')
        with patch.object(host, 'pull'), patch.object(host, 'docker'):
            with self.assertRaisesRegex(RuntimeError, 'source cnb'):
                host.stage(self.cfg, self.base, dict(base_d, source='cnb'), self.old)

            host.stage(self.cfg, self.base, dict(base_d, source='dev-box'), self.old)
            saved_local = json.loads((self.base / 'candidate.json').read_text())
            self.assertEqual(saved_local['source'], 'dev-box')
            self.assertEqual(saved_local['provenance'], 'manual-local')

            remote_d = dict(digest=NEW_ID, imageId=NEW_ID, revision=rev, remoteImage='docker.cnb.cool/yunlefun/play')
            host.stage(self.cfg, self.base, dict(remote_d), self.old)
            saved_manual = json.loads((self.base / 'candidate.json').read_text())
            self.assertEqual(saved_manual['source'], 'manual')
            self.assertEqual(saved_manual['provenance'], 'manual-remote')

            host.stage(self.cfg, self.base, dict(remote_d, source='cnb', provenance='cnb-verified'), self.old)
            saved_cnb = json.loads((self.base / 'candidate.json').read_text())
            self.assertEqual(saved_cnb['source'], 'cnb')
            self.assertEqual(saved_cnb['provenance'], 'cnb-verified')

    def test_m6_sync_tags_absent_cleanup_daemon_error_and_local_repo_check(self):
        def missing_tag(*args):
            if args[:3] == ('image', 'inspect', '-f') and args[4] == 'yunlefun/main-api:absent':
                raise subprocess.CalledProcessError(1, args, stderr='Error response from daemon: No such image: yunlefun/main-api:absent')
            return OLD_ID

        with patch.object(host, 'docker', side_effect=missing_tag):
            captured = host._capture_sync_tags({'syncTags': ['yunlefun/main-api:absent', 'yunlefun/main-api:present']})
        self.assertEqual(captured, {'yunlefun/main-api:absent': None, 'yunlefun/main-api:present': OLD_ID})

        def daemon_down(*args):
            raise subprocess.CalledProcessError(1, args, stderr='Cannot connect to the Docker daemon at unix:///var/run/docker.sock')

        with patch.object(host, 'docker', side_effect=daemon_down):
            with self.assertRaisesRegex(RuntimeError, 'Docker inspect failed'):
                host._capture_sync_tags({'syncTags': ['yunlefun/main-api:present']})

        calls = []

        def restore_docker(*args):
            calls.append(args)
            if args[:3] == ('image', 'inspect', '-f') and args[4] == 'yunlefun/main-api:new-alias':
                return NEW_ID
            return ''

        with patch.object(host, 'docker', side_effect=restore_docker):
            host._restore_sync_tags({'yunlefun/main-api:new-alias': None, 'yunlefun/main-api:current': OLD_ID})
        self.assertIn(('image', 'rm', 'yunlefun/main-api:new-alias'), calls)
        self.assertIn(('tag', OLD_ID, 'yunlefun/main-api:current'), calls)

        foreign_live = dict(ref='other/repo:old', imageId=OLD_ID, fingerprint='orig')
        with self.assertRaisesRegex(RuntimeError, 'outside configured localRepo'):
            host.plan(self.cfg, foreign_live, PLAY_RAW, dict(self.new, previous=foreign_live), NEW_ID)

        sync_id = {'val': OLD_ID}

        def status_docker(*args):
            if args[:3] == ('image', 'inspect', '-f') and args[4] == 'yunlefun/main-api:current':
                return sync_id['val']
            return self._fake_docker(*args)

        status_cfg = make_cfg(self.base, syncTags=['yunlefun/main-api:current'])
        host.save(self.base, 'pending.json', {'title': 't-1'})
        out = io.StringIO()
        with patch.object(host, 'docker', side_effect=status_docker), \
             patch.object(host, 'run_probes'), \
             patch('fcntl.flock'), \
             patch('builtins.open', return_value=ExitStack()), \
             patch('sys.stdout', out):
            host.main({'action': 'status', 'config': status_cfg})
        rendered = out.getvalue()
        self.assertIn('SyncTag: yunlefun/main-api:current ' + OLD_ID + ' (matches live)', rendered)
        self.assertIn('Pending:', rendered)

    def test_busy_dokploy_no_parallel_rollback(self):
        self.deploy.side_effect = RuntimeError('timeout')
        self.state['composeStatus'] = 'running'
        with self.assertRaises(RuntimeError):
            host.switch(self.cfg, self.base, self.request, self.old, PLAY_RAW, self.cfg['envFiles'])
        self.assertEqual(self.deploy.call_count, 1)

    def test_fail_closed_on_drift_wrong_approval_or_missing_pull_policy(self):
        with self.assertRaises(RuntimeError):
            host.switch(self.cfg, self.base, self.request, dict(self.old, fingerprint='changed'), PLAY_RAW, self.cfg['envFiles'])
        with self.assertRaises(RuntimeError):
            host.switch(self.cfg, self.base, dict(self.request, confirm=OLD_ID), self.old, PLAY_RAW, self.cfg['envFiles'])
        for bad in [
            PLAY_RAW.replace('never', 'always'),
            PLAY_RAW.replace('roll-79fe725', 'other'),
            PLAY_RAW.replace('image: yunlefun/play-game-server:roll-79fe725\n', 'image: a\n    image: b\n'),
        ]:
            with self.assertRaises(RuntimeError):
                host.replace_service_images(bad, ['play'], self.cfg['localRepo'], self.old['ref'], self.new['ref'])
        self.deploy.assert_not_called()

    def test_fingerprint_matches_legacy_play_formula(self):
        raw = PLAY_RAW
        env_bytes = (self.base / 'runtime.env').read_bytes()
        tmp_raw = raw.replace('/etc/yunlefun/play/runtime.env', str(self.base / 'runtime.env'))
        expected = hashlib.sha256(tmp_raw.encode() + env_bytes).hexdigest()

        def fake_docker(*args):
            if args[0] == 'ps':
                return 'play-game-server-w8ujux-play-1'
            if args[:2] == ('inspect', 'play-game-server-w8ujux-play-1'):
                return json.dumps([{
                    'Config': {'Image': self.old['ref']},
                    'Image': OLD_ID,
                    'State': {'Status': 'running', 'Health': {'Status': 'healthy'}},
                }])
            if args[:3] == ('image', 'inspect', '-f'):
                return OLD_ID
            return ''

        compose_resp = {
            'appName': 'play-game-server-w8ujux',
            'composeId': 'cid-play',
            'pullImages': False,
            'sourceType': 'raw',
            'composeStatus': 'done',
            'deployments': [],
            'composeFile': tmp_raw,
            'env': '',
        }

        fresh = importlib.util.module_from_spec(SPEC)
        SPEC.loader.exec_module(fresh)
        fresh.dokploy = lambda _cid: compose_resp
        fresh.docker = fake_docker
        current, active_raw, env_files = fresh.live({
            'composeId': 'cid-play',
            'appName': 'play-game-server-w8ujux',
            'composeServices': ['play'],
            'localRepo': 'yunlefun/play-game-server',
        })
        self.assertEqual(current['fingerprint'], expected)
        self.assertEqual(active_raw, tmp_raw)
        self.assertEqual(env_files, [str(self.base / 'runtime.env')])

    def test_http_probe_and_exec_smoke(self):
        with patch.object(host, '_http_call', return_value=(401, {'X-Test': 'ok'}, b'{"ok":false}')):
            host.run_probes({'probes': [{
                'type': 'http',
                'url': 'https://api.yunle.fun/v1/storage',
                'method': 'POST',
                'expectedStatus': 401,
                'expectedHeaders': {'X-Test': 'ok'},
                'jsonAssert': {'ok': False},
            }]})
            with self.assertRaises(RuntimeError):
                host.run_probes({'probes': [{
                    'type': 'http',
                    'url': 'https://api.yunle.fun/v1/storage',
                    'expectedStatus': 200,
                }]})

        fresh = importlib.util.module_from_spec(SPEC)
        SPEC.loader.exec_module(fresh)
        with patch('subprocess.run') as mock_run:
            fresh.smoke(
                {'smoke': {'mode': 'exec', 'command': ['node', '-'], 'stdinScript': 'console.log(1)', 'env': {'STAGE': 'test'}}},
                NEW_ID,
            )
            cmd = mock_run.call_args.args[0]
            self.assertEqual(cmd[:5], ['docker', 'run', '--rm', '-i', '--network'])
            self.assertIn('STAGE=test', cmd)
            self.assertEqual(mock_run.call_args.kwargs['input'], 'console.log(1)')

    def test_history_audit_log_records_actor_and_outcomes_without_ticket(self):
        rev = 'c' * 40
        # Stage success must never persist ticket.
        with patch.object(host, 'pull', side_effect=lambda _cfg, d: d.pop('ticket', None)):
            host.stage(self.cfg, self.base, {
                'digest': NEW_ID,
                'imageId': NEW_ID,
                'revision': rev,
                'source': 'manual',
                'actor': 'ai:codex',
                'ticket': 'super-secret-ticket',
            }, self.old)
        candidate = json.loads((self.base / 'candidate.json').read_text())
        self.assertEqual(candidate['actor'], 'ai:codex')
        self.assertNotIn('ticket', candidate)

        # Stage smoke failure must not leak env vars from subprocess exceptions.
        secret_cmd = ['docker', 'run', '-e', 'API_SECRET=top-secret-env-value', 'img']
        with patch.object(host, 'pull', side_effect=lambda _cfg, d: d.pop('ticket', None)), \
                patch.object(host, 'smoke', side_effect=subprocess.CalledProcessError(1, secret_cmd)):
            with self.assertRaises(subprocess.CalledProcessError):
                host.stage(self.cfg, self.base, {
                    'digest': NEW_ID,
                    'imageId': NEW_ID,
                    'revision': rev,
                    'source': 'manual',
                    'actor': 'human:yunyou',
                    'ticket': 'another-secret',
                }, self.old)

        # Stage failure during docker tag must also be audited.
        with patch.object(host, 'pull', side_effect=lambda _cfg, d: d.pop('ticket', None)), \
                patch.object(host, 'docker', side_effect=RuntimeError('tag failed')):
            with self.assertRaisesRegex(RuntimeError, 'tag failed'):
                host.stage(self.cfg, self.base, {
                    'digest': NEW_ID,
                    'imageId': NEW_ID,
                    'revision': rev,
                    'source': 'manual',
                    'actor': 'human:yunyou',
                }, self.old)

        # Promote success + rollback success (restore fixture candidate matching _fake_docker).
        host.save(self.base, 'candidate.json', dict(self.new, previous=self.old, source='cnb', provenance='cnb-verified', revision=rev))
        host.switch(self.cfg, self.base, dict(self.request, actor='ai:codex'), self.old, PLAY_RAW, self.cfg['envFiles'])
        active = json.loads((self.base / 'active.json').read_text())
        self.assertEqual(active['actor'], 'ai:codex')
        self.assertEqual(active['originSource'], 'cnb')
        self.assertEqual(active['revision'], rev)

        # Rollback succeeds (verify rollback.json preserves previous active metadata).
        self.deploy.return_value = self.old
        with patch.object(host, 'live', return_value=(self.new, self.expected_raw, self.cfg['envFiles'])):
            host.switch(self.cfg, self.base, dict(action='rollback', confirm=OLD_ID, actor='human:yunyou'), self.new, self.expected_raw, self.cfg['envFiles'])
        rb = json.loads((self.base / 'rollback.json').read_text())
        self.assertEqual(rb.get('source'), 'cnb')
        self.assertEqual(rb.get('revision'), rev)

        # Pre-deployment switch failure (smoke) records failed without invoking deploy().
        self.deploy.reset_mock()
        with patch.object(host, 'smoke', side_effect=RuntimeError('Smoke timeout')):
            with self.assertRaisesRegex(RuntimeError, 'Smoke timeout'):
                host.switch(self.cfg, self.base, dict(self.request, actor='ai:codex'), self.old, PLAY_RAW, self.cfg['envFiles'])
        self.deploy.assert_not_called()

        # Failed promote with automatic rollback records rolled_back.
        self.deploy.reset_mock()
        self.deploy.side_effect = [RuntimeError('probe failed'), self.old]
        with patch.object(host, 'dokploy', side_effect=lambda _cid: {
            'composeFile': self.expected_raw,
            'composeStatus': 'error',
            'deployments': [{'title': self.deploy.call_args_list[0].kwargs['title'], 'status': 'error'}],
        }):
            with self.assertRaisesRegex(RuntimeError, 'probe failed'):
                host.switch(self.cfg, self.base, dict(self.request, actor='ai:codex'), self.old, PLAY_RAW, self.cfg['envFiles'])

        # Ambiguous Dokploy state records ambiguous.
        self.deploy.reset_mock()
        self.deploy.side_effect = RuntimeError('network drop')
        with patch.object(host, 'dokploy', return_value={'composeFile': PLAY_RAW, 'composeStatus': 'running', 'deployments': []}):
            with self.assertRaisesRegex(RuntimeError, 'network drop'):
                host.switch(self.cfg, self.base, dict(self.request, actor='ai:codex'), self.old, PLAY_RAW, self.cfg['envFiles'])

        # Secondary failure while querying Dokploy during recovery must still record ambiguous.
        (self.base / 'pending.json').unlink(missing_ok=True)
        self.deploy.reset_mock()
        self.deploy.side_effect = RuntimeError('deploy timeout')
        with patch.object(host, 'dokploy', side_effect=RuntimeError('dokploy unreachable')):
            with self.assertRaisesRegex(RuntimeError, 'dokploy unreachable'):
                host.switch(self.cfg, self.base, dict(self.request, actor='ai:codex'), self.old, PLAY_RAW, self.cfg['envFiles'])

        # Audit write failure on success path must NOT turn a completed deployment into an error.
        (self.base / 'pending.json').unlink(missing_ok=True)
        self.deploy.reset_mock()
        self.deploy.side_effect = None
        self.deploy.return_value = self.new
        stderr_buf = io.StringIO()
        with patch.object(host, '_append_history', side_effect=OSError(28, 'No space left')), \
                patch('sys.stderr', stderr_buf):
            host.switch(self.cfg, self.base, dict(self.request, actor='ai:codex'), self.old, PLAY_RAW, self.cfg['envFiles'])
        self.assertIn('Warning: failed to write release audit history (os_error_28)', stderr_buf.getvalue())

        raw_history = (self.base / 'history.jsonl').read_text(encoding='utf-8')
        self.assertNotIn('super-secret-ticket', raw_history)
        self.assertNotIn('another-secret', raw_history)
        self.assertNotIn('top-secret-env-value', raw_history)
        entries = [json.loads(line) for line in raw_history.splitlines() if line.strip()]
        self.assertEqual(
            [(e['action'], e['outcome'], e['actor']) for e in entries],
            [
                ('stage', 'ok', 'ai:codex'),
                ('stage', 'failed', 'human:yunyou'),
                ('stage', 'failed', 'human:yunyou'),
                ('promote', 'ok', 'ai:codex'),
                ('rollback', 'ok', 'human:yunyou'),
                ('promote', 'failed', 'ai:codex'),
                ('promote', 'rolled_back', 'ai:codex'),
                ('promote', 'ambiguous', 'ai:codex'),
                ('promote', 'ambiguous', 'ai:codex'),
            ],
        )
        self.assertEqual(entries[1]['error'], 'command_exit_1')
        self.assertEqual(entries[5]['error'], 'smoke_timeout')

    def test_invalid_actor_rejected_and_status_prints_last_release(self):
        with self.assertRaisesRegex(RuntimeError, 'Invalid actor'):
            host.stage(self.cfg, self.base, {'actor': 'bad actor!'}, self.old)
        with self.assertRaisesRegex(RuntimeError, 'Invalid actor'):
            host.switch(self.cfg, self.base, {'action': 'promote', 'confirm': NEW_ID, 'actor': 'bad\nactor'}, self.old, PLAY_RAW, self.cfg['envFiles'])
        self.deploy.assert_not_called()

        self.assertIsNone(host._read_last_history(self.base))
        # Interrupted line without trailing newline must not swallow the next valid record.
        history_file = self.base / 'history.jsonl'
        with history_file.open('w', encoding='utf-8') as f:
            f.write('{"truncated":')
        history_file.chmod(0o644)
        host._append_history(self.base, {
            'action': 'promote',
            'outcome': 'ok',
            'service': 'play',
            'actor': 'ai:codex',
            'to': {'ref': self.new['ref'], 'imageId': NEW_ID},
        })
        last = host._read_last_history(self.base)
        self.assertEqual(last['actor'], 'ai:codex')
        with (self.base / 'history.jsonl').open('a', encoding='utf-8') as f:
            f.write('{corrupt json\n')
            f.write('{"unrelated": true}\n')
        last = host._read_last_history(self.base)
        self.assertEqual(last['actor'], 'ai:codex')
        self.assertEqual((self.base / 'history.jsonl').stat().st_mode & 0o777, 0o600)

        buf = io.StringIO()
        lock_file = self.base / 'lock'
        with patch.object(host, 'open', side_effect=lambda *_a, **_k: open(lock_file, 'a'), create=True), \
                patch.object(host.fcntl, 'flock'), \
                patch.object(host, 'run_probes'), \
                patch('sys.stdout', buf):
            host.main({'action': 'status', 'config': self.cfg})
        self.assertIn('LastRelease:', buf.getvalue())
        self.assertIn('actor=ai:codex', buf.getvalue())


if __name__ == '__main__':
    unittest.main()
