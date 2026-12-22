"""Polling health and its error ladder: what restarts the service, what stops it, and what health shows meanwhile."""
import asyncio
import io
import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from telegram.error import Conflict, InvalidToken, NetworkError

from .gateway import TelegramService
from .poller import ABILITIES, ABILITY_CHECK, CONFLICT_RETRIES, NETWORK_FAILURES, Poller
from .settings import Policy


class Bot:
    def __init__(self, error):
        self.error, self.polls = error, 0
    async def initialize(self): pass
    async def get_me(self): return SimpleNamespace(id=123456, username='synthetic_fixture_bot', first_name='Synthetic')
    async def delete_webhook(self, drop_pending_updates): assert drop_pending_updates is False
    async def get_my_commands(self, scope): return []
    async def set_my_commands(self, commands, scope): pass
    async def get_updates(self, **options):
        self.polls += 1
        raise self.error


class HealthTests(unittest.IsolatedAsyncioTestCase):
    def service(self, folder, restarts):
        service = TelegramService(Policy.of(True, '123', []), '123456:secret-token', Path(folder) / 'spool', Path(folder) / 'state',
                                  lambda: restarts.append(True))
        service.capture = SimpleNamespace(polling={'last_poll_at': None, 'error_code': None})
        return service

    async def ladder(self, error):
        with tempfile.TemporaryDirectory() as folder:
            restarts, waits = [], []
            service = self.service(folder, restarts)
            service.bot = Bot(error)
            async def sleep(seconds): waits.append(seconds)
            with patch('sys.__stdout__', io.StringIO()) as output:
                await asyncio.wait_for(Poller(service, sleep).run(), 5)
            self.lines = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertNotIn('secret-token', output.getvalue())
            incident = (Path(folder) / 'state/telegram-incident.json').read_text()
            return service, restarts, waits, incident

    async def test_network_failures_back_off_then_hand_over_to_one_restart_with_a_safe_incident(self):
        service, restarts, waits, incident = await self.ladder(NetworkError('connection refused for 123456:secret-token'))
        self.assertEqual(service.bot.polls, NETWORK_FAILURES)
        self.assertEqual(waits, [5, 10, 20, 40, 60, 60, 60, 60, 60])
        self.assertEqual(restarts, [True])
        self.assertNotIn('secret-token', incident)
        self.assertEqual((json.loads(incident)['state'], json.loads(incident)['error_code']), ('failed', 'telegram_network_error'))
        self.assertEqual(service.health()['state'], 'failed')
        self.assertEqual([(line['event'], line.get('failures')) for line in self.lines],
                         [*(('telegram_poll_failed', count) for count in range(1, NETWORK_FAILURES + 1)), ('telegram_failed', None)])
        self.assertEqual({key: self.lines[0][key] for key in ('step', 'error', 'cause')}, {'step': 'poll', 'error': 'NetworkError', 'cause': None})
        self.assertEqual((self.lines[-1]['code'], self.lines[-1]['restart']), ('telegram_network_error', True))

    async def test_each_reconnect_says_why_in_one_content_free_line(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(folder, [])
            service.bot = Bot(None)
            calls = []
            async def get_updates(**options):
                calls.append(options)
                if len(calls) == 1:
                    service.capture.polling['error_code'] = 'telegram_poll_or_capture_failed'
                    try: raise OSError('read failed for 123456:secret-token')
                    except OSError as cause: raise NetworkError('httpx.ReadError: 123456:secret-token') from cause
                service.stopping = True
                return []
            service.bot.get_updates = get_updates
            async def sleep(seconds): pass
            poller = Poller(service, sleep)
            with patch('sys.__stdout__', io.StringIO()) as output:
                await asyncio.wait_for(poller.run(), 5)
            if poller.menu: poller.menu.cancel()
            self.assertNotIn('secret-token', output.getvalue())
            self.assertEqual([json.loads(line) for line in output.getvalue().splitlines()], [
                {'event': 'telegram_poll_failed', 'service': 'telegram', 'step': 'poll', 'failures': 1, 'error': 'NetworkError',
                 'cause': 'OSError', 'code': 'telegram_poll_or_capture_failed'},
                {'event': 'telegram_poll_recovered', 'service': 'telegram', 'after_failures': 1}])

    async def test_another_poller_is_waited_out_then_stops_without_restart(self):
        service, restarts, waits, incident = await self.ladder(Conflict('terminated by other getUpdates request'))
        self.assertEqual(service.bot.polls, CONFLICT_RETRIES + 1)
        self.assertEqual(restarts, [], 'a restart would only meet the other poller again')
        self.assertEqual(json.loads(incident)['error_code'], 'telegram_polling_conflict')

    async def test_a_wrong_token_stops_at_once(self):
        service, restarts, waits, incident = await self.ladder(InvalidToken())
        self.assertEqual((service.bot.polls, waits, restarts), (1, [], []))
        self.assertEqual(service.health()['error_code'], 'invalid_token')

    async def test_health_shows_what_getme_says_the_bot_may_do_and_it_starts_anyway(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(folder, [])
            service.bot = Bot(None)
            async def get_me():
                return SimpleNamespace(id=123456, username='synthetic_fixture_bot', first_name='Synthetic', can_join_groups=True,
                                       can_read_all_group_messages=False, supports_inline_queries=True, can_connect_to_business=None)
            service.bot.get_me = get_me
            poller = Poller(service)
            await poller.connect()
            poller.menu.cancel()
            self.assertEqual(service.status, 'connected', 'a bot that allows more than Nocheh uses still starts')
            health = service.health()
            self.assertEqual({key: health[key] for key in ABILITIES if key in health},
                             {'can_join_groups': True, 'can_read_all_group_messages': False, 'supports_inline_queries': True})
            self.assertEqual(health['bot_username'], 'synthetic_fixture_bot', 'the dashboard shows which bot is connected')

    async def test_getme_is_asked_again_every_ten_minutes_beside_polling_and_a_failed_ask_keeps_health(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(folder, [])
            service.bot = Bot(None)
            answers, now = [False], [1000.0]
            async def get_me():
                answer = answers[-1]
                if isinstance(answer, Exception): raise answer
                return SimpleNamespace(id=123456, username='synthetic_fixture_bot', first_name='Synthetic', can_read_all_group_messages=answer,
                                       has_main_web_app=answer)
            service.bot.get_me = get_me
            poller = Poller(service, clock=lambda: now[0])
            await poller.connect()
            poller.menu.cancel()
            self.assertIs(service.health()['can_read_all_group_messages'], False)
            self.assertIs(service.identify()['main_app'], False)
            answers.append(True)
            now[0] += ABILITY_CHECK - 1
            poller.recheck()
            self.assertIsNone(poller.asking, 'not asked again before ten minutes')
            now[0] += 1
            poller.recheck()
            await poller.asking
            self.assertIs(service.health()['can_read_all_group_messages'], True, 'Group Privacy turned off shows without a restart')
            # A main Mini App the owner set in BotFather is known the same way (ADR-0398), and stays out of health.
            self.assertEqual({key: value for key, value in service.identify().items() if key != 'state'},
                             {'bot_id': '123456', 'username': 'synthetic_fixture_bot', 'first_name': 'Synthetic', 'main_app': True})
            self.assertNotIn('main_app', service.health())
            answers.append(NetworkError('connection refused for 123456:secret-token'))
            now[0] += ABILITY_CHECK
            poller.recheck()
            await poller.asking
            self.assertIs(service.health()['can_read_all_group_messages'], True, 'a failed ask keeps what health showed')
            self.assertIs(service.identify()['main_app'], True)
            self.assertEqual(service.status, 'connected', 'a failed ask never touches polling')

    def test_connected_needs_a_recent_poll(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(folder, [])
            service.status = 'connected'
            self.assertEqual(service.health()['state'], 'recovering')
            service.capture.polling['last_poll_at'] = datetime.now(timezone.utc).isoformat()
            self.assertEqual(service.health()['state'], 'connected')
            service.capture.polling['last_poll_at'] = (datetime.now(timezone.utc) - timedelta(minutes=3)).isoformat()
            self.assertEqual(service.health()['state'], 'recovering')

    def test_one_failed_poll_still_lets_replies_go_out(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(folder, [])
            service.bot = object()
            for status, connected in (('connected', True), ('recovering', True), ('starting', False), ('stopped', False)):
                service.status = status
                self.assertEqual(service.connected(), connected, status)


class ServerTests(unittest.TestCase):
    def test_health_names_the_service_and_routes_need_the_service_token(self):
        import http.client
        import threading
        from http.server import ThreadingHTTPServer
        from . import server
        with tempfile.TemporaryDirectory() as folder, patch.object(server, 'TOKEN', 't' * 32), \
                patch.object(server, 'SERVICE', TelegramService(Policy.of(False, None, []), '', Path(folder) / 'spool', Path(folder) / 'state')):
            httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            try:
                def call(method, path, body=None, token=None):
                    connection = http.client.HTTPConnection('127.0.0.1', httpd.server_port, timeout=5)
                    connection.request(method, path, body=json.dumps(body) if body is not None else None,
                                       headers={'Authorization': 'Bearer ' + token} if token else {})
                    response = connection.getresponse()
                    return response.status, json.loads(response.read())
                self.assertEqual(call('GET', '/health'), (200, {'ok': True, 'service': 'telegram', 'telegram': 'disabled',
                                                                'telegram_details': {'state': 'disabled', 'error_code': None}}))
                self.assertEqual(call('POST', '/internal/telegram/identity', {})[0], 401)
                self.assertEqual(call('POST', '/internal/telegram/identity', {}, 't' * 32), (200, {'state': 'disabled'}))
                self.assertEqual(call('POST', '/internal/telegram/reply', {'id': 'x'}, 't' * 32), (400, {'error': 'invalid_request'}))
                leave = {'id': 'a' * 64, 'chat_id': '-1001234567890'}
                self.assertEqual(call('POST', '/internal/telegram/leave', leave)[0], 401)
                status, answer = call('POST', '/internal/telegram/leave', leave, 't' * 32)
                self.assertEqual((status, answer['error']), (503, 'telegram_unavailable'), 'the route is there; a bot that is off leaves nothing')
                member = {'chat_id': '-1001234567890', 'user_id': '4567'}
                self.assertEqual(call('POST', '/internal/telegram/member_status', member)[0], 401)
                status, answer = call('POST', '/internal/telegram/member_status', member, 't' * 32)
                self.assertEqual((status, answer['error']), (503, 'telegram_unavailable'), 'the route is there; a bot that is off asks nothing')
                with patch.dict(os.environ, {'TELEGRAM_BOT_TOKEN': ''}):
                    self.assertEqual(call('POST', '/internal/telegram/file', {'file_id': 'a'}, 't' * 32), (503, {'error': 'telegram_unavailable'}))
                    emoji = {'ids': ['5400000000000000001']}
                    self.assertEqual(call('POST', '/internal/telegram/custom-emoji', emoji)[0], 401)
                    self.assertEqual(call('POST', '/internal/telegram/custom-emoji', emoji, 't' * 32), (503, {'error': 'telegram_unavailable'}))
                    self.assertEqual(call('POST', '/internal/telegram/custom-emoji', {'ids': ['x']}, 't' * 32), (400, {'error': 'invalid_request'}))
            finally:
                httpd.shutdown()


if __name__ == '__main__':
    unittest.main()
