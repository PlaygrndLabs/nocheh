"""News of a branch for a task's group or topic (ADR-0401): one plain message in a served group, in the topic storage
named, sent at most once by its id, and bound to that one chat, topic and text."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from telegram.error import BadRequest, Forbidden, NetworkError

from .capture import OUTBOUND_CHECK, DISPATCH_KEY, SEND_CLASS, Held
from .checks import group_notice_check
from .gateway import TelegramService
from .sends import class_of, kind_of
from .settings import Policy

OWNER, GROUP, STRANGER = '111', '-1001234567890', '-1009876543210'
ID = 'a' * 64
TEXT = '⬆️ feature/seed-labels · Mira Chen\nPrint the tray labels in two columns (+2)\n📌 Fit the door sensor'


class Bot:
    """The one request a notice makes, as Telegram answers it: the next queued answer, or success."""
    def __init__(self):
        self.calls, self.answers, self.keys, self.classes, self.next_id = [], [], [], [], 500

    async def send_message(self, chat_id, text, parse_mode=None, link_preview_options=None, message_thread_id=None):
        parameters = {'chat_id': chat_id, 'text': text, **({} if message_thread_id is None else {'message_thread_id': message_thread_id})}
        # The bound outbound check admits only the notice's own request, as the capture boundary asks it.
        OUTBOUND_CHECK.get()('sendMessage', parameters)
        self.calls.append(parameters)
        self.keys.append(DISPATCH_KEY.get())
        self.classes.append(SEND_CLASS.get())
        answer = self.answers.pop(0) if self.answers else True
        if isinstance(answer, Exception): raise answer
        self.next_id += 1
        return SimpleNamespace(message_id=self.next_id)


class GroupNoticeTests(unittest.IsolatedAsyncioTestCase):
    def service(self, root):
        value = TelegramService(Policy.of(True, OWNER, [GROUP]), '123456:synthetic', root / 'spool', root / 'state')
        value.status, value.action_lock, value.bot = 'connected', asyncio.Lock(), Bot()
        return value

    async def test_a_served_group_gets_the_message_once_by_its_id_in_the_topic_named(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            body = {'id': ID, 'chat_id': GROUP, 'thread_id': 7, 'text': TEXT}
            expected = {'state': 'done', 'message_id': 501}
            self.assertEqual(await service.post_group_notice(body), expected)
            self.assertEqual(await service.post_group_notice(body), expected, 'a repeat answers from its receipt')
            self.assertEqual(service.bot.calls, [{'chat_id': int(GROUP), 'text': TEXT, 'message_thread_id': 7}])
            self.assertEqual(service.bot.keys, ['group-notice:' + ID])
            # A notice is never learned as Nocheh's words (ADR-0256), and its send record says what it is.
            self.assertEqual(service.bot.classes, ['notice'])
            self.assertEqual((kind_of('sendMessage', service.bot.keys[0]), class_of(service.bot.keys[0])), ('group_notice', 'notice'))
            self.assertIsNone(SEND_CLASS.get(), 'the class is reset')
            self.assertIsNone(OUTBOUND_CHECK.get(), 'and the check')
            self.assertIsNone(DISPATCH_KEY.get(), 'and the key')
            self.assertEqual(json.loads((Path(folder) / 'spool/dispatch' / ('group-notice-' + ID + '.result')).read_bytes()), expected)
            # Outside any topic, the message names none.
            self.assertEqual(await service.post_group_notice({'id': 'b' * 64, 'chat_id': GROUP, 'text': TEXT}), {'state': 'done', 'message_id': 502})
            self.assertEqual(service.bot.calls[-1], {'chat_id': int(GROUP), 'text': TEXT})

    async def test_a_refusal_is_final_and_an_answer_that_never_came_is_never_sent_again(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            service.bot.answers = [Forbidden('Forbidden: bot was kicked from the supergroup chat'), BadRequest('Bad Request: message thread not found'),
                                   NetworkError('timed out')]
            self.assertEqual(await service.post_group_notice({'id': ID, 'chat_id': GROUP, 'text': TEXT}), {'state': 'failed', 'error_code': 'no_permission'})
            self.assertEqual(await service.post_group_notice({'id': 'b' * 64, 'chat_id': GROUP, 'thread_id': 9, 'text': TEXT}),
                             {'state': 'failed', 'error_code': 'telegram_refused'})
            self.assertEqual(await service.post_group_notice({'id': ID, 'chat_id': GROUP, 'text': TEXT}), {'state': 'failed', 'error_code': 'no_permission'},
                             'a refusal is kept')
            lost = {'id': 'c' * 64, 'chat_id': GROUP, 'text': TEXT}
            self.assertEqual(await service.post_group_notice(lost), {'state': 'ambiguous'})
            self.assertEqual(await service.post_group_notice(lost), {'state': 'ambiguous'})
            self.assertEqual(len(service.bot.calls), 3, 'each was asked of Telegram once; no repeat asked again')

    async def test_only_a_served_group_and_a_well_formed_request(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            with self.assertRaisesRegex(ValueError, 'group_notice_chat_not_served'):
                await service.post_group_notice({'id': ID, 'chat_id': STRANGER, 'text': TEXT})
            for bad in ({'id': 'short', 'chat_id': GROUP, 'text': TEXT}, {'id': ID, 'chat_id': OWNER, 'text': TEXT}, {'id': ID, 'chat_id': GROUP, 'text': ''},
                        {'id': ID, 'chat_id': GROUP, 'text': ' ' + TEXT}, {'id': ID, 'chat_id': GROUP, 'text': 'x' * 4097},
                        {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'thread_id': '7'}, {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'thread_id': 0},
                        {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'button': {'text': 'Open', 'url': 'https://example.com/'}}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_group_notice'):
                    await service.post_group_notice(bad)
            service.status = 'starting'
            self.assertEqual(await service.post_group_notice({'id': ID, 'chat_id': GROUP, 'text': TEXT}), {'state': 'not_started', 'error_code': 'telegram_not_connected'})
            self.assertEqual(service.bot.calls, [])

    def test_the_check_admits_only_that_message_in_that_place(self):
        check = group_notice_check(GROUP, 7, TEXT)
        check('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'message_thread_id': 7})
        for method, parameters in (('sendMessage', {'chat_id': int(STRANGER), 'text': TEXT, 'message_thread_id': 7}),
                                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT}),
                                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'message_thread_id': 8}),
                                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT + '!', 'message_thread_id': 7}),
                                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'message_thread_id': 7, 'reply_markup': {'inline_keyboard': []}}),
                                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'message_thread_id': 7, 'reply_parameters': {'message_id': 1}}),
                                   ('editMessageText', {'chat_id': int(GROUP), 'text': TEXT, 'message_id': 5}),
                                   ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 5})):
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                check(method, parameters)
        group_notice_check(GROUP, None, TEXT)('sendMessage', {'chat_id': int(GROUP), 'text': TEXT})


if __name__ == '__main__':
    unittest.main()
