"""A group's one status message (ADR-0396): sent without sound and pinned in a served group, edited in place by its
message id, sent again when Telegram no longer has it, removed when storage asks, and never sent twice by one id. It
may carry one button, a link to this bot's own main Mini App (ADR-0398). It is a rich message of the few kinds storage
builds, and one sent as plain text before is replaced when Telegram will not turn it into one (ADR-0449)."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from telegram.error import BadRequest, EndPointNotFound, Forbidden, NetworkError

from .capture import OUTBOUND_CHECK, DISPATCH_KEY, SEND_CLASS, Held
from .checks import link_label, shows_itself, status_button, status_check, status_rich
from .gateway import TelegramService
from .sends import class_of, kind_of
from .settings import Policy

OWNER, GROUP, STRANGER = '111', '-1001234567890', '-1009876543210'
ID = 'a' * 64
# A short list as storage builds it: the project's name, then one task that mentions who it waits on.
RICH = {'blocks': [{'type': 'heading', 'size': 2, 'text': 'Studio launch'},
                   {'type': 'list', 'items': [{'blocks': [{'type': 'paragraph', 'text': ['Login page ', {'type': 'mention', 'text': '@ali_fixture', 'username': 'ali_fixture'}]}]}]}]}
OTHER = {'blocks': [{'type': 'heading', 'size': 2, 'text': 'Studio launch'}, {'type': 'paragraph', 'text': 'No open tasks.'}]}
# The pinned list storage's own test builds (test/store-task-status.test.ts), so both sides agree on one message.
FIXTURES = Path(__file__).resolve().parents[2] / 'test/fixtures'
ARTICLE = json.loads((FIXTURES / 'status-article.json').read_text(encoding='utf-8'))
# How storage shows a link (its own test reads the same examples), so both sides agree on every label.
LINKS = json.loads((FIXTURES / 'link-labels.json').read_text(encoding='utf-8'))
BOT_NAME = 'synthetic_fixture_bot'
BUTTON = {'text': 'Open board', 'url': 'https://t.me/' + BOT_NAME + '?startapp=b' + 'A' * 43}
KEYBOARD = {'inline_keyboard': [[BUTTON]]}
# Made-up answers for an edit Telegram will not make; the gateway treats any such refusal alike.
NOT_EDITABLE = 'Bad Request: message type can\'t be changed'


def keyboard(markup):
    """A request's buttons as Telegram gets them: absent without any."""
    return {} if markup is None else {'reply_markup': markup.to_dict()}


class Bot:
    """The requests a status message makes, as Telegram answers them: the next queued answer, or success."""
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

    async def do_api_request(self, endpoint, api_kwargs=None, return_type=None):
        # The library has no rich message of its own yet: the gateway names the method and passes its parameters raw,
        # which reach Telegram as the library writes them.
        parameters = {key: value.to_dict() if hasattr(value, 'to_dict') else value for key, value in (api_kwargs or {}).items()}
        self.answer(endpoint, parameters)
        self.next_id += 1
        return SimpleNamespace(message_id=self.next_id)

    async def edit_message_text(self, text, chat_id=None, message_id=None, reply_markup=None, link_preview_options=None, api_kwargs=None, **unused):
        self.unused = unused
        return self.answer('editMessageText', {'chat_id': chat_id, 'message_id': message_id, **({} if text is None else {'text': text}),
                                               **({} if link_preview_options is None else {'link_preview_options': link_preview_options.to_dict()}),
                                               **(api_kwargs or {}), **keyboard(reply_markup)})

    async def pin_chat_message(self, chat_id, message_id, disable_notification=None):
        return self.answer('pinChatMessage', {'chat_id': chat_id, 'message_id': message_id, 'disable_notification': disable_notification})

    async def unpin_chat_message(self, chat_id, message_id=None):
        return self.answer('unpinChatMessage', {'chat_id': chat_id, 'message_id': message_id})

    async def delete_message(self, chat_id, message_id):
        return self.answer('deleteMessage', {'chat_id': chat_id, 'message_id': message_id})


# Link previews are off on the status message too, as on every message the bot sends or edits (ADR-0205).
OFF = {'link_preview_options': {'is_disabled': True}}


