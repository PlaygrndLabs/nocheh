"""A tracked topic's stage shows in its Telegram name (ADR-0394): editForumTopic on one topic of a served group, with the
name storage built and nothing else, at most once by its id, with Telegram's answer read as storage needs it."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from telegram.error import BadRequest, Forbidden, NetworkError

from .capture import OUTBOUND_CHECK, DISPATCH_KEY, SEND_CLASS, Held
from .checks import topic_check
from .gateway import TelegramService
from .sends import class_of, kind_of
from .settings import Policy

OWNER, GROUP, STRANGER = '111', '-1001234567890', '-1009876543210'
ID = 'a' * 64
NAME = 'Login page · Review'


class Bot:
    """editForumTopic as Telegram answers it: True, or the next queued error."""
    def __init__(self):
        self.calls, self.answers, self.keys, self.classes = [], [], [], []

    async def edit_forum_topic(self, chat_id, message_thread_id, name=None):
        # The bound outbound check admits only this rename, as the capture boundary asks it.
        OUTBOUND_CHECK.get()('editForumTopic', {'chat_id': chat_id, 'message_thread_id': message_thread_id, 'name': name})
        self.calls.append((chat_id, message_thread_id, name))
        self.keys.append(DISPATCH_KEY.get())
        self.classes.append(SEND_CLASS.get())
        answer = self.answers.pop(0) if self.answers else True
        if isinstance(answer, Exception): raise answer
        return answer


class TopicNameTests(unittest.IsolatedAsyncioTestCase):
    def service(self, root):
        value = TelegramService(Policy.of(True, OWNER, [GROUP]), '123456:synthetic', root / 'spool', root / 'state')
        value.status, value.action_lock, value.bot = 'connected', asyncio.Lock(), Bot()
        return value

    async def test_a_served_groups_topic_is_renamed_once_by_its_id(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            body = {'id': ID, 'chat_id': GROUP, 'topic': '7', 'name': NAME}
            self.assertEqual(await service.rename_topic(body), {'state': 'done'})
            self.assertEqual(await service.rename_topic(body), {'state': 'done'}, 'a repeat answers from its receipt')
            self.assertEqual(service.bot.calls, [(int(GROUP), 7, NAME)], 'editForumTopic once')
            self.assertTrue(service.bot.keys[0].startswith('topic:' + ID + ':'))
            # A rename sends no message, and still runs under a class that is never learned (ADR-0256).
            self.assertEqual(service.bot.classes, ['notice'])
            self.assertIsNone(SEND_CLASS.get(), 'the rename resets its class')
            self.assertIsNone(OUTBOUND_CHECK.get(), 'and its check')
            self.assertEqual(json.loads((Path(folder) / 'spool/dispatch' / ('topic-' + ID + '.result')).read_bytes()), {'state': 'done'})
            # Its send record is a topic name, never a reply.
            self.assertEqual((kind_of('editForumTopic', service.bot.keys[0]), class_of(service.bot.keys[0])), ('topic_name', 'notice'))

    async def test_other_chats_and_malformed_requests_are_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            with self.assertRaisesRegex(ValueError, 'topic_chat_not_served'):
                await service.rename_topic({'id': ID, 'chat_id': STRANGER, 'topic': '7', 'name': NAME})
            for bad in ({'id': ID, 'chat_id': OWNER, 'topic': '7', 'name': NAME}, {'id': ID, 'chat_id': GROUP, 'topic': '0', 'name': NAME},
                        {'id': ID, 'chat_id': GROUP, 'topic': 'x', 'name': NAME}, {'id': ID, 'chat_id': GROUP, 'name': NAME},
                        {'id': ID, 'chat_id': GROUP, 'topic': '7', 'name': ''}, {'id': ID, 'chat_id': GROUP, 'topic': '7', 'name': ' padded '},
                        {'id': ID, 'chat_id': GROUP, 'topic': '7', 'name': 'x' * 129}, {'id': ID, 'chat_id': GROUP, 'topic': '7', 'name': 7},
                        {'id': ID, 'chat_id': GROUP, 'topic': '7'}, {'id': 'A' * 64, 'chat_id': GROUP, 'topic': '7', 'name': NAME},
                        {'chat_id': GROUP, 'topic': '7', 'name': NAME}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_topic_name'):
                    await service.rename_topic(bad)
            self.assertEqual(service.bot.calls, [])
            service.status = 'starting'
            self.assertEqual(await service.rename_topic({'id': ID, 'chat_id': GROUP, 'topic': '7', 'name': NAME}),
                             {'state': 'not_started', 'error_code': 'telegram_not_connected'})

    async def test_telegrams_answers_are_read_as_storage_needs_them(self):
        cases = ((BadRequest('Bad Request: TOPIC_NOT_MODIFIED'), {'state': 'done'}),
                 (BadRequest('Bad Request: not enough rights to manage topics'), {'state': 'failed', 'error_code': 'no_permission'}),
                 (BadRequest('Bad Request: CHAT_ADMIN_REQUIRED'), {'state': 'failed', 'error_code': 'no_permission'}),
                 (Forbidden('Forbidden: bot was kicked from the supergroup chat'), {'state': 'failed', 'error_code': 'no_permission'}),
                 (BadRequest('Bad Request: message thread not found'), {'state': 'failed', 'error_code': 'telegram_refused'}))
        for index, (answer, expected) in enumerate(cases):
            with self.subTest(str(answer)), tempfile.TemporaryDirectory() as folder:
                service = self.service(Path(folder))
                service.bot.answers.append(answer)
                body = {'id': format(index, 'x') * 64, 'chat_id': GROUP, 'topic': '7', 'name': NAME}
                self.assertEqual(await service.rename_topic(body), expected)
                self.assertEqual(await service.rename_topic(body), expected, 'kept: the same id never asks Telegram twice')
                self.assertEqual(len(service.bot.calls), 1)
        # An answer that never came keeps no receipt: the same id asks again, and renaming twice changes nothing.
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            service.bot.answers.append(NetworkError('timed out'))
            body = {'id': ID, 'chat_id': GROUP, 'topic': '7', 'name': NAME}
            self.assertEqual(await service.rename_topic(body), {'state': 'not_started', 'error_code': 'telegram_topic_unconfirmed'})
            self.assertEqual(await service.rename_topic(body), {'state': 'done'})
            self.assertEqual(len(service.bot.calls), 2)

    def test_the_check_admits_only_that_rename(self):
        check = topic_check(GROUP, '7', NAME)
        check('editForumTopic', {'chat_id': int(GROUP), 'message_thread_id': 7, 'name': NAME})
        for method, parameters in (('editForumTopic', {'chat_id': int(GROUP), 'message_thread_id': 8, 'name': NAME}),
                                   ('editForumTopic', {'chat_id': int(STRANGER), 'message_thread_id': 7, 'name': NAME}),
                                   ('editForumTopic', {'chat_id': int(GROUP), 'message_thread_id': 7, 'name': 'Other'}),
                                   ('editForumTopic', {'chat_id': int(GROUP), 'message_thread_id': 7, 'name': NAME, 'icon_custom_emoji_id': '1'}),
                                   ('sendMessage', {'chat_id': int(GROUP), 'message_thread_id': 7, 'text': NAME}),
                                   ('closeForumTopic', {'chat_id': int(GROUP), 'message_thread_id': 7})):
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                check(method, parameters)


if __name__ == '__main__':
    unittest.main()
