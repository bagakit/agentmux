"""Real pipe pairs and a private fixture. No provider, network or user data."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from defer import encode
from register import catalog


def pair(method, result=None, **params):
    return [dict(jsonrpc='2.0', method=method, params=params),
            None if result is None else dict(jsonrpc='2.0', result=result)]


PREFIX = [
    pair('initialize', dict(capabilities=dict(tools={})), protocolVersion='example'),
    pair('notifications/initialized'),
    pair('tools/list', dict(tools=[dict(name='fixture')]), _meta=dict(progressToken=7))
]


def backend(mode):
    count = 0
    for index, line in enumerate(sys.stdin):
        msg = json.loads(line)
        method = msg['method']
        print(method, file=sys.stderr, flush=True)
        if mode == 'wait':
            sys.stdin.read()
            return
        if index < len(PREFIX):
            response = PREFIX[index][1]
            if method == "tools/list" and mode != "direct":
                print(json.dumps(pair('notifications/progress', progressToken=7, progress=1)[0]), flush=True)
            if response:
                print(json.dumps(dict(response, id=msg['id'])), flush=True)
        elif method == 'tools/call':
            count += 1
            if mode == 'delayed':
                continue
            print(json.dumps(dict(id=msg['id'], result=[os.getpid(), count])), flush=True)
        elif method == 'notifications/cancelled':
            print(json.dumps(dict(id=msg['params']['requestId'], cancelled=count)), flush=True)


class Stdio(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.alt = self.folder / 'alternate'

    def launch(self, mode='normal', stale=False):
        command = [sys.executable, '-EsSB', str(Path(__file__).resolve()), 'child', mode]
        fixture = catalog(command, dict(watch=[], absent=[str(self.alt)], interpreters=[]), PREFIX)
        path = self.folder / 'catalog'
        path.write_bytes(encode(fixture))
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if stale:
            self.alt.touch()
        entry = str(Path(__file__).with_name('defer.py').resolve())
        # Scale down only the disconnected-client grace period in the fixture.
        wrapper = "import runpy,sys; m=runpy.run_path(sys.argv[1]); f=m['main']; f.__globals__['DISCONNECTED_STARTUP_SECONDS']=1; sys.exit(f(*sys.argv[2:]))"
        p = subprocess.Popen([sys.executable, '-ISB', '-c', wrapper, entry, str(path), digest, *command],
                             stdin=-1, stdout=-1, stderr=-1)
        def clean():
            if p.poll() is None:
                p.terminate()
                p.wait(5)
            for stream in (p.stdin, p.stdout, p.stderr):
                stream.close()
        self.addCleanup(clean)
        for i, (req, res) in enumerate(PREFIX):
            p.stdin.write(encode(dict(req, id=i) if res else req))
            p.stdin.flush()
            if res:
                self.assertEqual(json.loads(p.stdout.readline()), dict(res, id=i))
        return p

    def test_idle_does_not_launch(self):
        p = self.launch()
        self.assertEqual(p.communicate(timeout=4), (b'', b''))
        self.assertEqual(p.returncode, 0)

    def test_private_child_single_dispatch(self):
        p, q = self.launch(), self.launch()
        def call(server, i):
            server.stdin.write(encode(dict(method='tools/call', id=i)))
            server.stdin.flush()
            return json.loads(server.stdout.readline())['result']
        first, other = call(p, 'first'), call(q, 1)
        self.assertNotEqual(first[0], other[0])
        self.assertEqual(call(p, 2), [first[0], 2])
        for server in (p, q):
            server.communicate(timeout=5)
            self.assertEqual(server.returncode, 0)

    def test_cancel_and_eof(self):
        p = self.launch('delayed')
        messages = [dict(method='tools/call', id=9),
                    dict(method='notifications/cancelled', params=dict(requestId=9))]
        out, _ = p.communicate(b''.join(map(encode, messages)), timeout=5)
        self.assertEqual(json.loads(out), dict(id=9, cancelled=1))

    def test_disconnect_during_replay(self):
        p = self.launch('wait')
        p.communicate(encode(dict(method='tools/call', id=9)), timeout=5)
        self.assertNotEqual(p.returncode, 0)

    def test_alternate_before_and_after_discovery(self):
        p = self.launch()
        self.alt.touch()
        out, err = p.communicate(encode(dict(method='tools/call', id=1)), timeout=5)
        self.assertNotIn(b'tools/call', err)
        self.assertNotEqual(p.returncode, 0)
        self.alt.unlink()
        q = self.launch('direct', stale=True)
        self.assertIn(b'initialize', q.communicate(timeout=4)[1])


if __name__ == '__main__':
    if sys.argv[1:2] == ['child']:
        backend(sys.argv[2])
    else:
        unittest.main()
