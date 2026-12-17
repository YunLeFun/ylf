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


if __name__ == '__main__':
    unittest.main()
