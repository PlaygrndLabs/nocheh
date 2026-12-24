"""Images read by Hermes's own vision tool for Nocheh's preparation step."""
import base64
import errno
import json
import subprocess
import sys
import tempfile
import types
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from services.hermes import image_text, prompts, usage
from tools.operations.provider import usage as provider_usage

ROUTE = {'NOCHEH_IMAGE_ROUTE_URL': 'https://images.example.test/v1', 'NOCHEH_IMAGE_ROUTE_KEY': 'synthetic-image-key',
         'NOCHEH_IMAGE_ROUTE_MODEL': 'vision-model', 'NOCHEH_IMAGE_ROUTE_PROVIDER': 'gateway'}


def hermes(result, spent=None):
    """Stand-ins for Hermes's vision tool and its usage accounting."""
    accounting = types.ModuleType('agent.aux_accounting')
    tools = types.ModuleType('tools.vision_tools')
    holder = {}
    accounting.set_accounting_context = lambda ledger, session: holder.update(ledger=ledger)
    tools.calls = []

    async def analyze(path, prompt):
        tools.calls.append((Path(path).read_bytes(), prompt))
        if spent:
            holder['ledger'].record_auxiliary_usage('nocheh-image', 'vision', model='vision-model', **spent)
        return json.dumps(result)
    tools.vision_analyze_tool = analyze
    return {'agent.aux_accounting': accounting, 'tools.vision_tools': tools}, tools


def made(state='done'):
    """nocheh-reader's answer: the picture made again as a PNG."""
    def read(kind, data, hint):
        return ({'state': state, 'format': 'png'}, b'\x89PNG\r\n\x1a\n' + data) if state == 'done' else ({'state': state}, b'')
    return patch.object(image_text.reader_client, 'read', side_effect=read)


