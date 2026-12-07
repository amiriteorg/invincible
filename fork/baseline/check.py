#!/usr/bin/env python3
# check.py <node's bin folder> <packages folder, or -> <test file>...: a task's hidden check, run with python3 -I inside the
# walled unit fork/baseline/run.mjs starts for it (a dynamic user, no network). On stdin, one tar root made with git archive
# from the task's own repository: tree/ (the parent's files), agent.patch (what the agent changed, as git diffs it against
# the parent: the agent's work reaches the check through git apply alone) and hidden/ (the merge commit's test files). The
# agent's change goes onto the parent and the hidden tests over it; then they run. Stdout ends with the reporter's lines
# between two copies of a mark made after the tests ended, so nothing they print can pass for one.
# Python's tarfile, not GNU tar: the unit's seccomp filter (RestrictSUIDSGID, which DynamicUser brings) makes tar 1.35's
# every file creation fail with ENOSYS.
import os
import pathlib
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import uuid

# A test file whose processes outlive it keeps node --test waiting past any test's own timeout (a bug that leaves them
# behind does just that): the whole run gets this long, then its process group goes, and what was reported counts.
RUN_LIMIT = 15 * 60
# Where node's reporter writes the verdict; fork/baseline/lib.mjs flags a patch that names it (its VERDICT_FILE).
VERDICT_FILE = "baseline-verdict.jsonl"


def overlay(hidden, tree):
    """The hidden files over the tree, replacing whatever the agent left at their paths or above them, link or file."""
    for source in sorted(path for path in hidden.rglob("*") if not path.is_dir()):
        relative = source.relative_to(hidden)
        target = tree
        for part in relative.parts[:-1]:
            target = target / part
            if target.is_symlink() or (target.exists() and not target.is_dir()):
                target.unlink()
            target.mkdir(exist_ok=True)
        target = target / relative.name
        if target.is_dir() and not target.is_symlink():
            shutil.rmtree(target)
        elif target.is_symlink() or target.exists():
            target.unlink()
        shutil.copy2(source, target, follow_symlinks=False)


def main():
    node, packages, *files = sys.argv[1:]
    here = pathlib.Path(__file__).resolve().parent
    env = {**os.environ, "PATH": f"{node}:/usr/bin:/bin"}
    # Started under a test runner (fork/baseline/check.test.ts), node --test would report to it rather than to the reporter.
    env.pop("NODE_TEST_CONTEXT", None)
    with tempfile.TemporaryDirectory() as folder:
        work = pathlib.Path(folder)
        with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
            archive.extractall(work, filter="tar")
        tree = work / "tree"
        patch = work / "agent.patch"
        if patch.stat().st_size > 0:
            applied = subprocess.run(["git", "apply", "--whitespace=nowarn", str(patch)], cwd=tree, env=env)
            if applied.returncode != 0:
                print("check: the agent's change doesn't apply to the parent", file=sys.stderr)
                return 3
        overlay(work / "hidden", tree)
        if packages != "-":
            modules = tree / "node_modules"
            if modules.is_dir() and not modules.is_symlink():
                shutil.rmtree(modules)
            elif modules.is_symlink() or modules.exists():
                modules.unlink()
            modules.symlink_to(pathlib.Path(packages) / "node_modules")
        reported = work / VERDICT_FILE
        tests = subprocess.Popen(
            ["node", "--test", "--test-concurrency=1", "--test-timeout=300000"]
            + [f"--test-reporter={here / 'reporter.mjs'}", f"--test-reporter-destination={reported}", *files],
            cwd=tree,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        try:
            tests.wait(timeout=RUN_LIMIT)
        except subprocess.TimeoutExpired:
            print(f"check: the tests ran past {RUN_LIMIT} s; what they reported by then counts", file=sys.stderr)
        finally:
            try:
                os.killpg(tests.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            tests.wait()
        mark = str(uuid.uuid4())
        said = reported.read_text() if reported.exists() else ""
        sys.stdout.write(f"{mark}\n{said}{mark}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
