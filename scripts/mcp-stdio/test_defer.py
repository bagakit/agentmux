"""Real pipe pairs and a private fixture. No provider, network or user data."""
from array import array
import fcntl
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import termios
import time
import unittest

from defer import encode
from register import catalog


def pair(method, result=None, **params):
    return [dict(jsonrpc='2.0', method=method, params=params),
            None if result is None else dict(jsonrpc='2.0', result=result)]


PREFIX = [
    pair('initialize', dict(capabilities=dict(tools={})), protocolVersion='example'),
    pair('notifications/initialized'),
    pair('tools/list', dict(tools=[dict(name='fixture', inputSchema=dict(additionalProperties=False))]),
         _meta=dict(progressToken=7))
]
DYNAMIC = [
    pair('initialize', dict(capabilities=dict(tools=dict(listChanged=True))), protocolVersion='example'),
    *PREFIX[1:]
]
PROBES = dict(repeatList=True, ping=pair('ping', {}))
CHANGED = dict(jsonrpc='2.0', method='notifications/tools/list_changed')
LARGE = 'x' * (1024 * 1024)


def request(method, request_id, **params):
    message = dict(jsonrpc='2.0', method=method, id=request_id)
    if params:
        message['params'] = params
    return message


def backend(mode):
    count = 0
    prefix = DYNAMIC if mode.startswith('dynamic') else PREFIX
    tools = prefix[-1][1]['result']['tools']
    if mode in ('changed', 'dynamic-changed', 'dynamic-silent', 'dynamic-large'):
        tools = [dict(name='different')]
    if mode == 'dynamic-added':
        tools = tools + [dict(name='different')]
    if mode == 'dynamic-schema':
        tools = [dict(name='fixture', inputSchema=dict(additionalProperties=0))]
    if mode == 'dynamic-save':
        def save(*_):
            time.sleep(1)
            print('saved', file=sys.stderr, flush=True)
            sys.exit(0)
        signal.signal(signal.SIGTERM, save)
    if mode == 'dynamic-stuck':
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    for index, line in enumerate(sys.stdin):
        msg = json.loads(line)
        method = msg['method']
        print(method, file=sys.stderr, flush=True)
        if mode == 'wait':
            sys.stdin.read()
            return
        if index < len(prefix):
            response = prefix[index][1]
            if method == 'initialize' and mode == 'dynamic-init':
                response = PREFIX[0][1]
            if method == "tools/list" and mode != 'direct':
                if mode in ('dynamic-event', 'dynamic-changed'):
                    print(json.dumps(CHANGED), flush=True)
                response = dict(jsonrpc='2.0', result=dict(tools=tools))
                if mode == 'dynamic-duplicate':
                    print('{"id":false,' + json.dumps(dict(response, id=msg['id']))[1:], flush=True)
                    continue
                token = msg.get('params', {}).get('_meta', {}).get('progressToken')
                if token is not None:
                    progress = pair('notifications/progress', progressToken=token, progress=1)
                    print(json.dumps(progress[0]), flush=True)
            if response:
                print(json.dumps(dict(response, id=msg['id'])), flush=True)
        elif method == 'tools/call':
            count += 1
            if mode == 'delayed':
                continue
            if mode == 'closed':
                return
            if mode in ('dynamic', 'dynamic-event'):
                print(json.dumps(CHANGED), flush=True)
            print(json.dumps(dict(id=msg['id'], result=[os.getpid(), count])), flush=True)
        elif method == 'notifications/cancelled':
            print(json.dumps(dict(id=msg['params']['requestId'], cancelled=count)), flush=True)
        elif method in ('tools/list', 'ping'):
            if mode == 'dynamic-large':
                result = dict(tools=[dict(name='different', description=LARGE)])
                print(json.dumps(dict(id=msg['id'], result=result)), flush=True)
                print(json.dumps(dict(method='notifications/message', params=dict(data=LARGE))), flush=True)
                continue
            result = dict(tools=[dict(name='live')]) if count else dict(echo=msg)
            if mode in ('dynamic-changed', 'dynamic-silent', 'dynamic-schema', 'dynamic-added'):
                result = dict(tools=tools) if method == 'tools/list' else {}
            print(json.dumps(dict(id=msg['id'], result=result)), flush=True)


