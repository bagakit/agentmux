import base64
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from publish import gateway, edge


def payload(letter, expected=None, apply=True):
    release = dict(buildId=letter * 64, digest='sha256:' + letter * 64)
    files = {'index.html': letter.encode(), 'assets/' + letter + '.js': letter.encode()}
    files['assets/agentmux-offline-' + letter + '.js'] = letter.encode()
    members = [dict(path=name, digest='sha256:' + hashlib.sha256(data).hexdigest()) for name, data in files.items()]
    files['mobile-release.json'] = json.dumps(dict(release, files=members)).encode()
    return dict(release=release, expected=expected, apply=apply,
                files={k: base64.b64encode(v).decode() for k, v in files.items()})


class TestPublication(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.config = dict(stateDirectory=folder.name, runtimeId='mac', domain='mesh')
        self.site = self.root/'site.conf'
        before = self.root/'releases'/('a' * 64)
        (before/'assets').mkdir(parents=True)
        for name, data in payload('a')['files'].items():
            (before/name).write_bytes(base64.b64decode(data))
        self.site.write_text(f'server_name test.local;\n    root "{before}";\n'
                             '    add_header X-Content-Type-Options nosniff;\n    location = /ws {return 400;}\n')
        self.edge = dict(site=str(self.site), root=folder.name, hostname='test.local')

    def test_prepare_switch_and_replay(self):
        self.assertIsNone(gateway(self.config, payload('a', apply=False)))
        a = gateway(self.config, payload('a'))
        b = gateway(self.config, payload('b', a))
        self.assertEqual(b['previous'], payload('a')['release'])
        self.assertEqual(gateway(self.config, payload('b', b)), b)
        with self.assertRaisesRegex(RuntimeError, 'release changed'):
            gateway(self.config, payload('c', a))
        with self.assertRaisesRegex(RuntimeError, 'owner changed'):
            gateway(dict(self.config, domain='other'), payload('c', b))
        self.assertEqual(gateway(self.config, {}), b)

    def test_bad_payload_keeps_current(self):
        a = gateway(self.config, payload('a'))
        for name in ['index.html', '../escape', 'assets/../escape']:
            bad = payload('b', a)
            bad['files'][name] = 'WA=='
            with self.assertRaises(RuntimeError):
                gateway(self.config, bad)
        self.assertEqual(gateway(self.config, {}), a)

    @patch('publish.subprocess.check_call')
    def test_edge_keeps_old_assets_and_ws(self, command):
        a = edge(self.edge, {})
        self.assertEqual(edge(self.edge, payload('b', a, False)), a)
        command.assert_not_called()
        b = edge(self.edge, payload('b', a))
        self.assertEqual(b['buildId'], 'b' * 64)
        self.assertIn('location = /ws {return 400;}', self.site.read_text())
        self.assertIn('Service-Worker-Allowed', self.site.read_text())
        for name in ['a', 'b']:
            path = self.root/'releases'/b['buildId']/'assets'/(name + '.js')
            self.assertEqual(path.read_text(), name)
        reverse = edge(self.edge, payload('a', b))
        self.assertEqual(reverse['buildId'], 'a'*64)
        self.assertTrue((self.root/'releases'/('a'*64)/'assets/b.js').is_file())
        self.assertNotIn('agentmux-offline-b', self.site.read_text())
        self.assertIn('agentmux-offline-a', self.site.read_text())
        with self.assertRaisesRegex(RuntimeError, 'release changed'):
            edge(self.edge, payload('c', a))

    @patch('publish.subprocess.check_call', side_effect=[RuntimeError('config failed'), None, None])
    def test_failed_config_validation_restores_site(self, _):
        a = edge(self.edge, {})
        with self.assertRaisesRegex(RuntimeError, 'config failed'):
            edge(self.edge, payload('b', a))
        self.assertEqual(edge(self.edge, {}), a)
