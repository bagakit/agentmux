"""Defer a private stdio server with an audited, invariant pre-use catalog."""
import hashlib
import json
import os
import signal
import stat
import sys

# A client can write a whole request and close its input while waiting for
# the reply. Bound disconnected startup by the original discovery window.
DISCONNECTED_STARTUP_SECONDS = 60
# Larger input bypasses local discovery. A private empty-state template
# should also fit in one frame; never load an unbounded live state file.
FRAME_BYTES = 65536


def unique_fields(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('duplicate JSON member')
    return obj


def invalid_number(_):
    raise ValueError('invalid JSON number')


def finite_float(value):
    n = float(value)
    if abs(n) == float('inf'):
        invalid_number(value)
    return n


def decode(data):
    return json.loads(data, object_pairs_hook=unique_fields, parse_constant=invalid_number,
                      parse_float=finite_float)


def same(a, b):
    # Python dict equality accepts True for 1, including within inputSchema.
    return (json.dumps(a, sort_keys=True, allow_nan=False)
            == json.dumps(b, sort_keys=True, allow_nan=False))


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
    spec = decode(raw)
    if spec['command'] != command or not valid_discovery(spec):
        return None
    return spec if can_defer(spec) else None


def empty_state(path, expected):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), 'rb') as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
            return False
        data = f.read(FRAME_BYTES + 1)
        return len(data) <= FRAME_BYTES and same(decode(data), expected)


def can_defer(spec):
    return matches_installation(spec) and entry_unchanged(spec)


def entry_unchanged(spec):
    # A different connection can legitimately change local runtime
    # state after discovery. On handoff the same program must confirm the
    # advertised replies, even if a fresh client would now connect directly.
    try:
        return (all(stamp(p) == s for p, s in spec.get('entryWatch', {}).items())
                and all(empty_state(p, empty) for p, empty in spec.get('emptyState', {}).items()))
    except (OSError, ValueError, RecursionError):
        return False


def matches_installation(spec):
    return (spec['home'] == os.environ.get('HOME')
            and all(os.getenv(k) in values for k, values in spec.get('environment', {}).items())
            and all(executable(name) == s for name, s in spec['interpreters'].items())
            and all(stamp(p) == s for p, s in spec['watch'].items()))


def plain_probe(request, method):
    # No cursors, extensions, authorization or other request metadata.
    if not isinstance(request, dict):
        return False
    params = request.get('params', {})
    base = {'jsonrpc': '2.0', 'method': method}
    if request != base and request != dict(base, params=params):
        return False
    if params == {}:
        return True
    if not isinstance(params, dict) or not isinstance(params.get('_meta'), dict):
        return False
    token = params['_meta'].get('progressToken')
    return type(token) in (int, str) and params == {'_meta': {'progressToken': token}}


def valid_discovery(spec):
    grace = spec.get('shutdownGraceSeconds', 0.5)
    if type(grace) not in (int, float) or not 0 < grace < float('inf'):
        return False
    prefix = spec['prefix']
    methods = [request['method'] for request, _ in prefix]
    standard = ['initialize', 'notifications/initialized', 'tools/list']
    if methods not in (standard, ['server/discover'] + standard):
        return False
    if len(prefix) == 4 and prefix[0][1]['error']['code'] not in (-32601, -32602):
        return False
    if any('id' in req or req['jsonrpc'] != '2.0' or
           (res is None) != (req['method'] == 'notifications/initialized') or
           (res is not None and ('id' in res or res['jsonrpc'] != '2.0'))
           for req, res in prefix):
        return False
    init, _, tools = prefix[-3:]
    changed = init[1]['result']['capabilities']['tools'].get('listChanged', False)
    if type(changed) is not bool:
        return False
    if changed:
        # Registration must explicitly establish the boundary. Never infer
        # pre-use stability from two matching samples or this capability alone.
        if spec.get('stableUntilCall') is not True:
            return False
    if 'ping' in spec:
        request, response = spec['ping']
        if not plain_probe(request, 'ping') or response != {'jsonrpc': '2.0', 'result': {}}:
            return False
    return (not tools[1]['result'].get('nextCursor') and bool(tools[1]['result']['tools'])
            and (spec.get('repeatList') is not True or plain_probe(tools[0], 'tools/list')))