class Stdio(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.alt = self.folder / 'alternate'

    def launch(self, mode='normal', stale=False, options=None, env=None, discovery=None,
               before_start=None, observe_pipe=False):
        command = [sys.executable, '-EsSB', str(Path(__file__).resolve()), 'child', mode]
        prefix = DYNAMIC if mode.startswith('dynamic') else PREFIX
        profile = dict(watch=[], absent=[str(self.alt)], interpreters=[], **(options or {}))
        fixture = catalog(command, profile, prefix)
        path = self.folder / 'catalog'
        path.write_bytes(encode(fixture))
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if stale:
            self.alt.touch()
        if before_start:
            before_start()
        entry = str(Path(__file__).with_name('defer.py').resolve())
        # Scale down only the disconnected-client grace period in the fixture.
        wrapper = "import runpy,sys; m=runpy.run_path(sys.argv[1]); f=m['main']; f.__globals__['DISCONNECTED_STARTUP_SECONDS']=1; sys.exit(f(*sys.argv[2:]))"
        reader, writer = os.pipe() if observe_pipe else (-1, -1)
        p = subprocess.Popen([sys.executable, '-ISB', '-c', wrapper, entry, str(path), digest, *command],
                             stdin=reader, stdout=-1, stderr=-1, env=env)
        if observe_pipe:
            p.stdin = os.fdopen(writer, 'wb')
            self.reader = reader
            self.addCleanup(os.close, reader)
        def clean():
            if p.poll() is None:
                p.terminate()
                p.wait(5)
            for stream in (p.stdin, p.stdout, p.stderr):
                stream.close()
        self.addCleanup(clean)
        for i, (req, res) in enumerate(prefix if discovery is None else discovery):
            p.stdin.write(encode(dict(req, id=i) if res else req))
            p.stdin.flush()
            if res:
                self.assertEqual(json.loads(p.stdout.readline()), dict(res, id=i))
        return p

    def test_idle_does_not_launch(self):
        p = self.launch()
        self.assertEqual(p.communicate(timeout=4), (b'', b''))
        self.assertEqual(p.returncode, 0)

    def test_repeated_idle_probes(self):
        discovery = [*PREFIX[:-1], PROBES['ping'], [pair('tools/list', {})[0], PREFIX[-1][1]]]
        p = self.launch(options=PROBES, discovery=discovery)
        probes = [request('tools/list', 'a'), request('ping', 0, _meta={'progressToken': 'p'})]
        probes.extend(request('tools/list', i, _meta={'progressToken': i}) for i in range(1, 12))
        out, err = p.communicate(b''.join(map(encode, probes)), timeout=5)
        self.assertEqual(err, b'')
        self.assertEqual(p.returncode, 0)
        self.assertEqual(list(map(json.loads, out.splitlines())), [
            dict(PREFIX[-1][1] if msg['method'] == 'tools/list' else PROBES['ping'][1], id=msg['id'])
            for msg in probes])

    def test_extensions_cursor_and_unregistered_probes_reach_backend(self):
        for msg, options in [
            (request('tools/list', 4, cursor='next'), PROBES),
            (request('tools/list', 5, _meta=dict(progressToken=5, extra=True)), PROBES),
            (request('ping', 6, extra='data'), PROBES),
            (request('ping', True), PROBES),
            (request('ping', 6, _meta=dict(progressToken=True)), PROBES),
            (request('ping', 7), {}),
            (request('tools/list', 8), {})
        ]:
            with self.subTest(msg=msg):
                p = self.launch(options=options)
                out, _ = p.communicate(encode(msg), timeout=5)
                self.assertEqual(json.loads(out)['result']['echo'], msg)

    def test_dynamic_contract_requires_explicit_registration(self):
        with self.assertRaisesRegex(ValueError, 'invariant'):
            self.launch('dynamic')
        with self.assertRaisesRegex(ValueError, 'invariant'):
            self.launch(options=dict(ping=pair('tools/call', {})))

    def test_invalid_request_and_notification_ids_reach_backend(self):
        p = self.launch('direct', discovery=[])
        # bool must not match 0/1 and a notification must not carry an id.
        msg = dict(PREFIX[0][0], id=False)
        out, err = p.communicate(encode(msg), timeout=5)
        self.assertIn(b'initialize', err)
        self.assertIs(json.loads(out)['id'], False)
        p = self.launch('direct', discovery=PREFIX[:1])
        msg = dict(PREFIX[1][0], id='unexpected')
        _, err = p.communicate(encode(msg), timeout=5)
        self.assertIn(b'notifications/initialized', err)

    def test_dynamic_idle(self):
        p = self.launch('dynamic', options=dict(stableUntilCall=True, **PROBES))
        out, err = p.communicate(encode(request('tools/list', 3)), timeout=5)
        self.assertEqual(err, b'')
        self.assertEqual(json.loads(out), dict(DYNAMIC[-1][1], id=3))

    def test_dynamic_handoff(self):
        discovery = [*DYNAMIC[:-1], [
            pair('tools/list', {}, _meta=dict(progressToken='new'))[0], DYNAMIC[-1][1]]]
        p = self.launch('dynamic-event', options=dict(stableUntilCall=True, **PROBES),
                        discovery=discovery)
        frames = [request('tools/list', 3), request('ping', 4), request('tools/call', 5),
                  request('tools/list', 6), request('tools/call', 7)]
        out, err = p.communicate(b''.join(map(encode, frames)), timeout=5)
        replies = list(map(json.loads, out.splitlines()))
        self.assertEqual(replies[:4], [dict(PREFIX[-1][1], id=3), dict(PROBES['ping'][1], id=4),
                                      CHANGED, CHANGED])
        pid = replies[4]['result'][0]
        self.assertEqual(replies[4:], [dict(id=5, result=[pid, 1]),
                                      dict(id=6, result=dict(tools=[dict(name='live')])),
                                      CHANGED, dict(id=7, result=[pid, 2])])
        self.assertEqual(err.splitlines(), [b'initialize', b'notifications/initialized', b'tools/list',
                                           b'tools/call', b'tools/list', b'tools/call'])

    def test_guard_fallback(self):
        env = dict(os.environ, STDIO_TEST_MODE='external')
        p = self.launch('direct', options=dict(environment={'STDIO_TEST_MODE': [None]}), env=env)
        self.assertIn(b'initialize', p.communicate(timeout=5)[1])
        state = self.folder / 'state.json'
        for change in [state.unlink, lambda: state.write_text('{"sessions":{"live":true}}'),
                       lambda: state.write_text('{"sessions":{}}' + ' ' * 65536),
                       lambda: state.write_text('{"sessions":'), lambda: state.write_text('{"flag":0,"sessions":{}}')]:
            state.write_text('{"flag":false,"sessions":{}}')
            empty = dict(sessions={}, flag=False)
            p = self.launch('direct', options=dict(emptyState={str(state): empty}), before_start=change)
            self.assertIn(b'initialize', p.communicate(timeout=5)[1])
        installer = self.folder / 'installed'
        p = self.launch('direct', options=dict(entryWatch=[str(installer)]),
                        before_start=installer.touch)
        self.assertIn(b'initialize', p.communicate(timeout=5)[1])

    def test_guard_change_on_an_existing_connection_checks_live_replies(self):
        state = self.folder / 'state.json'
        state.write_text('{"sessions": {}}')
        installer = self.folder / 'installed'
        opts = dict(emptyState={str(state): dict(sessions={})}, stableUntilCall=True,
                    entryWatch=[str(installer)])
        q = self.launch('dynamic', options=opts)
        state.write_text('{"sessions": {"active": true}}')
        installer.touch()
        out, err = q.communicate(encode(request('tools/call', 10)), timeout=5)
        replies = list(map(json.loads, out.splitlines()))
        self.assertEqual(len(replies), 2, replies)
        event, reply = replies
        self.assertEqual(event, CHANGED)
        self.assertEqual(reply['id'], 10)
        self.assertEqual(reply['result'][1], 1)
        self.assertEqual(err.splitlines().count(b'tools/call'), 1)

    def test_discovery_mismatch_reports_failed_request_without_dispatch(self):
        for mode in ('changed', 'dynamic-init', 'dynamic-duplicate'):
            with self.subTest(mode=mode):
                p = self.launch(mode, options=dict(stableUntilCall=True))
                out, err = p.communicate(encode(request('tools/call', 'first')), timeout=5)
                self.assertNotIn(b'tools/call', err)
                self.assertNotEqual(p.returncode, 0)
                replies = list(map(json.loads, out.splitlines()))
                self.assertEqual(replies[:-1], [])
                self.assertEqual(replies[-1]['id'], 'first')
                self.assertIn('not forwarded', replies[-1]['error']['message'])

    def test_dynamic_refresh_after_changed_entry(self):
        for probe in ['tools/list', 'ping']:
            with self.subTest(probe=probe):
                path = self.folder / probe.split('/')[0]
                opts = dict(stableUntilCall=True, entryWatch=[str(path)], **PROBES)
                p = self.launch('dynamic-silent', options=opts)
                path.touch()
                p.stdin.write(encode(request(probe, 4)))
                p.stdin.flush()
                self.assertEqual(json.loads(p.stdout.readline()), CHANGED)
                reply = json.loads(p.stdout.readline())
                if probe == 'tools/list':
                    self.assertEqual(reply['result']['tools'], [dict(name='different')])
                else:
                    self.assertEqual(reply['result'], {})
                    p.stdin.write(encode(request('tools/call', 5, name='fixture')))
                    p.stdin.flush()
                    self.assertIn('not forwarded', json.loads(p.stdout.readline())['error']['message'])
                _, err = p.communicate(timeout=5)
                self.assertNotIn(b'tools/call', err)

    def test_stale_calls_are_refused_until_live_refresh(self):
        for mode in ['dynamic-changed', 'dynamic-schema']:
            with self.subTest(mode=mode):
                p = self.launch(mode, options=dict(stableUntilCall=True))
                for i in (10, 11):
                    p.stdin.write(encode(request('tools/call', i, name='fixture')))
                    p.stdin.flush()
                    if i == 10:
                        self.assertEqual(json.loads(p.stdout.readline()), CHANGED)
                    refused = json.loads(p.stdout.readline())
                    self.assertEqual(refused.get('id'), i, refused)
                    self.assertIn('error', refused)
                    self.assertIn('not forwarded', refused['error']['message'])
                p.stdin.write(encode(request('tools/list', 12)))
                p.stdin.flush()
                current = json.loads(p.stdout.readline())['result']['tools'][0]
                out, err = p.communicate(encode(request('tools/call', 13, name=current['name'])), timeout=5)
                self.assertEqual(json.loads(out)['result'][1], 1)
                self.assertEqual(err.splitlines().count(b'tools/call'), 1)
                self.assertEqual(err.splitlines().count(b'initialize'), 1)

    def test_added_tool_does_not_block_unchanged_operation(self):
        p = self.launch('dynamic-added', options=dict(stableUntilCall=True))
        out, err = p.communicate(encode(request('tools/call', 10, name='fixture')), timeout=5)
        results = list(map(json.loads, out.splitlines()))
        self.assertEqual(results[0], CHANGED)
        self.assertEqual(results[1]['result'][1], 1)
        self.assertEqual(err.splitlines().count(b'tools/call'), 1)

    def test_stale_call_read_while_large_list_is_blocked(self):
        p = self.launch('dynamic-large', options=dict(stableUntilCall=True), observe_pipe=True)
        p.stdin.write(encode(request('tools/list', 8)))
        p.stdin.flush()
        self.assertEqual(json.loads(p.stdout.readline()), CHANGED)
        # A megabyte cannot drain into this pipe with the reader paused.
        first = p.stdout.read(1)
        self.assertEqual(first, b'{')
        p.stdin.write(encode(request('tools/call', 9, name='fixture')))
        p.stdin.flush()
        pending = array('i', [0])
        deadline = time.monotonic() + 4
        while True:
            fcntl.ioctl(self.reader, termios.FIONREAD, pending)
            if not pending[0]:
                break
            self.assertLess(time.monotonic(), deadline, 'the entry did not consume the old request')
            time.sleep(0.005)
        p.stdin.close()
        reply = json.loads(first + p.stdout.readline())
        self.assertEqual(reply['result']['tools'][0]['description'], LARGE)
        remaining = list(map(json.loads, p.stdout))
        p.wait(5)
        self.assertNotIn(b'tools/call', p.stderr.read())
        self.assertEqual(len(remaining), 2)
        self.assertEqual(remaining[0].get('id'), 9)
        self.assertIn('not forwarded', remaining[0]['error']['message'])
        self.assertEqual(remaining[1]['params']['data'], LARGE)

    def test_ambiguous_calls_do_not_bypass_pending_refresh(self):
        p = self.launch('dynamic-silent', options=dict(stableUntilCall=True))
        p.stdin.write(encode(request('tools/call', 1, name='fixture')))
        p.stdin.flush()
        self.assertEqual(json.loads(p.stdout.readline()), CHANGED)
        self.assertIn('error', json.loads(p.stdout.readline()))
        invalid = [
            b'{"method":"tools/call","params":{"name":"fixture"},"id":1.0}\n',
            b'{"method":"tools/call","params":{"name":"fixture"},"id":1e0}\n',
            b'{"method":"ping","method":"tools/call","params":{"name":"fixture"},"id":9}\n',
            b'{"method":"tools/call","params":{"name":"fixture"}}\n'
        ]
        out, err = p.communicate(b''.join(invalid), timeout=5)
        self.assertNotIn(b'tools/call', err)
        replies = list(map(json.loads, out.splitlines()))
        self.assertEqual(len(replies), len(invalid))
        for reply in replies:
            self.assertIn('not forwarded', reply['error']['message'])

    def test_shutdown_grace_and_bound(self):
        for mode, broken_pipe in [('dynamic-save', False), ('dynamic-save', True), ('dynamic-stuck', False)]:
            with self.subTest(mode=mode, broken_pipe=broken_pipe):
                opts = dict(stableUntilCall=True, shutdownGraceSeconds=1.8)
                p = self.launch(mode, options=opts)
                p.stdin.write(encode(request('tools/call', 1, name='fixture')))
                p.stdin.flush()
                pid = json.loads(p.stdout.readline())['result'][0]
                start = time.monotonic()
                if broken_pipe:
                    p.stdout.close()
                    p.stdin.write(encode(request('tools/call', 2, name='fixture')))
                    p.stdin.flush()
                else:
                    p.terminate()
                p.wait(timeout=5)
                err = p.stderr.read()
                if mode == 'dynamic-save':
                    self.assertIn(b'saved', err)
                else:
                    self.assertGreaterEqual(time.monotonic() - start, 1.7)
                with self.assertRaises(ProcessLookupError):
                    os.kill(pid, 0)

    def test_child_exit_after_dispatch_never_retries(self):
        p = self.launch('closed')
        out, err = p.communicate(encode(request('tools/call', 7)), timeout=5)
        self.assertEqual(out, b'')
        self.assertEqual(err.splitlines().count(b'tools/call'), 1)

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
