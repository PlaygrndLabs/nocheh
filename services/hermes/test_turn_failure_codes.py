import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from . import mcp_fixture, native_store
from .profile_config import PREFERENCES


def sse(event, data):
    return f'event: {event}\ndata: {json.dumps(data)}\n\n'.encode()


START = [
    sse('message_start', {'type': 'message_start', 'message': {
        'id': 'msg_1', 'type': 'message', 'role': 'assistant', 'model': 'synthetic', 'content': [],
        'stop_reason': None, 'stop_sequence': None, 'usage': {'input_tokens': 10, 'output_tokens': 1}}}),
    sse('content_block_start', {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'text', 'text': ''}}),
    sse('content_block_delta', {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': 'The weather'}}),
]


def said(text):
    return sse('content_block_delta', {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': text}})


def end(reason='end_turn', index=0):
    return [
        sse('content_block_stop', {'type': 'content_block_stop', 'index': index}),
        sse('message_delta', {'type': 'message_delta', 'delta': {'stop_reason': reason, 'stop_sequence': None}, 'usage': {'output_tokens': 5}}),
        sse('message_stop', {'type': 'message_stop'}),
    ]


def parts(action, number):
    """The model's answer to its call of this number, as broker() scripts it; each look-up asks for another query."""
    if action[0] == 'drop':
        return START
    if action[0] == 'empty':
        return [START[0], *end()[1:]]
    if action[0] != 'look_up':
        text = said(action[1]) if action[1:] else START[2]
        return [*START[:2], text, *end(*action[2:])]
    before = [START[1], said(action[1]), sse('content_block_stop', {'type': 'content_block_stop', 'index': 0})] if action[1:] else []
    index = 1 if before else 0
    return [START[0], *before,
            sse('content_block_start', {'type': 'content_block_start', 'index': index, 'content_block': {
                'type': 'tool_use', 'id': 'toolu_%d' % number, 'name': 'session_search', 'input': {}}}),
            sse('content_block_delta', {'type': 'content_block_delta', 'index': index, 'delta': {
                'type': 'input_json_delta', 'partial_json': json.dumps({'query': 'forecast %d' % number})}}),
            *end('tool_use', index)]


def broker(script, guard):
    """A stand-in for Nocheh's security broker on the Anthropic Messages route and for its secret check.
    Model calls are answered as scripted: 'drop' streams the start of an answer and then cuts the connection, as the
    broker does when the safety epoch moves on mid-answer; 'ok' streams a whole answer, the text after it if there is one,
    and ends for the reason after that;
    'look_up' asks for a tool, after the text beside it if there is one, 'empty' ends without a word, 'refused' is the provider's own refusal and 'unpaid' the broker's
    answer when the provider account is out of credit. Secret checks are answered as scripted too: 'pass' returns the payload guarded; ('json', status, body) is the secret check's refusal."""
    calls = []
    checks = []

    class Broker(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, *args):
            pass

        def do_GET(self):
            body = json.dumps({'data': [{'id': 'synthetic', 'type': 'model', 'max_input_tokens': 200000}], 'has_more': False}).encode()
            self.send_response(200)
            self.send_header('content-type', 'application/json')
            self.send_header('content-length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            raw = self.rfile.read(int(self.headers.get('content-length', 0)))
            if self.path == '/v1/guard':
                action = guard[min(len(checks), len(guard) - 1)]
                checks.append(action)
                status, body = (200, {'guarded': True, 'payload': json.loads(raw)['payload']}) if action[0] == 'pass' else (action[1], action[2])
                body = json.dumps(body).encode()
                self.send_response(status)
                self.send_header('content-type', 'application/json')
                self.send_header('content-length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            action = script[min(len(calls), len(script) - 1)]
            calls.append(action)
            if action[0] in ('refused', 'unpaid'):
                body = json.dumps({'type': 'error', 'error': {'type': 'invalid_request_error', 'message': 'synthetic'}}
                                  if action[0] == 'refused' else {'error': 'provider_out_of_credit', 'provider_status': 400},
                                  separators=(',', ':')).encode()
                self.send_response(400 if action[0] == 'refused' else 402)
                self.send_header('content-type', 'application/json')
                self.send_header('content-length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(200)
            self.send_header('content-type', 'text/event-stream')
            self.send_header('transfer-encoding', 'chunked')
            self.end_headers()
            for part in parts(action, len(calls)):
                self.wfile.write(b'%x\r\n' % len(part) + part + b'\r\n')
                self.wfile.flush()
            if action[0] == 'drop':
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()

    server = ThreadingHTTPServer(('127.0.0.1', 0), Broker)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, calls, checks


# One reply turn in its own process, as in production: the real secret check call, against the stand-in's
# /v1/guard, and Nocheh's usage codes as the turn reports them.
CHILD = ("import sys\nfrom unittest.mock import patch\n"
         "from services.hermes import archive_tools,assistant_turn,subscription\n"
         "with patch.object(subscription,'BROKER_ANTHROPIC_URL',sys.argv[1]),"
         "patch.object(archive_tools,'request',lambda path,value:value if path=='/v1/context/prepare' else {'hits':[]}):\n"
         "    assistant_turn.main()\n")


class TurnFailureCodeTests(unittest.TestCase):
    def turn(self, script, guard, tools=mcp_fixture.TOOLS, down=False, before=None, after=None):
        server, calls, checks = broker(script, guard)
        root = Path(__file__).resolve().parents[2]
        url = 'http://127.0.0.1:%d' % server.server_address[1]
        try:
            with tempfile.TemporaryDirectory() as folder, mcp_fixture.Endpoint(tools=tools) as endpoint:
                profile = Path(folder) / 'profile'
                (profile / 'native-state').mkdir(parents=True)
                (profile / 'memories').mkdir()
                if before:before(profile)
                if down:
                    endpoint.server.shutdown()
                    endpoint.server.server_close()
                body = {'session_id': 's', 'chat_id': '-20', 'user_id': '5', 'owner': True, 'text': 'weather?', 'channel': 'telegram',
                        'memory_context': 'evidence', 'model': 'synthetic', 'api_key': 'synthetic', 'stream': True,
                        'base_url': url + '/anthropic', 'provider': 'anthropic', 'api_mode': 'anthropic_messages',
                        'archive_credential': 'turn.synthetic', 'turn_deadline_epoch': time.time() + 120}
                process = subprocess.run([sys.executable, '-c', CHILD, url + '/anthropic'], input=json.dumps(body), cwd=root,
                                         env={**os.environ, 'HERMES_HOME': str(profile), 'GUARD_URL': url, 'ARCHIVE_URL': endpoint.url},
                                         capture_output=True, text=True, timeout=240)
                self.assertEqual(process.returncode, 0, process.stderr[-3000:])
                # Hermes writes some notices to the terminal itself; the turn's own lines are JSON.
                lines = [json.loads(line) for line in process.stdout.splitlines() if line.startswith('{')]
                if after:after(profile)
                return lines[-1], calls, checks
        finally:
            server.shutdown()
            server.server_close()

    def at_the_limit(self, last, **options):
        """A reply that asks for a tool at every step (8 for a reply), and then what the model answers to Hermes's
        request for a closing answer (ADR-0481)."""
        steps = PREFERENCES['agent.max_iterations']['default']
        result, calls, _ = self.turn([('look_up',)] * steps + [last], [('pass',)], **options)
        self.assertGreater(len(calls), steps)
        return result

    def test_a_reply_that_used_up_its_steps_sends_the_closing_answer_the_agent_wrote(self):
        saved = {}

        def read(profile):
            with native_store.reader(profile) as db:
                saved.update(rows=native_store.messages(db, 's'), next_turn=native_store.conversation(db, 's'))
        answer = 'Rain on Friday. I did not get to Saturday.'
        result = self.at_the_limit(('ok', answer), after=read)
        self.assertEqual((result['state'], result['text'], result.get('failure_reason')), ('done', answer, None))
        # Hermes saves its request as a user message; the chat's next turn does not read it as something said to it.
        asked = [row['content'] for row in saved['rows'] if row['role'] == 'user']
        self.assertEqual(len(asked), 2)
        self.assertEqual([row['content'] for row in saved['next_turn'] if row['role'] == 'user'], asked[:1])
        self.assertEqual(saved['next_turn'][-1]['content'], answer)

    def test_hermess_own_words_at_the_step_limit_are_never_sent(self):
        # Hermes adds a notice about its settings to a short closing answer, the silence marker included.
        for last, text in (('Rain on Friday', 'Rain on Friday'), ('[NO_REPLY]', '')):
            with self.subTest(last=last):
                result = self.at_the_limit(('ok', last))
                self.assertEqual((result['state'], result['text']), ('done', text))
        # It writes a line of its own where the closing answer failed or came back empty. One that the provider refused
        # part-way is no answer either, nor are the words beside one more tool call, which nobody runs: the reply runs
        # again, as before, and the chat's next turn does not read that line.
        saved = {}

        def read(profile):
            with native_store.reader(profile) as db:
                saved['next_turn'] = native_store.conversation(db, 's')
        for last in (('empty',), ('refused',), ('ok', 'Here is how you would start with the', 'refusal'),
                     ('look_up', 'Let me check one more thing.')):
            with self.subTest(last=last):
                result = self.at_the_limit(last, after=read)
                self.assertEqual((result['state'], result['error_code'], result['failure_reason']), ('failed', 'model_unavailable', 'too_long'))
                self.assertEqual(saved['next_turn'][-1]['role'], 'tool')

    def test_a_model_that_writes_nothing_leaves_no_notice_of_hermes_as_the_reply(self):
        result, calls, _ = self.turn([('empty',)], [('pass',)])
        self.assertGreater(len(calls), 1, 'Hermes asks again first')
        self.assertEqual((result['state'], result['error_code'], result['failure_reason']), ('failed', 'model_unavailable', 'empty_answer'))

    def test_a_reply_cut_off_by_a_new_safety_epoch_is_a_stop_not_a_provider_error(self):
        # The owner saves a memory while a reply streams: the safety epoch moves on, the broker cuts the old epoch's
        # answer, and the secret check refuses the turn's next call. The provider client reports that refusal as a lost
        # connection, and Hermes names it by the secret check's 409 as a malformed request. It is no provider error:
        # Nocheh runs the reply again in the new epoch.
        # The broker answers guard_transition_pending while the new epoch is being published, audience_context_changed for a
        # turn of the old epoch once it is, and guard_context_changed when it is published during the check itself.
        for code in ('audience_context_changed', 'guard_transition_pending', 'guard_context_changed'):
            with self.subTest(code=code):
                changed = ('json', 409, {'error': code})
                result, calls, checks = self.turn([('drop',)], [('pass',), changed])
                self.assertEqual(result['state'], 'failed')
                self.assertEqual((calls, checks[:2]), ([('drop',)], [('pass',), changed]), 'nothing of the old epoch reached the provider again')
                self.assertEqual((result['failure_reason'], result.get('failure_cause')), ('context_changed', code), 'which change it was is kept')

    def test_a_refused_secret_check_names_nochehs_own_error(self):
        result, calls, checks = self.turn([('ok',)], [('json', 409, {'error': 'detector_contract_rejected'})])
        self.assertEqual((result['state'], calls), ('failed', []))
        self.assertEqual((result['failure_reason'], result.get('failure_cause')), ('nocheh_error', 'detector_contract_rejected'))

    def test_an_account_out_of_credit_ends_the_turn_at_once_and_says_so(self):
        # The model call or the secret check before it meets the empty account (ADR-0485). Asking again for minutes, as
        # Hermes does after a 503, would outlast a notes review.
        unpaid = ('json', 402, {'error': 'provider_out_of_credit', 'provider_status': 400})
        for script, guard, cause, model_calls in (([('unpaid',)], [('pass',)], 'billing:400', 1), ([('ok',)], [unpaid], 'billing', 0)):
            with self.subTest(cause=cause):
                started = time.monotonic()
                result, calls, checks = self.turn(script, guard)
                self.assertEqual((result['state'], result['failure_reason'], result.get('failure_cause')), ('failed', 'rate_limited', cause))
                self.assertEqual(len(calls), model_calls)
                self.assertLess(time.monotonic() - started, 60)

    def test_a_turn_without_nochehs_data_tools_stops_before_the_model(self):
        # Nocheh's endpoint is down, or it lists fewer tools than the turn expects: the turn names the cause and no model call runs.
        for case in ({'down': True}, {'tools': mcp_fixture.TOOLS[:-1]}):
            with self.subTest(**case):
                started = time.monotonic()
                result, calls, checks = self.turn([('ok',)], [('pass',)], **case)
                self.assertEqual((result['state'], result['error_code'], calls, checks), ('failed', 'data_tools_unavailable', [], []))
                self.assertEqual((result['failure_reason'], result.get('failure_cause')), ('nocheh_error', 'data_tools_unavailable'))
                self.assertLess(time.monotonic() - started, 60)

    def test_a_turn_that_answered_keeps_no_failure(self):
        result, calls, checks = self.turn([('ok',)], [('pass',)])
        self.assertEqual((result['state'], calls), ('done', [('ok',)]))
        self.assertNotIn('failure_reason', result)

    def test_a_new_days_session_runs_on_from_the_messages_it_started_with(self):
        from . import daily_session, native_store
        from .store_fixture import add_message, add_session
        def before(profile):
            with native_store.writer(profile) as db:
                add_session(db, 'old')
                for number in (1, 2, 3):
                    add_message(db, 'old', role='user', content='question ' + str(number))
                    add_message(db, 'old', role='assistant', content='answer ' + str(number))
                daily_session.start(db, 's', 'old', 2)
        seen = {}
        def after(profile):
            with native_store.reader(profile) as db:
                seen['new'] = [(m['role'], m['content'].split('\n')[0]) for m in native_store.conversation(db, 's')]
                seen['old'] = native_store.session_row(db, 'old')['end_reason']
        result, calls, checks = self.turn([('ok',)], [('pass',)], before=before, after=after)
        self.assertEqual((result['state'], result['session_id']), ('done', 's'))
        self.assertEqual(seen['new'][:3], [('user', 'question 3'), ('assistant', 'answer 3'), ('user', 'weather?')])
        self.assertEqual(seen['old'], 'daily', 'the day before stays closed, so session search still reads it')


if __name__ == '__main__':
    unittest.main()
