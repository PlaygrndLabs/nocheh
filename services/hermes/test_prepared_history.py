import threading
import unittest
from unittest.mock import patch

from . import assistant_turn


class PreparedHistoryTests(unittest.TestCase):
    def test_the_history_and_the_new_message_go_through_one_check_and_only_the_history_comes_back(self):
        calls=[];started=threading.Event();release=threading.Event()
        def prepare(value):
            calls.append(value);started.set();release.wait(5)
            return [dict(item,content='checked '+item['content']) for item in value]
        history=[{'role':'user','content':'earlier'},{'role':'assistant','content':'answer'}]
        with patch('services.hermes.prepared_context.prepare',prepare):
            result=assistant_turn.prepared_history(history,'new question')
            # The check runs while the caller goes on.
            self.assertTrue(started.wait(5))
            release.set()
            self.assertEqual(result(),[{'role':'user','content':'checked earlier'},{'role':'assistant','content':'checked answer'}])
        self.assertEqual(calls,[history+[{'role':'user','content':'new question'}]])

    def test_a_turn_without_history_still_checks_its_message_and_gets_no_history(self):
        calls=[]
        with patch('services.hermes.prepared_context.prepare',lambda value:calls.append(value) or value):
            self.assertEqual(assistant_turn.prepared_history(None,'hello')(),[])
            self.assertEqual(assistant_turn.prepared_history(None,None)(),[])
            self.assertEqual(assistant_turn.prepared_history([],[{'type':'text'}])(),[])
        self.assertEqual(calls,[[{'role':'user','content':'hello'}],[]])

    def test_a_failed_or_misshapen_check_fails_the_turn_where_the_history_is_used(self):
        def refuse(value):raise RuntimeError('guard_context_changed')
        with patch('services.hermes.prepared_context.prepare',refuse):
            result=assistant_turn.prepared_history([{'role':'user','content':'earlier'}],'new')
            with self.assertRaisesRegex(RuntimeError,'guard_context_changed'):result()
        with patch('services.hermes.prepared_context.prepare',lambda value:value[:1]):
            with self.assertRaisesRegex(ValueError,'invalid_prepared_history'):
                assistant_turn.prepared_history([{'role':'user','content':'earlier'}],'new')()


if __name__=='__main__':
    unittest.main()
