"""A group's one status message (ADR-0396): sent without sound and pinned in a served group, edited in place by its
message id, sent again when Telegram no longer has it, removed when storage asks, and never sent twice by one id. It
may carry one button, a link to this bot's own main Mini App (ADR-0398)."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from telegram.error import BadRequest, Forbidden, NetworkError

from .capture import OUTBOUND_CHECK, DISPATCH_KEY, SEND_CLASS, Held
from .checks import status_bold, status_button, status_check
from .gateway import TelegramService
from .sends import class_of, kind_of
from .settings import Policy

OWNER, GROUP, STRANGER = '111', '-1001234567890', '-1009876543210'
ID = 'a' * 64
TEXT = 'Studio launch\n\nReview\n• Login page\n   @ali_fixture'
# The project's name and the stage's, in bold (ADR-0409).
BOLD = [{'type': 'bold', 'offset': 0, 'length': 13}, {'type': 'bold', 'offset': 15, 'length': 6}]
BOT_NAME = 'synthetic_fixture_bot'
BUTTON = {'text': 'Open board', 'url': 'https://t.me/' + BOT_NAME + '?startapp=b' + 'A' * 43}
KEYBOARD = {'inline_keyboard': [[BUTTON]]}


def keyboard(markup, entities=None):
    """A request's buttons and formatting as Telegram gets them: each absent without any."""
    return {**({} if markup is None else {'reply_markup': markup.to_dict()}),
            **({} if entities is None else {'entities': [{'type': item.type, 'offset': item.offset, 'length': item.length} for item in entities]})}


class Bot:
    """The four requests a status message makes, as Telegram answers them: the next queued answer, or success."""
    def __init__(self):
        self.calls, self.answers, self.keys, self.classes, self.next_id, self.asked = [], {}, [], [], 500, []

    def answer(self, method, parameters):
        # The bound outbound check admits only the status message's own requests, as the capture boundary asks it.
        OUTBOUND_CHECK.get()(method, parameters)
        self.calls.append((method, parameters))
        self.keys.append(DISPATCH_KEY.get())
        self.classes.append(SEND_CLASS.get())
        queued = self.answers.get(method) or []
        answer = queued.pop(0) if queued else True
        if isinstance(answer, Exception): raise answer
        return answer

    async def get_chat_member(self, chat_id, user_id):
        # A read: it passes no outbound check and leaves no send. The bot is an admin that may pin unless a test says otherwise.
        self.asked.append((chat_id, user_id))
        queued = self.answers.get('getChatMember') or []
        answer = queued.pop(0) if queued else SimpleNamespace(status='administrator', can_pin_messages=True)
        if isinstance(answer, Exception): raise answer
        return answer

    async def get_chat(self, chat_id):
        # A read too. No message is pinned in the group unless a test says which.
        queued = self.answers.get('getChat') or []
        answer = queued.pop(0) if queued else SimpleNamespace(pinned_message=None)
        if isinstance(answer, Exception): raise answer
        return answer

    async def send_message(self, chat_id, text, parse_mode=None, entities=None, disable_notification=None, link_preview_options=None, reply_markup=None):
        self.answer('sendMessage', {'chat_id': chat_id, 'text': text, 'disable_notification': disable_notification, **keyboard(reply_markup, entities)})
        self.next_id += 1
        return SimpleNamespace(message_id=self.next_id)

    async def edit_message_text(self, text, chat_id=None, message_id=None, parse_mode=None, entities=None, link_preview_options=None, reply_markup=None):
        return self.answer('editMessageText', {'chat_id': chat_id, 'message_id': message_id, 'text': text, **keyboard(reply_markup, entities)})

    async def pin_chat_message(self, chat_id, message_id, disable_notification=None):
        return self.answer('pinChatMessage', {'chat_id': chat_id, 'message_id': message_id, 'disable_notification': disable_notification})

    async def unpin_chat_message(self, chat_id, message_id=None):
        return self.answer('unpinChatMessage', {'chat_id': chat_id, 'message_id': message_id})

    async def delete_message(self, chat_id, message_id):
        return self.answer('deleteMessage', {'chat_id': chat_id, 'message_id': message_id})