def sent(rich=RICH, **more):
    return ('sendRichMessage', {'chat_id': int(GROUP), 'rich_message': rich, 'disable_notification': True, **OFF, **more})


def edit(message, rich=RICH, **more):
    return ('editMessageText', {'chat_id': int(GROUP), 'message_id': message, 'rich_message': rich, **OFF, **more})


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
            body = {'id': ID, 'chat_id': GROUP, 'rich': RICH}
            expected = {'state': 'done', 'message_id': 501, 'pinned': True}
            self.assertEqual(await service.show_status(body), expected)
            self.assertEqual(await service.show_status(body), expected, 'a repeat answers from its receipt')
            self.assertEqual(service.bot.calls, [sent(), ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 501, 'disable_notification': True})])
            self.assertEqual(service.bot.keys[0], 'status:' + ID, 'the send has one journal entry by its id')
            self.assertTrue(service.bot.keys[1].startswith('status-edit:' + ID + ':'))
            # A status message is never learned as Nocheh's words (ADR-0256), and its send record says what it is.
            self.assertEqual(service.bot.classes, ['notice', 'notice'])
            self.assertEqual([(kind_of('sendRichMessage', key), class_of(key)) for key in service.bot.keys], [('status_message', 'notice')] * 2)
            self.assertIsNone(SEND_CLASS.get(), 'the class is reset')
            self.assertIsNone(OUTBOUND_CHECK.get(), 'and the check')
            self.assertIsNone(DISPATCH_KEY.get(), 'and the key')
            self.assertEqual(json.loads((Path(folder) / 'spool/dispatch' / ('status-' + ID + '.result')).read_bytes()), expected)

    async def test_a_bot_that_may_not_pin_still_leaves_the_message(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            service.bot.answers['pinChatMessage'] = [BadRequest('Bad Request: not enough rights to manage pinned messages in the chat')]
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': RICH}), {'state': 'done', 'message_id': 501, 'pinned': False})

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
            body = {'chat_id': GROUP, 'rich': RICH, 'message_id': 77, 'pin': True}
            for attempt in '1234':
                self.assertEqual(await service.show_status({**body, 'id': attempt * 64}), {'state': 'done', 'message_id': 77, 'pinned': False})
            self.assertEqual(self.methods(service), ['editMessageText'] * 4 + ['pinChatMessage'], 'no pin is tried while the bot may not pin')
            self.assertEqual(service.bot.asked, [(int(GROUP), 123456)] * 4, 'it asks about itself')
            self.assertEqual(await service.show_status({**body, 'id': 'b' * 64}), {'state': 'done', 'message_id': 77, 'pinned': True})
            self.assertEqual(self.methods(service), ['editMessageText'] * 4 + ['pinChatMessage', 'editMessageText', 'pinChatMessage'])
            # While the list is unchanged storage says so, and the ask sends no edit: nothing at all until the bot may pin.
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
            for bad in ({'id': ID, 'chat_id': GROUP, 'rich': RICH, 'pin': True}, {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77, 'pin': 'yes'},
                        {'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': True, 'pin': True}, {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77, 'same': True},
                        {**body, 'id': ID, 'same': 'yes'}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status(bad)

    async def test_its_message_is_edited_in_place_and_sent_again_only_when_it_is_gone(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77}), {'state': 'done', 'message_id': 77})
            self.assertEqual(service.bot.calls, [edit(77)], 'no new message, no pin, and no text beside the rich content')
            # The same content again counts as shown.
            service.bot.answers['editMessageText'] = [BadRequest('Bad Request: message is not modified')]
            self.assertEqual(await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77}), {'state': 'done', 'message_id': 77})
            self.assertEqual(self.methods(service), ['editMessageText'] * 2)
            # Someone deleted it in Telegram: a new one is sent and pinned.
            service.bot.answers['editMessageText'] = [BadRequest('Bad Request: message to edit not found')]
            self.assertEqual(await service.show_status({'id': 'c' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77}),
                             {'state': 'done', 'message_id': 501, 'pinned': True})
            self.assertEqual(self.methods(service)[2:], ['editMessageText', 'sendRichMessage', 'pinChatMessage'])
            # A rich message Telegram will not edit is refused, never replaced: only a plain one is.
            service.bot.answers['editMessageText'] = [BadRequest(NOT_EDITABLE)]
            self.assertEqual(await service.show_status({'id': 'e' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 501}),
                             {'state': 'failed', 'error_code': 'telegram_refused'})
            self.assertEqual(self.methods(service)[5:], ['editMessageText'])
            # An edit whose answer never came is tried once more at once, then again by the same id: it keeps no receipt.
            service.bot.answers['editMessageText'] = [NetworkError('timed out'), NetworkError('timed out')]
            body = {'id': 'd' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 501}
            with patch('services.telegram.gateway.EDIT_RETRY_WAIT', 0):
                self.assertEqual(await service.show_status(body), {'state': 'not_started', 'error_code': 'telegram_status_unconfirmed'})
            self.assertEqual(await service.show_status(body), {'state': 'done', 'message_id': 501})

    async def test_a_plain_message_telegram_will_not_turn_rich_is_replaced(self):
        # ADR-0449: a list sent as plain text before is edited into the rich one when Telegram lets it; when it does not,
        # a new rich message takes its place, and the plain one is deleted, or unpinned when it is too old to delete.
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77, 'plain': True}), {'state': 'done', 'message_id': 77})
            self.assertEqual(service.bot.calls, [edit(77)])
            service.bot.answers['editMessageText'] = [BadRequest(NOT_EDITABLE)]
            self.assertEqual(await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77, 'plain': True, 'button': BUTTON}),
                             {'state': 'done', 'message_id': 501, 'pinned': True})
            self.assertEqual(service.bot.calls[1:], [edit(77, reply_markup=KEYBOARD), sent(reply_markup=KEYBOARD),
                                                     ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 501, 'disable_notification': True}),
                                                     ('deleteMessage', {'chat_id': int(GROUP), 'message_id': 77})])
            # Too old to delete: it is unpinned, and a bot that may not unpin leaves it. The new message stands either way.
            service.bot.answers['editMessageText'] = [BadRequest(NOT_EDITABLE)]
            service.bot.answers['pinChatMessage'] = [BadRequest('Bad Request: not enough rights to manage pinned messages in the chat')]
            service.bot.answers['deleteMessage'] = [BadRequest("Bad Request: message can't be deleted for everyone")]
            service.bot.answers['unpinChatMessage'] = [BadRequest('Bad Request: not enough rights to manage pinned messages in the chat')]
            self.assertEqual(await service.show_status({'id': 'c' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 88, 'plain': True}),
                             {'state': 'done', 'message_id': 502, 'pinned': False})
            self.assertEqual(self.methods(service)[5:], ['editMessageText', 'sendRichMessage', 'pinChatMessage', 'deleteMessage', 'unpinChatMessage'])
            # A network drop while it goes still leaves the new message as the answer.
            service.bot.answers['editMessageText'] = [BadRequest(NOT_EDITABLE)]
            service.bot.answers['deleteMessage'] = [NetworkError('timed out')]
            self.assertEqual(await service.show_status({'id': 'd' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 89, 'plain': True}),
                             {'state': 'done', 'message_id': 503, 'pinned': True})
            # Telegram refuses the rich message itself: nothing is replaced, and the same id may ask again.
            service.bot.answers['editMessageText'] = [BadRequest(NOT_EDITABLE)]
            service.bot.answers['sendRichMessage'] = [BadRequest('Bad Request: rich message is invalid')]
            before = len(service.bot.calls)
            body = {'id': 'f' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 90, 'plain': True}
            self.assertEqual(await service.show_status(body), {'state': 'failed', 'error_code': 'telegram_refused'})
            self.assertEqual(self.methods(service)[before:], ['editMessageText', 'sendRichMessage'], 'the plain one stays: no delete and no unpin')
            self.assertFalse((Path(folder) / 'spool/dispatch' / ('status-' + 'f' * 64 + '.intent')).exists())
            for bad in ({'id': ID, 'chat_id': GROUP, 'rich': RICH, 'plain': True}, {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77, 'plain': 'yes'},
                        {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': 77, 'plain': True, 'pin': True, 'same': True},
                        {'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': True, 'plain': True}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status(bad)

    async def test_the_message_carries_the_one_button_storage_asks_for_and_loses_it_when_storage_stops(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': RICH, 'button': BUTTON}),
                             {'state': 'done', 'message_id': 501, 'pinned': True})
            self.assertEqual(service.bot.calls[0], sent(reply_markup=KEYBOARD))
            self.assertEqual(service.bot.calls[1], ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 501, 'disable_notification': True}))
            # An edit keeps the button; an edit without one takes it away, as Telegram does for an edit with no keyboard.
            await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'rich': RICH, 'message_id': 501, 'button': BUTTON})
            await service.show_status({'id': 'c' * 64, 'chat_id': GROUP, 'rich': OTHER, 'message_id': 501})
            self.assertEqual(service.bot.calls[2:], [edit(501, reply_markup=KEYBOARD), edit(501, OTHER)])

    async def test_the_message_holds_only_the_kinds_of_content_storage_builds(self):
        # ADR-0449: blocks only, never HTML or Markdown; headings, paragraphs, footers, lists and folded details; plain,
        # bold, italic and code text, mentions, and links that show their own address.
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            self.assertIs(status_rich(ARTICLE), ARTICLE, 'the list storage builds')
            await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': ARTICLE})
            self.assertEqual(service.bot.calls[0], sent(ARTICLE))
            calls = len(service.bot.calls)
            paragraph = lambda text: {'blocks': [{'type': 'paragraph', 'text': text}]}
            link = lambda text, url: paragraph(['See ', {'type': 'url', 'text': text, 'url': url}])
            for bad in (None, 'text', {}, {'html': '<b>x</b>'}, {'markdown': '**x**'}, {'blocks': []}, {'blocks': RICH['blocks'], 'is_rtl': True},
                        {'blocks': RICH['blocks'], 'skip_entity_detection': True}, {'blocks': [{'type': 'photo', 'url': 'https://example.test/a.png'}]},
                        {'blocks': [{'type': 'divider'}]}, {'blocks': [{'type': 'heading', 'size': 7, 'text': 'x'}]}, {'blocks': [{'type': 'heading', 'size': '2', 'text': 'x'}]},
                        {'blocks': [{'type': 'heading', 'text': 'x'}]}, {'blocks': [{'type': 'list', 'items': []}]},
                        {'blocks': [{'type': 'list', 'items': [{'blocks': [], 'has_checkbox': True}]}]},
                        {'blocks': [{'type': 'details', 'summary': 'x', 'blocks': [{'type': 'paragraph', 'text': 'y'}], 'is_open': True}]},
                        paragraph(7), paragraph([]), paragraph({'type': 'underline', 'text': 'x'}), paragraph({'type': 'bold', 'text': 'x', 'url': 'https://example.test/'}),
                        paragraph({'type': 'text_mention', 'text': 'Ali', 'user': {'id': 1}}), paragraph({'type': 'button', 'text': 'Go'}),
                        paragraph({'type': 'mention', 'text': '@someone_else', 'username': 'ali_fixture'}), paragraph({'type': 'mention', 'text': '@a b', 'username': 'a b'}),
                        link('Read this', 'https://example.test/a'), link('example.test/b', 'https://example.test/a'), link('evil.test', 'https://example.test/'),
                        link('example.test/a', 'tg://user?id=1'), link('example.test/a', 'javascript:alert(1)'), link('…/a', 'https://example.test/a'),
                        link('example.test…a', 'https://example.test/a'), link('example.test/…/x', 'https://example.test/a/b/c'),
                        link('example.test…/x', 'https://example.test.evil.test/x'), link('exam…', 'https://example.test/abc'),
                        link('example.test/a', 'https://example.test/a b'), link('примеры', 'https://xn--e1afmkfd.test/'),
                        {'blocks': [{'type': 'paragraph', 'text': 'x'}] * 501}, paragraph('x' * 32769),
                        {'blocks': [{'type': 'list', 'items': [{'blocks': [{'type': 'paragraph', 'text': 'x'}]}] * 250}]}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status({'id': 'b' * 64, 'chat_id': GROUP, 'rich': bad, 'message_id': 501})
            deep = 'x'
            for _ in range(16): deep = {'type': 'bold', 'text': deep}
            with self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                status_rich(paragraph(deep))
            self.assertEqual(len(service.bot.calls), calls)
            # A link shows its own address as storage shows it, whole or shortened; Telegram's own limits are reached, not passed.
            self.assertGreaterEqual(len(LINKS), 10)
            for url, label in LINKS:
                self.assertEqual(link_label(url), label, url)
                self.assertTrue(shows_itself(label, url), url)
                rich = link(label, url)
                self.assertIs(status_rich(rich), rich, url)
            for url in ('https://', 'https:///', 'ftp://example.test/', 'https://example.test/' + 'a' * 2000, None):
                self.assertIsNone(link_label(url), url)
            self.assertTrue(status_rich({'blocks': [{'type': 'paragraph', 'text': 'x'}] * 500}))
            self.assertTrue(status_rich(paragraph('x' * 32768)))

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
                    await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': RICH, 'button': bad})
            for bad in ({'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': True, 'button': BUTTON}, {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'extra': 1}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status(bad)
            # A bot whose name is not known yet has no link of its own.
            for identity in (None, {'bot_id': '1'}, {'bot_id': '1', 'username': 'x/../y'}):
                service.identity = identity
                with self.subTest(identity=identity), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': RICH, 'button': BUTTON})
            self.assertEqual(service.bot.calls, [])
            self.assertEqual(status_button(BUTTON, BOT_NAME).to_dict(), KEYBOARD)
            self.assertIsNone(status_button(None, None))

    async def test_a_new_message_whose_answer_never_came_is_unclear_and_never_sent_twice(self):
        with tempfile.TemporaryDirectory() as folder:
            service = self.service(Path(folder))
            service.bot.answers['sendRichMessage'] = [NetworkError('timed out')]
            body = {'id': ID, 'chat_id': GROUP, 'rich': RICH}
            self.assertEqual(await service.show_status(body), {'state': 'ambiguous'})
            self.assertEqual(await service.show_status(body), {'state': 'ambiguous'})
            self.assertEqual(self.methods(service), ['sendRichMessage'], 'the same id never sends again')
        # Telegram said no before anything was sent, or knows no rich message: that is known, kept by no receipt, and the
        # same id may ask again.
        cases = ((Forbidden('Forbidden: bot was kicked from the supergroup chat'), 'no_permission'),
                 (BadRequest('Bad Request: not enough rights to send text messages to the chat'), 'no_permission'),
                 (BadRequest('Bad Request: rich message is too long'), 'telegram_refused'),
                 (EndPointNotFound("Endpoint 'sendRichMessage' not found in Bot API"), 'telegram_refused'))
        for answer, code in cases:
            with self.subTest(str(answer)), tempfile.TemporaryDirectory() as folder:
                service = self.service(Path(folder))
                service.bot.answers['sendRichMessage'] = [answer]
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
                await service.show_status({'id': ID, 'chat_id': STRANGER, 'rich': RICH})
            for bad in ({'id': ID, 'chat_id': OWNER, 'rich': RICH}, {'id': ID, 'chat_id': GROUP}, {'id': ID, 'chat_id': GROUP, 'text': 'Studio launch'},
                        {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'text': 'Studio launch'}, {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'entities': []},
                        {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': '77'}, {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': 0},
                        {'id': ID, 'chat_id': GROUP, 'rich': RICH, 'message_id': True}, {'id': ID, 'chat_id': GROUP, 'remove': True},
                        {'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': 'yes'}, {'id': ID, 'chat_id': GROUP, 'message_id': 77, 'remove': True, 'rich': RICH},
                        {'id': 'A' * 64, 'chat_id': GROUP, 'rich': RICH}, {'chat_id': GROUP, 'rich': RICH}):
                with self.subTest(bad), self.assertRaisesRegex(ValueError, 'invalid_status_message'):
                    await service.show_status(bad)
            self.assertEqual(service.bot.calls, [])
            service.status = 'starting'
            self.assertEqual(await service.show_status({'id': ID, 'chat_id': GROUP, 'rich': RICH}),
                             {'state': 'not_started', 'error_code': 'telegram_not_connected'})

    def test_the_check_admits_only_that_message_in_that_chat(self):
        message = {'chat_id': int(GROUP), 'rich_message': RICH}
        sending = dict(message, disable_notification=True)
        check = status_check(GROUP, RICH, {'message_id': None})
        check('sendRichMessage', sending)
        refused = [('sendRichMessage', {**sending, 'chat_id': int(STRANGER)}), ('sendRichMessage', {**sending, 'rich_message': OTHER}),
                   ('sendRichMessage', {**sending, 'message_thread_id': 7}), ('sendRichMessage', {**sending, 'reply_markup': {'inline_keyboard': []}}),
                   ('sendRichMessage', {**sending, 'reply_parameters': {'message_id': 3}}), ('sendRichMessage', {**sending, 'text': 'Studio launch'}),
                   ('sendRichMessage', {**sending, 'ephemeral_message_parameters': {'receiver_user_id': 1}}),
                   ('sendRichMessage', {**sending, 'business_connection_id': 'x'}), ('sendRichMessage', {**sending, 'direct_messages_topic_id': 3}),
                   ('sendMessage', {'chat_id': int(GROUP), 'text': 'Studio launch'}),
                   # Before the message exists, nothing can be edited, pinned or deleted.
                   edit(77), ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77}), ('deleteMessage', {'chat_id': int(GROUP), 'message_id': 77}),
                   ('unpinChatMessage', {'chat_id': int(GROUP)}), ('leaveChat', {'chat_id': int(GROUP)})]
        for method, parameters in refused:
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                check(method, parameters)
        known = status_check(GROUP, RICH, {'message_id': 77})
        for method in ('pinChatMessage', 'unpinChatMessage', 'deleteMessage'):
            known(method, {'chat_id': int(GROUP), 'message_id': 77})
        known(*edit(77))
        for method, parameters in (edit(78), edit(77, OTHER), edit(77, text='Studio launch'), edit(77, entities=[{'type': 'bold', 'offset': 0, 'length': 3}]),
                                   edit(77, parse_mode='HTML'), ('editMessageText', {'chat_id': int(GROUP), 'message_id': 77, 'text': 'Studio launch'}),
                                   ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 78}), ('deleteMessage', {'chat_id': int(STRANGER), 'message_id': 77})):
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                known(method, parameters)
        # The plain message a new one replaces may be deleted or unpinned, and nothing more.
        replacing = status_check(GROUP, RICH, {'message_id': 501}, None, 77)
        for method in ('deleteMessage', 'unpinChatMessage'):
            replacing(method, {'chat_id': int(GROUP), 'message_id': 77})
        for method, parameters in (('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77}), edit(77)):
            with self.subTest(method=method), self.assertRaises(Held):
                replacing(method, parameters)
        # With a button, the message and its edits carry exactly that button; pinning and deleting carry none.
        with_button = status_check(GROUP, RICH, {'message_id': 77}, status_button(BUTTON, BOT_NAME))
        with_button('sendRichMessage', {**sending, 'reply_markup': KEYBOARD})
        with_button(*edit(77, reply_markup=KEYBOARD))
        with_button('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77})
        other = {'inline_keyboard': [[{'text': 'Open', 'url': 'https://example.test/'}]]}
        for method, parameters in (('sendRichMessage', sending), ('sendRichMessage', {**sending, 'reply_markup': other}), edit(77), edit(77, reply_markup=other),
                                   ('pinChatMessage', {'chat_id': int(GROUP), 'message_id': 77, 'reply_markup': KEYBOARD})):
            with self.subTest(method=method, parameters=parameters), self.assertRaises(Held):
                with_button(method, parameters)
        with self.assertRaises(Held):
            known(*edit(77, reply_markup=KEYBOARD))
        # A removal admits no content at all.
        gone = status_check(GROUP, None, {'message_id': 77})
        gone('deleteMessage', {'chat_id': int(GROUP), 'message_id': 77})
        for method, parameters in (('sendRichMessage', {'chat_id': int(GROUP), 'rich_message': None}), edit(77, None)):
            with self.subTest(method=method), self.assertRaises(Held):
                gone(method, parameters)


if __name__ == '__main__':
    unittest.main()
