"""Restart one development process when mounted Python or generated code changes."""

import argparse
import os
import signal
import subprocess
import time
from pathlib import Path

SUFFIXES = {'.py', '.js', '.mjs', '.json', '.css', '.html'}
# Generated folders, and the tester's tools: no running service loads tools/acceptance.
SKIPPED = {'node_modules', 'dist', '__pycache__', 'acceptance'}


def watched(path, root):
    """Whether a change to `path`, inside the watched folder `root`, restarts the process. Tests (test_*) and the
    tester's tools are left out, so a pull that changes only them restarts nothing: a restart drops the turns the agent
    is running. Folders are judged below `root` only, so a root that is itself under dist/ is watched."""
    return (path.suffix in SUFFIXES and not path.name.startswith('test_')
            and not SKIPPED & set(path.relative_to(root).parts))


def snapshot(paths):
    """Watched files by size and time. A file named as a root is always watched, whatever its suffix (a build's
    ready marker)."""
    result = []
    for root in paths:
        for path in root.rglob('*') if root.is_dir() else (root,):
            if path != root and not watched(path, root):
                continue
            try:
                if path.is_file():
                    info = path.stat()
                    result.append((str(path), info.st_size, info.st_mtime_ns))
            except OSError:
                continue  # An editor may replace a file while scanning.
    return tuple(sorted(result))


def stop(child):
    if child.poll() is not None:
        return
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        child.wait(timeout=15)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait()


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--watch', action='append', required=True, type=Path)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        parser.error('a child command is required')
    stopping = False

    def terminate(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGINT, terminate)
    previous = snapshot(args.watch)
    child = subprocess.Popen(command, start_new_session=True)
    try:
        while not stopping:
            time.sleep(.75)
            current = snapshot(args.watch)
            exited = child.poll()
            if current != previous or exited is not None:
                # Say which one it was: a source change, or the child exiting on its own (with its exit code).
                print('Development source changed; restarting process' if current != previous else
                      f'Development process exited with code {exited}; restarting process', flush=True)
                previous = current
                stop(child)
                if not stopping:
                    child = subprocess.Popen(command, start_new_session=True)
    finally:
        stop(child)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