class StatusMessageTests(unittest.IsolatedAsyncioTestCase):
    def service(self, root):
        value = TelegramService(Policy.of(True, OWNER, [GROUP]), '123456:synthetic', root / 'spool', root / 'state')
        value.status, value.action_lock, value.bot = 'connected', asyncio.Lock(), Bot()
        value.identity = {'bot_id': '123456', 'username': BOT_NAME, 'first_name': 'Synthetic', 'main_app': True}
        return value

    def methods(self, service):
        return [method for method, _ in service.bot.calls]

    async def test_a_served_group_gets_one_silent_pinned_message_once_by_its_id(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            body = {'id': ID, 'chat_id': GROUP, 'text': TEXT}
            expected = {'state': 'done', 'message_id': 501, 'pinned': True}
            self.assertEqual(await service.show_status(body), expected)
            self.assertEqual(await service.show_status(body), expected, 'a repeat answers from its receipt')
            self.assertEqual(service.bot.calls, [
                ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'disable_notification': True}),
                ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 501, 'disable_notification': True})])
            self.assertEqual(service.bot.keys[0], 'status:' + ID, 'the send has one journal entry by its id')
            self.assertTrue(service.bot.keys[1].startswith('status-edit:' + ID + ':'))
            # A status message is never learned as Nocheh's words (ADR-0256), and its send record says what it is.
            self.assertEqual(service.bot.classes, ['notice', 'notice'])
            self.assertEqual([(kind_of('sendMessage', key), class_of(key)) for key in service.bot.keys], [('status_message', 'notice')] * 2)
            self.assertIsNone(SEND_CLASS.get(), 'the class is reset')
            self.assertIsNone(OUTBOUND_CHECK.get(), 'and the check')
            self.assertIsNone(DISPATCH_KEY.get(), 'and the key')
            self.assertEqual(json.loads((Path(folder) / 'spool/dispatch' / ('status-' + ID + '.result')).read_bytes()), expected)

    async def test_a_bot_that_may_not_pin_still_leaves_the_message(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            service.bot.answers['pinChatMessage'] = [BadRequest('Bad Request: not enough rights to manage pinned messages in the chat')]
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'text': TEXT}), {'state': 'done', 'message_id': 501, 'pinned': False})

    async def test_a_message_it_could_not_pin_is_pinned_later_when_storage_asks(self):
        # ADR-0403: once the bot has the right, the same message is pinned without sound; until then the answer says no.
        # ADR-0407: whether it has the right is asked first, so a pin Telegram would refuse is never tried.
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            service.bot.answers['editMessageText'] = [BadRequest('Bad Request: message is not modified')] * 5
            # An ordinary member, an admin without the right, no answer from Telegram; then an admin who may pin, whose
            # pin Telegram still refuses once; then one it lets through.
            service.bot.answers['getChatMember'] = [SimpleNamespace(status='member'), SimpleNamespace(status='administrator', can_pin_messages=False), TimeoutError()]
            service.bot.answers['pinChatMessage'] = [BadRequest('Bad Request: not enough rights to manage pinned messages in the chat')]
            body = {'chat_id': GROUP, 'text': TEXT, 'message_id': 77, 'pin': True}
            for attempt in '1234':
                self.assertEqual(await service.show_status({**body, 'id': attempt * 64}), {'state': 'done', 'message_id': 77, 'pinned': False})
            self.assertEqual(self.methods(service), ['editMessageText'] * 4 + ['pinChatMessage'], 'no pin is tried while the bot may not pin')
            self.assertEqual(service.bot.asked, [(int(GROUP), 123456)] * 4, 'it asks about itself')
            self.assertEqual(await service.show_status({**body, 'id': 'b' * 64}), {'state': 'done', 'message_id': 77, 'pinned': True})
            self.assertEqual(self.methods(service), ['editMessageText'] * 4 + ['pinChatMessage', 'editMessageText', 'pinChatMessage'])
            # While the text is unchanged storage says so, and the ask sends no edit: nothing at all until the bot may pin.
            service.bot.calls.clear()
            service.bot.answers['getChatMember'] = [SimpleNamespace(status='member')]
            self.assertEqual(await service.show_status({**body, 'same': True, 'id': 'c' * 64}), {'state': 'done', 'message_id': 77, 'pinned': False})
            self.assertEqual(self.methods(service), [])
            self.assertEqual(await service.show_status({**body, 'same': True, 'id': 'd' * 64}), {'state': 'done', 'message_id': 77, 'pinned': True})
            self.assertEqual(self.methods(service), ['pinChatMessage'])
            # ADR-0408: a bot that may not pin finds its message pinned by hand, and says so without a request of its own.
            # Another message pinned there, or no answer from Telegram, is still "not pinned".
            service.bot.answers['getChatMember'] = [SimpleNamespace(status='member')] * 3
            service.bot.answers['getChat'] = [SimpleNamespace(pinned_message=SimpleNamespace(message_id=12)), TimeoutError(), SimpleNamespace(pinned_message=SimpleNamespace(message_id=77))]
            self.assertEqual([(await service.show_status({**body, 'same': True, 'id': digit * 64}))['pinned'] for digit in '789'], [False, False, True])
            self.assertEqual(self.methods(service), ['pinChatMessage'], 'nothing was sent for it')
            self.assertEqual(service.bot.calls[-1], ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77, 'disable_notification': True}))
            for bad in ({'id': ID, 'chat_id': GROUP, 'text': TEXT, 'pin': True}, {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'message_id': 77, 'pin': 'yes'},
                        {'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': True, 'pin': True}, {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'message_id': 77, 'same': True},
                        {**body, 'id': ID, 'same': 'yes'}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status(bad)

    async def test_its_message_is_edited_in_place_and_sent_again_only_when_it_is_gone(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'text': TEXT, 'message_id': 77}), {'state': 'done', 'message_id': 77})
            self.assertEqual(service.bot.calls, [('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT})], 'no new message, no pin')
            # The same text again counts as shown.
            service.bot.answers['editMessageText'] = [BadRequest('Bad Request: message is not modified')]
            self.assertEqual(await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'text': TEXT, 'message_id': 77}), {'state': 'done', 'message_id': 77})
            self.assertEqual(self.methods(service), ['editMessageText'] * 2)
            # Someone deleted it in Telegram: a new one is sent and pinned.
            service.bot.answers['editMessageText'] = [BadRequest('Bad Request: message to edit not found')]
            self.assertEqual(await service.show_status({'id': 'c' * 64, 'chat_id': GROUP, 'text': TEXT, 'message_id': 77}),
                             {'state': 'done', 'message_id': 501, 'pinned': True})
            self.assertEqual(self.methods(service)[2:], ['editMessageText', 'sendMessage', 'pinChatMessage'])
            # An edit whose answer never came is tried once more at once, then again by the same id: it keeps no receipt.
            service.bot.answers['editMessageText'] = [NetworkError('timed out'), NetworkError('timed out')]
            body = {'id': 'd' * 64, 'chat_id': GROUP, 'text': TEXT, 'message_id': 501}
            with patch('services.telegram.gateway.EDIT_RETRY_WAIT', 0):
                self.assertEqual(await service.show_status(body), {'state': 'not_started', 'error_code': 'telegram_status_unconfirmed'})
            self.assertEqual(await service.show_status(body), {'state': 'done', 'message_id': 501})

    async def test_the_message_carries_the_one_button_storage_asks_for_and_loses_it_when_storage_stops(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'text': TEXT, 'button': BUTTON}),
                             {'state': 'done', 'message_id': 501, 'pinned': True})
            self.assertEqual(service.bot.calls[0], ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'disable_notification': True, 'reply_markup': KEYBOARD}))
            self.assertEqual(service.bot.calls[1], ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 501, 'disable_notification': True}))
            # An edit keeps the button; an edit without one takes it away, as Telegram does for an edit with no keyboard.
            await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'text': TEXT, 'message_id': 501, 'button': BUTTON})
            await service.show_status({'id': 'c' * 64, 'chat_id': GROUP, 'text': TEXT, 'message_id': 501})
            self.assertEqual(service.bot.calls[2:], [
                ('editMessageText', {'chat_id': int(GROUP), 'message_id': 501, 'text': TEXT, 'reply_markup': KEYBOARD}),
                ('editMessageText', {'chat_id': int(GROUP), 'message_id': 501, 'text': TEXT})])

    async def test_the_message_shows_in_bold_only_the_stretches_storage_asks_for(self):
        # ADR-0409: the project's name and each stage's are bold, on a new message and on every edit; an edit without
        # any goes back to plain text. A name written as @username is Telegram's own to link.
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            await service.show_status({'id': ID, 'chat_id': GROUP, 'text': TEXT, 'entities': BOLD, 'button': BUTTON})
            await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'text': TEXT, 'message_id': 501, 'entities': BOLD})
            await service.show_status({'id': 'c' * 64, 'chat_id': GROUP, 'text': TEXT, 'message_id': 501})
            self.assertEqual([call for call in service.bot.calls if call[0] != 'pinChatMessage'], [
                ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'disable_notification': True, 'reply_markup': KEYBOARD, 'entities': BOLD}),
                ('editMessageText', {'chat_id': int(GROUP), 'message_id': 501, 'text': TEXT, 'entities': BOLD}),
                ('editMessageText', {'chat_id': int(GROUP), 'message_id': 501, 'text': TEXT})])
            calls, size = len(service.bot.calls), len(TEXT) + 300
            for bad in ('bold', [], [{'type': 'bold', 'offset': 0}], [{'type': 'italic', 'offset': 0, 'length': 3}],
                        [{'type': 'text_link', 'offset': 0, 'length': 3, 'url': 'https://example.test/'}], [{'type': 'bold', 'offset': 0, 'length': 3, 'url': 'https://example.test/'}],
                        [{'type': 'text_mention', 'offset': 0, 'length': 3}], [{'type': 'bold', 'offset': -1, 'length': 3}], [{'type': 'bold', 'offset': 0, 'length': 0}],
                        [{'type': 'bold', 'offset': '0', 'length': 3}], [{'type': 'bold', 'offset': 0, 'length': True}], [{'type': 'bold', 'offset': size - 1, 'length': 2}],
                        [{'type': 'bold', 'offset': 0, 'length': 5}, {'type': 'bold', 'offset': 4, 'length': 3}], [{'type': 'bold', 'offset': 6, 'length': 2}, {'type': 'bold', 'offset': 0, 'length': 3}],
                        [{'type': 'bold', 'offset': index, 'length': 1} for index in range(0, 202, 2)]):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status({'id': 'd' * 64, 'chat_id': GROUP, 'text': TEXT + 'x' * 300, 'message_id': 501, 'entities': bad})
            with self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                await service.show_status({'id': 'd' * 64, 'chat_id': GROUP, 'message_id': 501, 'remove': True, 'entities': BOLD})
            self.assertEqual(len(service.bot.calls), calls)
            # Offsets count UTF-16 units, as Telegram does.
            self.assertEqual(len(status_bold([{'type': 'bold', 'offset': 0, 'length': 9}], len('Studio 🚀'.encode('utf-16-le')) // 2)), 1)
            self.assertIsNone(status_bold(None, 0))

    async def test_only_a_link_to_this_bots_own_app_is_a_button(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            link = BUTTON['url']
            for bad in ('yes', {'text': 'Open'}, {**BUTTON, 'callback': 'x'}, {'text': '', 'url': link}, {'text': ' Open ', 'url': link},
                        {'text': 'x' * 41, 'url': link}, {'text': 7, 'url': link}, {'text': 'Open', 'url': 7},
                        {'text': 'Open', 'url': 'https://example.test/?startapp=b1'}, {'text': 'Open', 'url': 'https://t.me/another_bot?startapp=b1'},
                        {'text': 'Open', 'url': 'http://t.me/' + BOT_NAME + '?startapp=b1'}, {'text': 'Open', 'url': 'https://t.me/' + BOT_NAME},
                        {'text': 'Open', 'url': 'https://t.me/' + BOT_NAME + '?startapp='}, {'text': 'Open', 'url': link + '&x=1'},
                        {'text': 'Open', 'url': link + '\n'}, {'text': 'Open', 'url': 'https://t.me/' + BOT_NAME + '/app?startapp=b1'},
                        {'text': 'Open', 'url': 'https://t.me/' + BOT_NAME + '?startapp=' + 'b' * 65}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status({'id': ID, 'chat_id': GROUP, 'text': TEXT, 'button': bad})
            for bad in ({'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': True, 'button': BUTTON}, {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'extra': 1}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status(bad)
            # A bot whose name is not known yet has no link of its own.
            for identity in (None, {'bot_id': '1'}, {'bot_id': '1', 'username': 'x/../y'}):
                service.identity = identity
                with self.subTest(identity=identity), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status({'id': ID, 'chat_id': GROUP, 'text': TEXT, 'button': BUTTON})
            self.assertEqual(service.bot.calls, [])
            self.assertEqual(status_button(BUTTON, BOT_NAME).to_dict(), KEYBOARD)
            self.assertIsNone(status_button(None, None))

    async def test_a_new_message_whose_answer_never_came_is_unclear_and_never_sent_twice(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            service.bot.answers['sendMessage'] = [NetworkError('timed out')]
            body = {'id': ID, 'chat_id': GROUP, 'text': TEXT}
            self.assertEqual(await service.show_status(body), {'state': 'ambiguous'})
            self.assertEqual(await service.show_status(body), {'state': 'ambiguous'})
            self.assertEqual(self.methods(service), ['sendMessage'], 'the same id never sends again')
        # Telegram said no before anything was sent: that is known, kept by no receipt, and the same id may ask again.
        cases = ((Forbidden('Forbidden: bot was kicked from the supergroup chat'), 'no_permission'),
                 (BadRequest('Bad Request: not enough rights to send text messages to the chat'), 'no_permission'),
                 (BadRequest('Bad Request: message is too long'), 'telegram_refused'))
        for answer, code in cases:
            with self.subTest(str(answer)), tempfile.TemporaryDirectory() as folder:
                service = self.service(Path(folder))
                service.bot.answers['sendMessage'] = [answer]
                self.assertEqual(await service.show_status(body), {'state': 'failed', 'error_code': code})
                self.assertEqual(await service.show_status(body), {'state': 'done', 'message_id': 501, 'pinned': True})

    async def test_remove_deletes_it_or_unpins_one_telegram_no_longer_deletes(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': True}), {'state': 'done'})
            self.assertEqual(service.bot.calls, [('deleteMessage', {'chat_id': int(GROUP), 'message_id': 77})])
            service.bot.answers['deleteMessage'] = [BadRequest("Bad Request: message can't be deleted")]
            self.assertEqual(await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'message_id': 77, 'remove': True}), {'state': 'done'})
            self.assertEqual(self.methods(service)[1:], ['deleteMessage', 'unpinChatMessage'])
            # Already gone: nothing is left to unpin.
            service.bot.answers['deleteMessage'] = [BadRequest('Bad Request: message to delete not found')]
            self.assertEqual(await service.show_status({'id': 'c' * 64, 'chat_id': GROUP, 'message_id': 77, 'remove': True}), {'state': 'done'})
            self.assertEqual(self.methods(service)[3:], ['deleteMessage'])

    async def test_other_chats_and_malformed_requests_are_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            with self.assertRaisesRegex(ValueError, 'status_chat_not_served'):
                await service.show_status({'id': ID, 'chat_id': STRANGER, 'text': TEXT})
            for bad in ({'id': ID, 'chat_id': OWNER, 'text': TEXT}, {'id': ID, 'chat_id': GROUP}, {'id': ID, 'chat_id': GROUP, 'text': ''},
                        {'id': ID, 'chat_id': GROUP, 'text': ' padded '}, {'id': ID, 'chat_id': GROUP, 'text': 'x' * 4097},
                        {'id': ID, 'chat_id': GROUP, 'text': 7}, {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'message_id': '77'},
                        {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'message_id': 0}, {'id': ID, 'chat_id': GROUP, 'text': TEXT, 'message_id': True},
                        {'id': ID, 'chat_id': GROUP, 'remove': True}, {'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': 'yes'},
                        {'id': 'A' * 64, 'chat_id': GROUP, 'text': TEXT}, {'chat_id': GROUP, 'text': TEXT}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status(bad)
            self.assertEqual(service.bot.calls, [])
            service.status = 'starting'
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'text': TEXT}),
                             {'state': 'not_started', 'error_code': 'telegram_not_connected'})

    def test_the_check_admits_only_that_message_in_that_chat(self):
        sent = {'message_id': None}
        check = status_check(GROUP, TEXT, sent)
        check('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'disable_notification': True})
        refused = [('sendMessage', {'chat_id': int(STRANGER), 'text': TEXT}), ('sendMessage', {'chat_id': int(GROUP), 'text': 'Other'}),
                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'message_thread_id': 7}),
                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'reply_markup': {'inline_keyboard': []}}),
                   ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'reply_parameters': {'message_id': 3}}),
                   # Before the message exists, nothing can be edited, pinned or deleted.
                   ('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT}),
                   ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77}), ('deleteMessage', {'chat_id': int(GROUP), 'message_id': 77}),
                   ('unpinChatMessage', {'chat_id': int(GROUP)}), ('leaveChat', {'chat_id': int(GROUP)})]
        for method, parameters in refused:
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                check(method, parameters)
        sent['message_id'] = 77
        for method in ('pinChatMessage', 'unpinChatMessage', 'deleteMessage'):
            check(method, {'chat_id': int(GROUP), 'message_id': 77})
        check('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT})
        for method, parameters in (('editMessageText', {'chat_id': int(GROUP), 'message_id': 78, 'text': TEXT}),
                                   ('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': 'Other'}),
                                   ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 78}),
                                   ('deleteMessage', {'chat_id': int(STRANGER), 'message_id': 77})):
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                check(method, parameters)
        # With a button, the message and its edits carry exactly that button; pinning and deleting carry none.
        with_button = status_check(GROUP, TEXT, {'message_id': 77}, status_button(BUTTON, BOT_NAME))
        with_button('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'reply_markup': KEYBOARD})
        with_button('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT, 'reply_markup': KEYBOARD})
        with_button('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77})
        other = {'inline_keyboard': [[{'text': 'Open', 'url': 'https://example.test/'}]]}
        for method, parameters in (('sendMessage', {'chat_id': int(GROUP), 'text': TEXT}), ('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'reply_markup': other}),
                                   ('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT}),
                                   ('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT, 'reply_markup': other}),
                                   ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77, 'reply_markup': KEYBOARD})):
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                with_button(method, parameters)
        with self.assertRaises(Held):
            check('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT, 'reply_markup': KEYBOARD})
        # With bold stretches, the message and its edits carry exactly those, and nothing else is formatted.
        fake = [SimpleNamespace(type=item['type'], offset=item['offset'], length=item['length']) for item in BOLD]
        with_bold = status_check(GROUP, TEXT, {'message_id': 77}, None, fake)
        with_bold('sendMessage', {'chat_id': int(GROUP), 'text': TEXT, 'entities': BOLD})
        with_bold('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT, 'entities': BOLD})
        with_bold('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77})
        link = {'type': 'text_link', 'offset': 0, 'length': 13, 'url': 'https://example.test/'}
        for entities in (None, BOLD[:1], BOLD + [{'type': 'bold', 'offset': 24, 'length': 3}], [link, BOLD[1]], [{**BOLD[0], 'url': 'https://example.test/'}, BOLD[1]],
                         [{**BOLD[0], 'type': 'text_mention'}, BOLD[1]]):
            for method, more in (('sendMessage', {}), ('editMessageText', {'message_id': 77})):
                with self.subTest(method=method, entities=entities), self.assertRaises(Held):
                    with_bold(method, {'chat_id': int(GROUP), 'text': TEXT, **more, **({} if entities is None else {'entities': entities})})
        with self.assertRaises(Held):
            check('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': TEXT, 'entities': BOLD})
        # A removal admits no text at all.
        gone = status_check(GROUP, None, {'message_id': 77})
        gone('deleteMessage', {'chat_id': int(GROUP), 'message_id': 77})
        for method, parameters in (('sendMessage', {'chat_id': int(GROUP), 'text': None}), ('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': None})):
            with self.subTest(method=method), self.assertRaises(Held):
                gone(method, parameters)


if __name__ == '__main__':
    unittest.main()