def send(stream, data):
    stream.write(data)
    stream.flush()


def encode(message):
    return json.dumps(message, separators=(',', ':')).encode() + b'\n'


def relay(source, child, first, unchanged):
    # Keep the two directions independent: an outstanding request may need a
    # client reply or cancellation before the server can produce any output.
    import threading

    refreshing = unchanged is not None
    output = threading.Lock()
    checking = threading.Lock()
    lists = set()

    def guarded(line):
        # Check before waiting for output: a large list can still be writing
        # when this request arrives. Its eventual completion cannot authorize
        # a stale call already read from the pipe.
        with checking:
            if refreshing:
                msg = parse_frame(line)
                params = msg.get('params') if msg else None
                request_id = msg.get('id') if msg else None
                if not msg or ('id' in msg and type(request_id) not in (int, str)):
                    with output:
                        reject(None, 'Ambiguous request during tools/list refresh. Request not forwarded.')
                    return
                if msg.get('method') == 'tools/call':
                    name = params.get('name') if isinstance(params, dict) else None
                    if request_id is None or not isinstance(name, str) or name not in unchanged:
                        with output:
                            reject(request_id, 'Tool declaration changed. Request not forwarded. '
                                   'Refresh tools/list on this connection before calling.')
                        return
                if (request_id is not None and msg.get('method') == 'tools/list'
                        and not (isinstance(params, dict) and 'cursor' in params)):
                    with output:
                        lists.add(request_id)
        send(child.stdin, line)

    def forward():
        try:
            if refreshing:
                guarded(first if first.endswith(b'\n') else first + source.readline())
                while refreshing:
                    line = source.readline()
                    if not line:
                        return
                    guarded(line)
            while chunk := source.read1(65536):
                send(child.stdin, chunk)
        except BrokenPipeError:
            pass
        finally:
            child.stdin.close()

    if not refreshing:
        send(child.stdin, first)
    threading.Thread(target=forward, daemon=True).start()
    while refreshing:
        raw = child.stdout.readline()
        if not raw:
            return
        msg = parse_frame(raw) or {}
        request_id = msg.get('id')
        with output:
            send(sys.stdout.buffer, raw)
            if type(request_id) in (int, str) and request_id in lists and 'method' not in msg:
                lists.remove(request_id)
                result = msg.get('result')
                if (isinstance(result, dict) and isinstance(result.get('tools'), list)
                        and not result.get('nextCursor')):
                    refreshing = False
    # A refusal that waited behind the last list must finish before switching
    # to arbitrary-sized chunks. Never hold output while waiting for checking.
    if unchanged is not None:
        with checking:
            pass
    while chunk := child.stdout.read1(65536):
        send(sys.stdout.buffer, chunk)


def stop(child, grace=0.5):
    # Only our private process, and only on an aborted/disconnected transport.
    import subprocess

    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=grace)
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


class HandoffError(Exception):
    pass


def declarations(tools):
    if not isinstance(tools, list):
        raise HandoffError('Invalid MCP tool list.')
    by_name = {}
    for tool in tools:
        name = tool.get('name')
        if not isinstance(name, str) or not name or name in by_name:
            raise HandoffError('Invalid MCP tool declaration.')
        by_name[name] = tool
    return by_name


LIST_CHANGED = 'notifications/tools/list_changed'


def replay(stream, answered, dynamic):
    notified = False
    for line, expected in answered:
        send(stream.stdin, line)
        if expected is None:
            continue
        request = decode(line)
        for raw in stream.stdout:
            response = decode(raw)
            if same(response, expected):
                break
            if dynamic and request['method'] == 'tools/list':
                tools = response.get('result', {}).get('tools')
                # Only a changed array of declarations is negotiable. IDs,
                # initialization, pagination and all other fields must match.
                if same(response, dict(expected, result=dict(expected['result'], tools=tools))):
                    old = declarations(expected['result']['tools'])
                    live = declarations(tools)
                    if not notified:
                        send(sys.stdout.buffer, encode(dict(jsonrpc='2.0', method=LIST_CHANGED)))
                    return {name for name, tool in old.items() if same(tool, live.get(name))}
            method = response.get('method')
            if 'id' in response or not method:
                raise HandoffError('MCP discovery changed.')
            # Only progress for the already completed request is stale.
            if method == 'notifications/progress':
                meta = request.get('params', {}).get('_meta', {})
                if ('progressToken' in meta and
                        same(response.get('params', {}).get('progressToken'), meta['progressToken'])):
                    continue
            send(sys.stdout.buffer, raw)
            if method == LIST_CHANGED:
                if not dynamic:
                    raise HandoffError('MCP discovery changed.')
                notified = True
        else:
            raise HandoffError('MCP server closed during discovery.')


