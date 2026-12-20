"""Create an explicitly trusted static catalog from a private discovery fixture."""
import hashlib
import json
import os
import sys

from defer import executable, stamp, static_discovery


def catalog(command, profile, prefix):
    if not static_discovery(prefix):
        raise ValueError('expected complete discovery for an invariant tool list')
    if not os.path.isabs(command[0]) or not os.access(command[0], os.X_OK):
        raise ValueError('expected an absolute executable')
    paths = [command[0], *profile['watch'], *profile.get('absent', [])]
    if not all(os.path.isabs(p) for p in paths):
        raise ValueError('watch paths must be absolute')
    if any(stamp(p) is not None for p in profile.get('absent', [])):
        raise ValueError('cannot register while an alternate backend is installed')
    return dict(command=command, home=os.environ.get('HOME'),
                interpreters={k: executable(k) for k in profile['interpreters']},
                watch={p: stamp(p) for p in paths}, prefix=prefix)


def main(profile_path, destination, *args):
    with open(profile_path) as f:
        profile = json.load(f)
    body = json.dumps(catalog(list(args), profile, profile['prefix'])).encode()
    digest = hashlib.sha256(body).hexdigest()
    with open(destination, 'xb') as f:
        os.fchmod(f.fileno(), 0o600)
        f.write(body)
    print(digest)


if __name__ == '__main__':
    sys.exit(main(*sys.argv[1:]))
