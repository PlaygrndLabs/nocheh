import contextlib
import io
import re
import unittest

from tools.cli.main import LONG_TERM_MEMORY
from tools.operations.memory.memory import main, start_over


class FakeAPI:
    def __init__(self):
        self.calls = []

    def call(self, path, body=None):
        self.calls.append((path, body))
        if path == '/v1/memory/longterm/start-over':
            return {'facts': 3, 'claims': 2, 'saved_messages': 40} if body is None else {'facts': 3, 'claims': 2, 'status': {}}
        if path == '/v1/memory/longterm':
            return {'connection': {'revision': 7}}
        return {}


class StartOverTest(unittest.TestCase):
    def test_without_commit_it_only_says_what_it_would_do(self):
        api = FakeAPI()
        self.assertEqual(start_over(api, '/v1/memory/', False, False),
                         {'facts': 3, 'claims': 2, 'saved_messages': 40, 'notes': 'kept', 'committed': False})
        self.assertEqual(api.calls, [('/v1/memory/longterm/start-over', None)])

    def test_commit_takes_back_and_starts_over_in_one_owner_step(self):
        api = FakeAPI()
        result = start_over(api, '/v1/memory/', True, True)
        self.assertEqual(result, {'facts': 3, 'claims': 2, 'saved_messages': 40, 'notes': 'empty', 'committed': True})
        self.assertEqual([path for path, _ in api.calls],
                         ['/v1/memory/longterm/start-over', '/v1/memory/longterm', '/v1/memory/longterm/start-over'])
        body = api.calls[2][1]
        self.assertEqual({k: body[k] for k in ('expected_revision', 'keep_notes')}, {'expected_revision': 7, 'keep_notes': False})
        self.assertTrue(body['operation_id'])

    def test_nocheh_memory_sends_every_long_term_action_here(self):
        with contextlib.redirect_stdout(io.StringIO()) as output, self.assertRaises(SystemExit):
            main(['--help'])
        self.assertEqual({*re.search(r'\{([a-z,-]+)\}', output.getvalue())[1].split(',')}, {*LONG_TERM_MEMORY})


if __name__ == '__main__':
    unittest.main()
