"""Atomic publication of an already admitted, immutable Mobile Web snapshot."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

BUILD = r'[a-f0-9]{64}'


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
        temp.flush()
        os.fsync(temp.fileno())
    target = Path(temp.name)
    try:
        target.chmod(path.stat().st_mode & 0o777 if path.is_file() else 0o600)
        target.replace(path)
    finally:
        if target.exists():
            target.unlink()


def stage(root, build, files, retain=None):
    check(re.fullmatch(BUILD, build), 'Invalid release')
    releases = root/'releases'
    releases.mkdir(mode=0o755, exist_ok=True)
    dest = releases/build
    check(not dest.is_symlink() and not releases.is_symlink(), 'Unexpected release link')
    public = retain is not None
    with tempfile.TemporaryDirectory(dir=releases) as tmp:
        candidate = Path(tmp)/'site'
        candidate.mkdir()
        (candidate/'assets').mkdir()
        for name, data in files.items():
            check(re.fullmatch(r'(?:index\.html|mobile-release\.json|assets/[\w.-]+\.[a-z0-9]+(?:\.br|\.gz)?)', name),
                  'Invalid asset name')
            data = base64.b64decode(data, validate=True)
            item = candidate/name
            item.write_bytes(data)
            if public:
                item.chmod(0o644)
        manifest = json.loads((candidate/'mobile-release.json').read_bytes())
        check(manifest['buildId'] == build, 'Wrong snapshot')
        for file in manifest['files']:
            check(file['path'] in files and
                  'sha256:' + hashlib.sha256((candidate/file['path']).read_bytes()).hexdigest() == file['digest'],
                  'Release payload changed')
        if public:
            candidate.chmod(0o755)
            (candidate/'assets').chmod(0o755)
            old = json.loads((retain/'mobile-release.json').read_text())
            check(old['buildId'] == retain.name, 'Unexpected previous release')
            for member in old['files']:
                name = member['path']
                if not re.fullmatch(r'assets/[a-zA-Z0-9_.-]+', name):
                    continue
                asset, path = retain/name, candidate/name
                check(not asset.is_symlink() and asset.is_file() and
                      'sha256:' + hashlib.sha256(asset.read_bytes()).hexdigest() == member['digest'],
                      'Unexpected previous asset')
                if path.exists():
                    check(asset.read_bytes() == path.read_bytes(), 'Immutable URL conflict')
                else:
                    os.link(asset, path)
        if not dest.exists():
            candidate.rename(dest)
        elif public:
            for asset in (candidate/'assets').iterdir():
                path = dest/'assets'/asset.name
                if not path.exists():
                    os.link(asset, path)
                check(not path.is_symlink() and asset.read_bytes() == path.read_bytes(), 'Historical asset conflict')
        for name in files:
            check(not (dest/name).is_symlink() and (dest/name).read_bytes() == base64.b64decode(files[name]),
                  'Staged payload mismatch')
        return dest


def gateway(config, request):
    root = Path(config['stateDirectory']) / 'mobile-web'
    pointer = root/'current.json'
    check(not root.is_symlink() and not pointer.is_symlink(), 'Unexpected release pointer')
    if not request.get('files'):
        return json.loads(pointer.read_text()) if pointer.exists() else None
    root.mkdir(mode=0o700, exist_ok=True)
    with open(root/'publish.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        before = json.loads(pointer.read_text()) if pointer.exists() else None
        owner = dict(schema='agentmux.gateway-mobile.v1', runtimeId=config['runtimeId'], domain=config['domain'])
        if before:
            check(all(before[k] == v for k, v in owner.items()), 'Gateway owner changed')
        release = request['release']
        check(before == request['expected'], 'Gateway release changed')
        stage(root, release['buildId'], request['files'])
        if request['apply'] and (not before or before['buildId'] != release['buildId']):
            upcoming = dict(owner, **release)
            if before:
                upcoming['previous'] = dict(buildId=before['buildId'], digest=before['digest'])
            write(pointer, json.dumps(upcoming).encode())
        return json.loads(pointer.read_text()) if pointer.exists() else None


def edge(config, request):
    site, root = Path(config['site']), Path(config['root'])
    check(site.is_absolute() and root.is_absolute() and not site.is_symlink(), 'Invalid site')
    original = site.read_bytes()
    old = original.decode()
    match = re.findall(r'(?m)^\s*root "' + re.escape(str(root)) + '/releases/(' + BUILD + ')";', old)
    check(len(match) == 1 and 'server_name ' + config['hostname'] + ';' in old, 'Wrong site')
    previous = root/'releases'/match[0]
    status = dict(buildId=match[0], configDigest=hashlib.sha256(original).hexdigest())
    if not request.get('files'):
        return status
    check(status == request['expected'], 'Web release changed')
    build = request['release']['buildId']
    target = stage(root, build, request['files'], previous)
    if not request['apply']:
        return status
    # Preserve the existing WSS location, TLS, compression and all other sites.
    updated = old.replace(str(previous)+'";', str(target)+'";', 1)
    workers = [name for name in request['files'] if re.fullmatch(r'assets/agentmux-offline-[a-zA-Z0-9_-]+[.]js', name)]
    check(len(workers) == 1, 'Expected one verified worker')
    prefix = 'map $request_uri $amux_mobile_sw_scope {\n'
    if updated.startswith(prefix):
        updated = updated.split('\n}\n', 1)[1]
    if 'Service-Worker-Allowed' not in updated:
        header = '    add_header X-Content-Type-Options'
        check(updated.count(header) == 1, 'Site requires a worker scope header')
        updated = updated.replace(header, '    add_header Service-Worker-Allowed $amux_mobile_sw_scope;\n' + header)
    check(updated.count('add_header Service-Worker-Allowed $amux_mobile_sw_scope;') == 1, 'Unexpected worker scope')
    updated = (prefix + '    default "";\n    "~^/' + workers[0].replace('.', '[.]') +
               '([?].*)?$" /;\n}\n' + updated)
    check(site.read_bytes() == original, 'Site changed during staging')
    if updated != old:
        write(site, updated.encode())
        try:
            subprocess.check_call(['nginx', '-t'])
            subprocess.check_call(['systemctl', 'reload', 'nginx'])
        except Exception:
            if site.read_bytes() == updated.encode():
                write(site, original)
                subprocess.check_call(['nginx', '-t'])
                subprocess.check_call(['systemctl', 'reload', 'nginx'])
            raise
    return dict(buildId=build, configDigest=hashlib.sha256(updated.encode()).hexdigest())


if __name__ == '__main__':
    data = json.load(sys.stdin)
    if data['kind'] == 'gateway':
        print(json.dumps(gateway(data['config'], data)))
    elif data['kind'] == 'edge':
        if not data.get('files'):
            print(json.dumps(edge(data['config'], data)))
            sys.exit()
        with open('/run/amux-mobile-deploy.lock', 'a') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            print(json.dumps(edge(data['config'], data)))
