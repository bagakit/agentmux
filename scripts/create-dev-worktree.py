"""Create .worktrees/NAME at the committed HEAD, detached from any branch."""
import argparse
import ctypes
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile


def git(*args, cwd=None, data=None):
    return subprocess.check_output(["git", *args], cwd=cwd, input=data)


def native_checkout():
    if sys.platform != "darwin":
        return True
    # Preserve checkout hooks (including relative hooks shipped in the tree),
    # sparse patterns and implicit line-ending conversions.
    hooks = git("config", "--default", "", "core.hooksPath").strip()
    return ((hooks and not os.path.isabs(hooks)) or
            os.path.lexists(git("rev-parse", "--git-path", "hooks/post-checkout").rstrip(b"\n")) or
            git("config", "--default", "false", "--bool", "core.sparseCheckout").strip() != b"false" or
            git("config", "--default", "false", "core.autocrlf").strip() != b"false")


def matches(lib, file, oid, mode, size):
    info = os.fstat(file.fileno())
    if (not stat.S_ISREG(info.st_mode) or info.st_flags or info.st_nlink != 1 or
            stat.S_IMODE(info.st_mode) != mode or info.st_size != size):
        return False
    attrs = ctypes.create_string_buffer(256)
    n = lib.flistxattr(file.fileno(), attrs, len(attrs), 0)
    if n < 0 or attrs.raw[:n] not in (b"", b"com.apple.provenance\0"):
        return False
    digest = hashlib.new("sha1" if len(oid) == 40 else "sha256")
    digest.update(b"blob %d\0" % info.st_size)
    while file.tell() < size:
        chunk = file.read(min(size - file.tell(), 128 * 1024))
        if not chunk:
            return False
        digest.update(chunk)
    return not file.read(1) and digest.hexdigest().encode() == oid


def clone(lib, path, target, staging, oid, mode, size):
    # Darwin O_NOFOLLOW_ANY rejects symlinks anywhere in the source path.
    # Clone the opened inode, inherit destination ACLs and publish only a
    # reverified snapshot. Never trust the source index or copy by pathname.
    try:
        with open(path, "rb", opener=lambda p, flags: os.open(p, flags | 0x20000000 | os.O_NONBLOCK)) as src:
            if not matches(lib, src, oid, mode, size):
                return 0
            dest = target / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            # AT_FDCWD, CLONE_NOOWNERCOPY | CLONE_NOFOLLOW_ANY
            if lib.fclonefileat(src.fileno(), -2, staging, 0x02 | 0x08):
                return 0
            try:
                with open(staging, "rb") as snapshot:
                    if not matches(lib, snapshot, oid, mode, size):
                        return 0
                    # RENAME_EXCL | RENAME_NOFOLLOW_ANY
                    if lib.renamex_np(staging, os.fsencode(dest), 0x04 | 0x10):
                        return 0
                    return snapshot.tell()
            finally:
                if os.path.lexists(staging):
                    os.unlink(staging)
    except OSError:
        return 0


def populate(target, entries):
    git("read-tree", "HEAD", cwd=target)
    paths = b"".join(name + b"\0" for name in entries)
    attrs = git("check-attr", "--cached", "-a", "-z", "--stdin", cwd=target, data=paths)
    special = set(attrs.split(b"\0")[::3])
    mask = os.umask(0o077)
    os.umask(mask)
    lib = ctypes.CDLL(None)
    files = size = 0
    remaining = bytearray()
    with tempfile.TemporaryDirectory(dir=target) as temp:
        staging = os.fsencode(Path(temp) / "snapshot")
        for name, (mode, oid, length) in entries.items():
            count = 0
            if name not in special and mode in (b"100644", b"100755") and length >= 12 * 1024:
                permissions = (0o777 if mode == b"100755" else 0o666) & ~mask
                count = clone(lib, os.fsdecode(name), target, staging, oid, permissions, length)
            if count:
                files += 1
                size += count
            else:
                remaining.extend(name + b"\0")
    git("checkout-index", "-u", "-z", "--stdin", cwd=target, data=remaining)
    git("update-index", "--refresh", cwd=target)
    return files, size


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    name = parser.parse_args().name
    if not name or name in (".", "..") or Path(name).name != name:
        parser.error("Choose a single new directory name.")
    if any(k in os.environ for k in ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE")):
        parser.error("Run outside Git hooks with no Git directory, index or worktree overrides.")
    if git("rev-parse", "--show-toplevel").rstrip(b"\n") != os.getcwdb():
        parser.error("Run from the repository root.")
    root = Path(".worktrees")
    target = root / name
    if root.is_symlink() or os.path.lexists(target) or subprocess.run(["git", "check-ignore", "-q", "--", target]).returncode:
        parser.error("Expected a new ignored directory under a local .worktrees directory.")
    commit = git("rev-parse", "--verify", "HEAD^{commit}").strip()
    entries = {}
    if not native_checkout():
        for entry in git("ls-tree", "-rzl", commit).split(b"\0")[:-1]:
            meta, path = entry.split(b"\t", 1)
            mode, kind, oid, length = meta.split()
            if kind != b"blob" or not length.isdigit():
                entries.clear()
                break
            entries[path] = mode, oid, int(length)
    root.mkdir(exist_ok=True)
    target.mkdir(mode=0o700)
    flags = ["--no-checkout"] if entries else []
    git("worktree", "add", "--detach", *flags, "--", str(target), commit)
    files, size = populate(target, entries) if entries else (0, 0)
    print(f"{target} cloned_files={files} cloned_logical_bytes={size}")


if __name__ == "__main__":
    main()
