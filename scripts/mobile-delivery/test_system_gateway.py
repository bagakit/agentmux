import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from system_gateway import Gateway, verify_continuity


def runtime(owner):
    return dict(owner=dict(ownerInstanceId=owner), nativeRuntime=dict(daemonInstanceId='native'),
                bootstrap=dict(sessions=[dict(agentSessionId='session', run=dict(runId='r'))]),
                nativeRuns=[dict(runId='r', state='running', pid=10, inputBytes=8, outputBytes=9)])


class TestGateway(unittest.TestCase):
    def test_original_bindings_and_ordered_bytes(self):
        original = runtime('original')
        verify_continuity(original, runtime('current'))
        for update in [dict(pid=40), dict(outputBytes=8), dict(inputBytes=7), dict(state='interrupted')]:
            after = runtime('current')
            after['nativeRuns'][0].update(update)
            with self.assertRaisesRegex(RuntimeError, 'Run continuity'):
                verify_continuity(original, after)
        after = runtime('current')
        after['nativeRuns'][0].update(state='exited', pid=None)
        verify_continuity(original, after)
        after['bootstrap']['sessions'].clear()
        with self.assertRaisesRegex(RuntimeError, 'Session'):
            verify_continuity(original, after)

    def test_authority_failure_preserves_original_operation_and_startup(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            current = base/'current'
            current.symlink_to('original')
            gateway = Gateway(dict(service='original.service', user='operator', node='/test/bin/node',
                                   runtimeId='test', storePath='test', stateDirectory=directory,
                                   runtimeDirectory=directory), {})
            gateway.current = current
            marker = base/'original.service.pending'
            launch = dict(nativeProcessId=2, nativeStartTicks=3, nativeSha256='binary')
            summary = dict(digest='candidate', peerId='peer', sourceCommit='new')
            saved = dict(previous='original', target='candidate', sourceCommit='new', peerId='peer',
                         original=runtime('original'), launch=launch, authority='original')
            marker.write_text(json.dumps(saved))
            args = [marker, dict(launch=launch), runtime('next'), summary]
            with patch.object(gateway, 'authority', return_value='changed') as auth, \
                    patch.object(gateway, 'switch') as switch, patch.object(gateway, 'override') as override:
                with self.assertRaisesRegex(RuntimeError, 'authority'):
                    gateway.reconcile(*args)
                switch.assert_not_called()
                override.assert_not_called()
                self.assertEqual(json.loads(marker.read_text()), saved)
                auth.return_value = 'original'
                swapped = copy.deepcopy(args)
                swapped[1]['launch']['nativeStartTicks'] += 1
                with self.assertRaisesRegex(RuntimeError, 'Native process'):
                    gateway.reconcile(*swapped)
                switch.assert_not_called()
                self.assertEqual(gateway.reconcile(*args)['continuity'], 'verified')
                switch.assert_called_once_with('candidate', 'mobile-candidate')
                override.assert_called_once_with('candidate', False)
                self.assertTrue((base/'original.service-candidate.verified').is_file())

    def test_service_path_is_checked_before_any_transition(self):
        gateway = Gateway(dict(service='original.service', user='operator', node='/bad path/node',
                               runtimeId='test', storePath='test', stateDirectory='/original',
                               runtimeDirectory='/runtime'), {})
        with self.assertRaisesRegex(RuntimeError, 'Unsupported unit path'):
            gateway.activation('a' * 64)
        gateway.node = '/verified/node'
        file, cli, content = gateway.activation('a' * 64)
        self.assertIn('ExecStart=/verified/node ' + str(cli) + ' serve', content)
        self.assertTrue(str(file).startswith('/run/systemd/system/original.service.d/'))
