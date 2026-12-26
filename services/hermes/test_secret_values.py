"""Saved secrets in an approved action (ADR-0519): the executor puts each value in as it runs and takes it out of what
the action gives back, in each common spelling, before the result is kept."""
import base64
import json
import tempfile
import unittest
import urllib.parse
from pathlib import Path

from tools.operations.security.secret_values import ENCODED_MIN, hide, put_in, spellings
from tools.operations.security.tool_receipts import tick

NAME, VALUE = '<pass_k3f9qa>', 'Tulip-Harbor-58'


class SecretValueTests(unittest.TestCase):
    def test_values_go_in_everywhere_in_the_input(self):
        action = {'kind': 'shell', 'arguments': {'command': f'login --password {NAME}', 'env': {NAME: [NAME, 3]}}}
        self.assertEqual(put_in(action, {NAME: VALUE}),
                         {'kind': 'shell', 'arguments': {'command': f'login --password {VALUE}', 'env': {VALUE: [VALUE, 3]}}})
        self.assertIs(put_in(action, {}), action)

    def test_every_spelling_comes_out_of_the_result(self):
        written = [VALUE, base64.b64encode(VALUE.encode()).decode(), urllib.parse.quote(VALUE + '/x', safe=''), VALUE.encode().hex()]
        result = hide({'output': ' | '.join(written), 'lines': [f'token={VALUE}']}, {NAME: VALUE})
        self.assertNotIn(VALUE, json.dumps(result))
        self.assertNotIn(written[1], json.dumps(result))
        self.assertNotIn(written[3], json.dumps(result))
        self.assertEqual(result['lines'], [f'token={NAME}'])
        # A short code is hidden only as written: its encodings would match ordinary text.
        self.assertEqual(spellings('4821'), ['4821'])
        self.assertGreater(len(spellings('x' * ENCODED_MIN)), 1)

    def test_the_executor_runs_with_the_value_and_keeps_only_the_placeholder(self):
        seen = {}

        class API:
            finished = None

            def call(self, path, body):
                if path.endswith('/claim'):
                    return {'claimed': True, 'id': 'a' * 64, 'kind': 'shell', 'arguments': {'command': f'echo {NAME}'}}
                if path.endswith('/start'):
                    return {'started': True, 'secrets': {NAME: VALUE}}
                self.finished = body
                return {'state': body['state']}

        def run(state, action):
            seen.update(action)
            return {'exit_code': 0, 'output': action['arguments']['command'][5:] + '\n'}
        with tempfile.TemporaryDirectory() as folder:
            api = API()
            tick(folder, api, 'actor', run, action_id='action', workflow={'workflow_id': 'workflow', 'workflow_token': 'token'})
            self.assertEqual(list(Path(folder, 'admin/tools/receipts').glob('*.json')), [])
        self.assertEqual(seen['arguments']['command'], f'echo {VALUE}')
        self.assertEqual(api.finished['result'], {'exit_code': 0, 'output': NAME + '\n'})


if __name__ == '__main__':
    unittest.main()
