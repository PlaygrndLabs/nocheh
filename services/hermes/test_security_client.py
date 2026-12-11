import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from . import security_client


def refusal(status,raw):return HTTPError('http://launcher/v1/turn',status,'refused',{},io.BytesIO(raw))


class BridgeCauseTests(unittest.TestCase):
    """A failed bridge names why the launcher refused its turn, by code alone, for its parent to record."""

    def test_the_launcher_cause_or_its_status_is_reported(self):
        self.assertEqual(security_client.refused(refusal(503,b'{"error":"isolated_turn_unavailable","cause":"one_time_key_kind_mismatch:409"}')),
                         'one_time_key_kind_mismatch:409')
        # No cause, or one that is not a code: only the status is said.
        for raw in (b'',b'<html>busy</html>',b'{"cause":"Traceback: secret text"}',b'{"cause":7}'):
            self.assertEqual(security_client.refused(refusal(503,raw)),'launcher_refused:503',raw)
        self.assertEqual(security_client.refused(refusal(403,b'')),'launcher_refused:403')

    def test_the_parent_reads_only_a_code_from_the_last_stderr_line(self):
        with patch('sys.stderr',new_callable=io.StringIO) as err:security_client.report('profile_busy')
        self.assertEqual(json.loads(err.getvalue()),{'cause':'profile_busy'})
        self.assertEqual(security_client.child_cause(b'Traceback (most recent call last):\n  x\n'+err.getvalue().encode()),'profile_busy')
        for stderr in (None,b'',b'Traceback: private words\n',b'{"cause":"Private Words"}\n',b'{"cause":"ok"}\nValueError: later\n'):
            self.assertIsNone(security_client.child_cause(stderr),stderr)

    def test_a_refused_or_unreachable_launcher_exits_with_its_cause(self):
        from urllib.error import URLError
        class Opener:
            def __init__(self,error):self.error=error
            def open(self,*args,**kwargs):raise self.error
        for error,cause in ((refusal(503,b'{"cause":"profile_busy"}'),'profile_busy'),(URLError('refused'),'launcher_unreachable')):
            with self.subTest(cause=cause),patch.object(security_client,'build_opener',return_value=Opener(error)), \
                    patch.dict('os.environ',{'AGENT_KEY':'k'*32}),patch('sys.stdin',io.TextIOWrapper(io.BytesIO(b'{}'))), \
                    patch('sys.stderr',new_callable=io.StringIO) as err:
                with self.assertRaises(SystemExit) as stop:security_client.main()
                self.assertEqual(stop.exception.code,1)
                self.assertEqual(security_client.child_cause(err.getvalue().encode()),cause)


if __name__=='__main__':unittest.main()
