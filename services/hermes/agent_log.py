"""The agent's own log lines: codes and counts only, never content.

The agent process sends everything printed in it to /dev/null, since Hermes may print a secret (runtime.py). Nocheh's own
lines go to the log the process started with instead (ADR-0463)."""
import contextlib
import json
import os
import sys

# The log the process started with, once quiet() hid it. A process that never did writes to its stderr as it is.
_LOG=None


@contextlib.contextmanager
def quiet():
    """Send everything the process prints to /dev/null, except line(). Process-wide: enter it once, before any thread."""
    global _LOG
    before,_LOG=_LOG,sys.stderr
    try:
        with open(os.devnull,'w') as hidden,contextlib.redirect_stdout(hidden),contextlib.redirect_stderr(hidden):yield hidden
    finally:_LOG=before


def line(event,**fields):
    """Write one line of codes and counts. A log that can't be written never fails the work it is about."""
    with contextlib.suppress(Exception):
        # One write, so lines of threads don't mix.
        log=_LOG or sys.stderr
        log.write(json.dumps({'event':event,**fields})+'\n');log.flush()
