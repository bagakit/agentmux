"""Exercise the development command against real, private Git repositories."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("create-dev-worktree.py").resolve()
BODY = b"original\n" * 2048


class DevWorktree(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.target = self.root / ".worktrees" / "trial"
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
        self.git("init", "-q")
        (self.root / ".gitignore").write_text(".worktrees\n")
        (self.root / ".gitattributes").write_text("filtered filter=label\n")
        (self.root / "folder").mkdir()
        for name in ["clean", "dirty", "staged", "filtered", "folder/file", "metadata", "private", "line\nbreak"]:
            (self.root / name).write_bytes(BODY)
        (self.root / "link").symlink_to("clean")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-verify", "-qm", "fixture")

    def git(self, *args, cwd=None):
        return subprocess.check_output(["git", *args], cwd=cwd or self.root, env=self.env)

    def create(self, name="trial"):
        return subprocess.check_output([sys.executable, str(SCRIPT), name], cwd=self.root, env=self.env, stderr=subprocess.STDOUT)

    def test_exact_checkout_and_independent_writes(self):
        self.git("config", "filter.label.smudge", "sed s/original/expanded/g")
        self.git("config", "filter.label.clean", "sed s/expanded/original/g")
        (self.root / "dirty").write_bytes(b"modified\n" * 2048)
        (self.root / "staged").write_bytes(b"unpublished\n" * 2048)
        self.git("add", "staged")
        (self.root / "untracked").write_text("local")
        (self.root / "folder").rename(self.root / "elsewhere")
        (self.root / "folder").symlink_to("elsewhere")
        (self.root / "private").chmod(0o400)
        if sys.platform == "darwin":
            subprocess.check_call(["xattr", "-w", "dev.note", "local", "metadata"], cwd=self.root)
        before = self.git("status", "--porcelain", "-z")
        result = self.create()
        self.assertEqual(self.git("status", "--porcelain", "-z"), before)
        self.assertEqual(self.git("rev-parse", "HEAD", cwd=self.target), self.git("rev-parse", "HEAD"))
        self.assertEqual(self.git("branch", "--show-current", cwd=self.target), b"")
        self.assertEqual(self.git("status", "--porcelain", cwd=self.target), b"")
        self.assertFalse((self.target / "untracked").exists())
        self.assertEqual(os.readlink(self.target / "link"), "clean")
        self.assertEqual((self.target / "filtered").read_bytes(), BODY.replace(b"original", b"expanded"))
        for name in ["dirty", "staged", "folder/file", "metadata", "private", "line\nbreak"]:
            self.assertEqual((self.target / name).read_bytes(), BODY)
        self.assertEqual((self.target / "private").stat().st_mode, (self.target / "dirty").stat().st_mode)
        if sys.platform == "darwin":
            self.assertIn(f"cloned_files=2 cloned_logical_bytes={2 * len(BODY)}".encode(), result)
            self.assertNotIn(b"dev.note", subprocess.check_output(["xattr", "metadata"], cwd=self.target))
        self.assertFalse((self.target / "clean").samefile(self.root / "clean"))
        (self.target / "clean").write_text("only in the new tree")
        self.assertEqual((self.root / "clean").read_bytes(), BODY)
        (self.root / "clean").write_text("only in the source")
        self.assertEqual((self.target / "clean").read_text(), "only in the new tree")

    def test_checkout_hook_keeps_native_behavior(self):
        hook = self.root / ".git/hooks/post-checkout"
        hook.write_text('#!/bin/sh\nprintf "%s\\n" "$2" >>hook-ran\n')
        hook.chmod(0o755)
        self.assertIn(b"cloned_files=0", self.create())
        self.assertEqual((self.target / "hook-ran").read_bytes(), self.git("rev-parse", "HEAD"))

    def test_no_existing_or_redirected_targets(self):
        self.target.mkdir(parents=True)
        for name in ["trial", "../other", "."]:
            with self.assertRaises(subprocess.CalledProcessError):
                self.create(name)
        self.assertEqual(list(self.target.iterdir()), [])
        self.target.parent.rename(self.root / "storage")
        self.target.parent.symlink_to("storage")
        with self.assertRaises(subprocess.CalledProcessError):
            self.create("another")
        self.assertFalse((self.root / "storage/another").exists())


if __name__ == "__main__":
    unittest.main()
