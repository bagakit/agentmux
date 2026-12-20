"""Opt-in stdio entry for servers with an invariant, public discovery sequence.

Only the declared startup prefix can be answered locally. The first other byte
sequence promotes this connection to a private child for its entire lifetime.
"""
import hashlib
import json
import os
import signal
import sys

# A client can write a whole request and close its input while waiting for
# the reply. Bound disconnected startup by the original discovery window.
DISCONNECTED_STARTUP_SECONDS = 60


def stamp(path):
    try:
        s = os.stat(path)
    except FileNotFoundError:
        return None
    return [os.path.realpath(path), s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]


def executable(name):
    for directory in os.get_exec_path():
        path = os.path.join(directory, name)
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return stamp(path)
    return None


def read_spec(path, digest, command):
    with open(path, 'rb') as f:
        raw = f.read()
    if hashlib.sha256(raw).hexdigest() != digest:
        return None
    spec = json.loads(raw)
    if spec['command'] != command or not static_discovery(spec['prefix']):
        return None
    return spec if matches_installation(spec) else None


def matches_installation(spec):
    return (spec['home'] == os.environ.get('HOME')
            and all(executable(name) == s for name, s in spec['interpreters'].items())
            and all(stamp(p) == s for p, s in spec['watch'].items()))


def static_discovery(prefix):
    methods = [request['method'] for request, _ in prefix]
    standard = ['initialize', 'notifications/initialized', 'tools/list']
    if methods not in (standard, ['server/discover'] + standard):
        return None
    if len(prefix) == 4 and prefix[0][1]['error']['code'] not in (-32601, -32602):
        return None
    if any('id' in req or req['jsonrpc'] != '2.0' or
           (res is None) != (req['method'] == 'notifications/initialized') or
           (res is not None and ('id' in res or res['jsonrpc'] != '2.0'))
           for req, res in prefix):
        return None
    init, _, tools = prefix[-3:]
    if (init[1]['result']['capabilities']['tools'].get('listChanged')
            or tools[1]['result'].get('nextCursor') or not tools[1]['result']['tools']):
        return None
    return prefix


def send(stream, data):
    stream.write(data)
    stream.flush()


def encode(message):
    return json.dumps(message, separators=(',', ':')).encode() + b'\n'


def relay(source, child):
    # Keep the two directions independent: an outstanding request may need a
    # client reply or cancellation before the server can produce any output.
    import threading

    def forward():
        try:
            while chunk := source.read1(65536):
                send(child.stdin, chunk)
        except BrokenPipeError:
            pass
        finally:
            child.stdin.close()

    threading.Thread(target=forward, daemon=True).start()
    while chunk := child.stdout.read1(65536):
        send(sys.stdout.buffer, chunk)


def stop(child):
    # Only our private process, and only on an aborted/disconnected transport.
    import subprocess

    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def watch_disconnect(child, ready):
    # Watch only for the client closing its pipe. Do not
    # consume client frames while the child is still negotiating.
    import select

    poller = select.poll()
    poller.register(0, select.POLLHUP)
    poller.poll()
    if not ready.wait(timeout=DISCONNECTED_STARTUP_SECONDS):
        stop(child)


def replay(stream, answered):
    for line, expected in answered:
        send(stream.stdin, line)
        if expected is None:
            continue
        for raw in stream.stdout:
            response = json.loads(raw)
            if response == expected:
                break
            method = response.get('method')
            if 'id' in response or not method or method == 'notifications/tools/list_changed':
                sys.exit('MCP discovery changed. Reconnect using the original command.')
            # Only progress for the already completed request is stale.
            if method == 'notifications/progress':
                meta = json.loads(line).get('params', {}).get('_meta', {})
                if ('progressToken' in meta and
                        response.get('params', {}).get('progressToken') == meta['progressToken']):
                    continue
            send(sys.stdout.buffer, raw)
        else:
            sys.exit('MCP server closed during discovery.')


def promote(command, source, answered, first, spec):
    import subprocess
    import threading

    if answered and not matches_installation(spec):
        sys.exit('MCP installation changed. Reconnect using the original command.')
    ready = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(128 + signal.SIGTERM))
    child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        threading.Thread(target=watch_disconnect, args=(child, ready), daemon=True).start()
        replay(child, answered)
        ready.set()
        send(child.stdin, first)
        relay(source, child)
        return child.wait()
    finally:
        ready.set()
        stop(child)


def serve(command, spec):
    # Use our own buffered fd so a blocked reader cannot retain a Python
    # interpreter shutdown lock on sys.stdin.
    source = os.fdopen(os.dup(0), 'rb')
    answered = []
    for request, response in spec['prefix']:
        # Larger frames are forwarded intact to the original server.
        line = source.readline(65536)
        if not line:
            return 0
        if not line.endswith(b"\n"):
            return promote(command, source, answered, line, spec)
        try:
            message = json.loads(line)
        except (ValueError, RecursionError):
            message = None
        if not isinstance(message, dict) or ('id' in message) != (response is not None):
            return promote(command, source, answered, line, spec)
        request_id = message.pop('id', None)
        if message != request or (response is not None and type(request_id) not in (int, str)):
            return promote(command, source, answered, line, spec)
        reply = None
        if response is not None:
            reply = dict(response, id=request_id)
            send(sys.stdout.buffer, encode(reply))
        answered.append((line, reply))
    first = source.read1(65536)
    return promote(command, source, answered, first, spec) if first else 0


def main(path, digest, *args):
    command = list(args)
    try:
        spec = read_spec(path, digest, command)
    except (OSError, ValueError, KeyError, TypeError, RecursionError, AttributeError):
        spec = None
    if not spec:
        os.execv(command[0], command)
    return serve(command, spec)


if __name__ == '__main__':
    sys.exit(main(*sys.argv[1:]))
