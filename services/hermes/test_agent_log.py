"""Nocheh's own log lines leave the agent process; nothing else printed in it does (ADR-0463)."""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from . import agent_log

# The agent's real entry point, with its server, stores and schedules replaced. While it serves, something prints a
# secret and a notes review ends without finishing, in a thread as in production.
SERVE="""
import sys,threading
from unittest.mock import MagicMock,patch
from services.hermes import runtime
from services.hermes.review_worker import unfinished
def serve():
    def work():
        print('kite-99');print('kite-99',file=sys.stderr)
        unfinished('failed','input_limit',None,{'calls':5,'input_tokens':50000},{'note_calls':5,'refused':5})
    thread=threading.Thread(target=work);thread.start();thread.join()
server=MagicMock();server.serve_forever.side_effect=serve
replaced=['services.hermes.runtime.configure','services.hermes.request_boundary.install','services.hermes.compatibility_patch.install',
          'services.hermes.journal_retention.prune','services.hermes.journal_retention.start','services.hermes.agent_turns.AgentTurns',
          'services.hermes.native_admin.Administration','services.hermes.scheduler.Scheduler','services.hermes.managed_async.ManagedAsync',
          'subprocess.Popen']
for name in replaced:patch(name).start()
patch.object(runtime,'ThreadingHTTPServer',return_value=server).start()
runtime.main()
"""


class AgentLogTests(unittest.TestCase):
    def test_a_review_line_leaves_the_running_agent_and_printed_text_does_not(self):
        with tempfile.TemporaryDirectory() as folder:
            done=subprocess.run([sys.executable,'-c',SERVE],cwd=Path(__file__).resolve().parents[2],capture_output=True,text=True,timeout=60,
                                env={**os.environ,'HERMES_HOME':folder,'NOCHEH_SPOOL_DIR':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef',
                                     'NOCHEH_HERMES_SESSION_TOKEN':'synthetic-session-token-0123456789abcdef'})
        self.assertEqual(done.returncode,0,done.stderr[-2000:])
        self.assertNotIn('kite-99',done.stdout+done.stderr)
        self.assertEqual([json.loads(line) for line in done.stdout.splitlines()],[{'event':'ready','service':'hermes'}])
        self.assertEqual([json.loads(line) for line in done.stderr.splitlines()],
                         [{'event':'memory_review_unfinished','state':'failed','reason':'input_limit','cause':None,
                           'calls':5,'prompt_tokens':50000,'note_calls':5,'refused':5}])

    def test_a_process_that_hides_nothing_writes_to_its_own_stderr(self):
        # A turn's own process, a command line and a test keep the stream they have now.
        lines=io.StringIO()
        with contextlib.redirect_stderr(lines):agent_log.line('synthetic',count=1)
        self.assertEqual(lines.getvalue(),'{"event": "synthetic", "count": 1}\n')

    def test_a_log_that_cannot_be_written_never_fails_the_work(self):
        closed=io.StringIO();closed.close()
        with patch('sys.stderr',closed):agent_log.line('synthetic')


if __name__=='__main__':unittest.main()