class ImageTextTests(unittest.TestCase):
    def setUp(self):
        reader = made()
        self.reader = reader.start()
        self.addCleanup(reader.stop)
    def read(self, result, spent=None):
        modules, tools = hermes(result, spent)
        with patch.dict(sys.modules, modules):
            return image_text.read(b'synthetic image', {'prompt': 'Read it.'}), tools.calls

    def test_the_text_and_tokens_of_one_reading_come_back(self):
        found, calls = self.read({'success': True, 'analysis': 'GARDEN CLUB\nA made-up sign.'},
                                 {'input_tokens': 1500, 'output_tokens': 40, 'estimated_cost_usd': 0.005})
        self.assertEqual(found, {'state': 'done', 'text': 'GARDEN CLUB\nA made-up sign.',
                                 'usage': {'input_tokens': 1500, 'output_tokens': 40, 'cache_read_tokens': 0,
                                           'cache_write_tokens': 0, 'reasoning_tokens': 0, 'model': 'vision-model', 'cost_usd': 0.005}})
        self.assertEqual(calls, [(b'synthetic image', 'Read it.')])

    def test_failures_say_whether_a_retry_can_help(self):
        busy = self.read({'success': False, 'error': 'Error analyzing image: Error code: 529 - overloaded'}, {'input_tokens': 0})[0]
        self.assertEqual((busy['state'], busy['reason'], busy['cause']), ('failed', 'provider_error', 'overloaded:529'))
        dropped = self.read({'success': False, 'error': 'Error analyzing image: Connection error.'}, {'input_tokens': 0})[0]
        self.assertEqual((dropped['reason'], dropped['cause']), ('provider_error', 'connection'))
        refused = self.read({'success': False, 'error': 'Error analyzing image: content_policy violation'}, {'input_tokens': 10})[0]
        self.assertEqual(refused['reason'], 'refused')
        # An account out of credit is no fault of the picture, whatever status the provider chose for it (ADR-0485).
        for status, words in ((400, 'Your credit balance is too low'), (402, 'refused'), (403, 'Insufficient account balance')):
            unpaid = self.read({'success': False, 'error': f"Error analyzing image: Error code: {status} - {{'error': {{'message': '{words}'}}}}"})[0]
            self.assertEqual((unpaid['state'], unpaid['reason'], unpaid['cause']), ('failed', 'rate_limited', f'billing:{status}'))
        plain = self.read({'success': False, 'error': 'Error analyzing image: Insufficient balance'})[0]
        self.assertEqual((plain['state'], plain['reason'], plain['cause']), ('failed', 'rate_limited', 'billing'), 'an answer that is no JSON has no status')
        for refused in ("{'error': {'message': 'Invalid image data'}}", "{'error': {'message': 'Invalid value', 'param': 'Your credit balance is too low'}}"):
            self.assertEqual(self.read({'success': False, 'error': 'Error analyzing image: Error code: 400 - ' + refused})[0],
                             {'state': 'unreadable'}, 'any other bad request is about the picture')
        self.assertEqual(self.read({'success': False, 'error': 'Error analyzing image: cannot identify image file'})[0], {'state': 'unreadable'})

    def test_without_a_provider_images_are_kept_only(self):
        with patch.dict('os.environ', {**ROUTE, 'NOCHEH_IMAGE_ROUTE_KEY': ''}), patch.object(image_text.subprocess, 'run') as run:
            self.assertEqual(image_text.read_image({'bytes_base64': ''}), {'state': 'not_configured'})
            run.assert_not_called()

    def test_a_child_with_its_own_hermes_home_and_only_the_image_key_reads_the_owner_instruction(self):
        body = {'bytes_base64': base64.b64encode(b'synthetic').decode(), 'prompts': {'images.read': 'Only the text, please.'}}
        seen = {}

        def run(command, **options):
            seen.update(env=options['env'], config=json.loads(Path(options['env']['HERMES_HOME'], 'config.yaml').read_text()),
                        hint=json.loads(command[-1]))
            return subprocess.CompletedProcess(command, 0, json.dumps({'state': 'done', 'text': 'Synthetic',
                                                                       'usage': {'input_tokens': 1200, 'output_tokens': 30}}).encode(), b'')
        with tempfile.TemporaryDirectory() as state, patch.dict('os.environ', {**ROUTE, 'AGENT_KEY': 'synthetic-agent-key-0123456789abcdef', 'NOCHEH_HERMES_SESSION_TOKEN': 'synthetic-session-token-0123456789ab'}), \
                patch.object(image_text.subprocess, 'run', side_effect=run), patch.object(usage, 'price', return_value=[0.004]):
            target = Path(state) / 'hermes/usage/usage.sqlite'
            target.parent.mkdir(parents=True)
            with patch.object(usage, 'DATABASE', target):
                self.assertEqual(image_text.read_image(body), {'state': 'done', 'text': 'Synthetic'})
                rows = usage.rows('2000-01-01', target)
        for name in ('SERVICE_TOKEN', 'AGENT_KEY', 'NOCHEH_HERMES_SESSION_TOKEN'): self.assertNotIn(name, seen['env'])
        self.assertEqual(seen['env'][image_text.KEY], 'synthetic-image-key')
        self.assertEqual(seen['config']['auxiliary']['vision'], {'provider': 'custom', 'model': 'vision-model',
                         'base_url': 'https://images.example.test/v1', 'api_key': '${env:' + image_text.KEY + '}',
                         'api_mode': 'chat_completions'})
        self.assertEqual(seen['hint'], {'prompt': 'Only the text, please.'})
        self.assertEqual([(row['part'], row['provider'], row['input_tokens'], row['cost_usd'], row['priced_runs']) for row in rows],
                         [('image', 'gateway', 1200, 0.004, 1)], 'a cost Hermes did not report is priced from its table')
        with patch.dict('os.environ', ROUTE), patch.object(image_text.subprocess, 'run', side_effect=run):
            image_text.read_image({'bytes_base64': body['bytes_base64']})
        self.assertEqual(seen['hint'], {'prompt': prompts.DEFAULTS['images.read']})

    def test_the_app_is_told_when_the_account_is_out_of_credit(self):
        for cause, code in (('billing:400', {'error_code': 'provider_out_of_credit'}), ('rate_limit:429', {})):
            failed = subprocess.CompletedProcess([], 0, json.dumps({'state': 'failed', 'reason': 'rate_limited', 'cause': cause}).encode(), b'')
            with patch.dict('os.environ', ROUTE), patch.object(image_text.subprocess, 'run', return_value=failed), patch.object(usage, 'record'):
                self.assertEqual(image_text.read_image({'bytes_base64': ''}), {'state': 'failed', 'reason': 'rate_limited', **code})

    def test_a_write_that_found_no_room_is_counted_for_the_notice_never_as_a_model_call(self):
        full = OSError(errno.ENOSPC, 'No space left on device')
        modules, _ = hermes({'success': True, 'analysis': 'x'})
        with patch.dict(sys.modules, modules), patch.object(image_text.Path, 'write_bytes', side_effect=full):
            self.assertEqual(image_text.answer(b'x', {'prompt': 'Read it.'}), {'state': 'unreadable', 'write_failure': 'temp_full'})
        body = {'bytes_base64': base64.b64encode(b'synthetic').decode()}
        child = lambda answer: subprocess.CompletedProcess([], 0, json.dumps(answer).encode(), b'')
        seen = {}

        def run(command, **options):
            seen.update(options['env'])
            return child({'state': 'unreadable', 'write_failure': 'temp_full'})
        with tempfile.TemporaryDirectory() as state, patch.dict('os.environ', ROUTE):
            target = Path(state) / 'hermes/usage/usage.sqlite'
            target.parent.mkdir(parents=True)
            with patch.object(usage, 'DATABASE', target):
                with patch.object(image_text.subprocess, 'run', side_effect=run):
                    self.assertEqual(image_text.read_image(body), {'state': 'unreadable'}, 'the image gets today’s status')
                with patch.object(image_text.tempfile, 'TemporaryDirectory', side_effect=full), \
                        patch.object(image_text.subprocess, 'run') as never:
                    self.assertEqual(image_text.read_image(body), {'state': 'unreadable'})
                    never.assert_not_called()
                # A provider's failure stays one, to be tried again, even while /tmp is short of room.
                with patch.object(image_text.subprocess, 'run', return_value=child({'state': 'failed', 'reason': 'provider_error'})), \
                        patch.object(usage, 'temp_full', return_value=True):
                    self.assertEqual(image_text.read_image(body), {'state': 'failed', 'reason': 'provider_error'})
                calls = usage.rows('2000-01-01', target)
            day = datetime.now(timezone.utc).strftime('%Y-%m-%d')
            readers = provider_usage.reader_rows(state, day)
        self.assertEqual(readers, [{'day': day, 'reader': 'image', 'done': 0, 'temp_full': 2, 'read_only': 0}])
        self.assertEqual([(row['part'], row['runs'], row['failed']) for row in calls], [('image', 1, 1)],
                         'only the provider’s failure is a model call')

    def test_a_hung_child_is_a_failure_to_retry(self):
        body = {'bytes_base64': base64.b64encode(b'synthetic').decode()}
        with patch.dict('os.environ', ROUTE), patch.object(image_text.subprocess, 'run', side_effect=subprocess.TimeoutExpired('image', 1)):
            self.assertEqual(image_text.read_image(body), {'state': 'failed', 'reason': 'timed_out'})

    def test_only_the_png_the_reader_made_reaches_the_model(self):
        body = {'bytes_base64': base64.b64encode(b'synthetic').decode(), 'name': 'a.heic', 'mime_type': 'image/heic'}
        seen = []

        def run(command, **options):
            seen.append(options['input'])
            return subprocess.CompletedProcess(command, 0, b'{"state": "done", "text": "Synthetic"}', b'')
        with patch.dict('os.environ', ROUTE), patch.object(image_text.subprocess, 'run', side_effect=run), \
                patch.object(image_text.usage, 'record'), patch.object(image_text.usage, 'reader_done'):
            self.assertEqual(image_text.read_image(body), {'state': 'done', 'text': 'Synthetic'})
        self.reader.assert_called_once_with('image', b'synthetic', {'name': 'a.heic', 'mime_type': 'image/heic'})
        self.assertEqual(seen, [b'\x89PNG\r\n\x1a\nsynthetic'])
        for answer, state in (({'state': 'too_large'}, 'too_large'), ({'state': 'unreadable'}, 'unreadable'),
                              ({'state': 'failed', 'reason': 'timed_out'}, 'unreadable')):
            self.reader.side_effect = None
            self.reader.return_value = (answer, b'')
            with patch.dict('os.environ', ROUTE), patch.object(image_text.subprocess, 'run') as run:
                self.assertEqual(image_text.read_image(body), {'state': state}, answer)
                run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