def parse_frame(line):
    # Preserve oversized or incomplete input for the real server.
    if line.endswith(b'\n'):
        try:
            message = decode(line)
            if isinstance(message, dict):
                return message
        except (ValueError, RecursionError):
            pass
    return None


def reject(request_id, detail):
    error = dict(code=-32000, message=detail)
    send(sys.stdout.buffer, encode(dict(jsonrpc='2.0', id=request_id, error=error)))


def failed_handoff(first, reason):
    # Only used before attempting the first write. An uncertain delivery
    # after that boundary must never be described as undelivered or retried.
    detail = reason + ' Request not forwarded. Reconnect using the original command.'
    message = parse_frame(first)
    if message and 'method' in message and type(message.get('id')) in (int, str):
        reject(message['id'], detail)
    print(detail, file=sys.stderr)
    return 1


def promote(command, source, answered, first, spec):
    import subprocess
    import threading

    ready = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(128 + signal.SIGTERM))
    try:
        if answered and not matches_installation(spec):
            return failed_handoff(first, 'MCP installation changed.')
        child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    except (OSError, ValueError, RecursionError):
        return failed_handoff(first, 'MCP startup failed.')
    grace = 0.5
    try:
        threading.Thread(target=watch_disconnect, args=(child, ready), daemon=True).start()
        try:
            dynamic = spec['prefix'][-3][1]['result']['capabilities']['tools'].get('listChanged')
            unchanged = replay(child, answered, dynamic)
        except HandoffError as exc:
            return failed_handoff(first, str(exc))
        except (OSError, ValueError, RecursionError, AttributeError):
            return failed_handoff(first, 'MCP discovery failed.')
        grace = spec.get('shutdownGraceSeconds', grace)
        ready.set()
        relay(source, child, first, unchanged)
        return child.wait()
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        ready.set()
        stop(child, grace)


def serve(command, spec):
    # Use our own buffered fd so a blocked reader cannot retain a Python
    # interpreter shutdown lock on sys.stdin.
    source = os.fdopen(os.dup(0), 'rb')
    answered = []
    prefix = spec['prefix']
    while True:
        line = source.readline(FRAME_BYTES)
        if not line:
            return 0
        message = parse_frame(line)
        if message is None or ('id' in message and type(message['id']) not in (int, str)):
            return promote(command, source, answered, line, spec)
        request_id = message.pop('id', None)
        index = len(answered)
        if index >= len(prefix) - 1 and request_id is not None:
            if message.get('method') in ('ping', 'tools/list') and not entry_unchanged(spec):
                return promote(command, source, answered, line, spec)
            if 'ping' in spec and plain_probe(message, 'ping'):
                send(sys.stdout.buffer, encode(dict(spec['ping'][1], id=request_id)))
                continue
            if spec.get('repeatList') is True and plain_probe(message, 'tools/list'):
                reply = dict(prefix[-1][1], id=request_id)
                send(sys.stdout.buffer, encode(reply))
                # Only one complete list is needed to establish the backend.
                if index < len(prefix):
                    answered.append((line, reply))
                continue
        if index == len(prefix) or (index == len(prefix) - 1 and spec.get('repeatList') is True):
            return promote(command, source, answered, line, spec)
        request, response = prefix[index]
        if not same(message, request) or (request_id is None) != (response is None):
            return promote(command, source, answered, line, spec)
        reply = None
        if response is not None:
            reply = dict(response, id=request_id)
            send(sys.stdout.buffer, encode(reply))
        answered.append((line, reply))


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
