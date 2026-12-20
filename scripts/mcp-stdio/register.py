"""Register an audited pre-use catalog from a private discovery fixture."""
import hashlib
import json
import os
import sys

from defer import can_defer, decode, executable, stamp, valid_discovery


def catalog(command, profile, prefix):
    options = {k: profile[k] for k in ('stableUntilCall', 'repeatList', 'ping', 'environment',
                                      'emptyState', 'shutdownGraceSeconds')
               if k in profile}
    if not valid_discovery(dict(prefix=prefix, **options)):
        raise ValueError('expected complete discovery for an invariant pre-use tool list')
    for values in options.get('environment', {}).values():
        if not isinstance(values, list) or not all(v is None or isinstance(v, str) for v in values):
            raise ValueError('expected explicit non-sensitive environment alternatives')
    if not os.path.isabs(command[0]) or not os.access(command[0], os.X_OK):
        raise ValueError('expected an absolute executable')
    paths = [command[0], *profile['watch'], *profile.get('absent', [])]
    entry = profile.get('entryWatch', [])
    if not all(os.path.isabs(p) for p in [*paths, *entry, *options.get('emptyState', {})]):
        raise ValueError('watch paths must be absolute')
    if any(stamp(p) is not None for p in profile.get('absent', [])):
        raise ValueError('cannot register while an alternate backend is installed')
    spec = dict(command=command, home=os.environ.get('HOME'),
                interpreters={k: executable(k) for k in profile['interpreters']},
                watch={p: stamp(p) for p in paths}, entryWatch={p: stamp(p) for p in entry},
                prefix=prefix, **options)
    if not can_defer(spec):
        raise ValueError('registration conditions do not hold')
    return spec


def main(profile_path, destination, *args):
    with open(profile_path) as f:
        profile = decode(f.read())
    body = json.dumps(catalog(list(args), profile, profile['prefix'])).encode()
    digest = hashlib.sha256(body).hexdigest()
    with open(destination, 'xb') as f:
        os.fchmod(f.fileno(), 0o600)
        f.write(body)
    print(digest)


if __name__ == '__main__':
    sys.exit(main(*sys.argv[1:]))
