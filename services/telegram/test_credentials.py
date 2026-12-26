"""#credential (ADR-0520): the secret goes to the vault, the message is still never kept. Made-up values only."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from .capture import Capture, instrument_request
from .credentials import credential_of, found

TAGS = ('OTR', 'OFR', 'credential')
CHAT, SENDER = {'id': -20, 'type': 'supergroup'}, {'id': 7, 'is_bot': False, 'first_name': 'Sample'}


def message(text, **extra):
    return {'message_id': 30, 'date': 1700000000, 'chat': CHAT, 'from': SENDER, 'text': text, **extra}


class Request:
    def __init__(self, response): self.response = response

    async def do_request(self, *args, **kwargs): return self.response


class CredentialTests(unittest.TestCase):
    def test_the_value_is_what_the_rules_find_else_what_follows_its_name_else_the_one_word(self):
        key = 'ghp_' + 'Ab3' * 12
        self.assertEqual(found(f'#credential github token {key}'), ([key], 'github token'))
        self.assertEqual(found('wifi password=Tulip-Harbor-58 #credential'), (['Tulip-Harbor-58'], 'wifi password'))
        self.assertEqual(found('#credential wifi at home: Tulip Harbor'), (['Tulip Harbor'], 'wifi at home'))
        self.assertEqual(found('#credential Tulip-Harbor-58'), (['Tulip-Harbor-58'], None))
        self.assertEqual(found('#credential the one for the shop'), ([], None), 'no guess when nothing tells the secret')
        self.assertEqual(found('#Credential رمز عبور: Tulip-Harbor-58'), (['Tulip-Harbor-58'], 'رمز عبور'))

    def test_only_a_new_message_with_words_beside_the_tag_saves_a_secret(self):
        self.assertEqual(credential_of(message('#credential pin: 482913'), TAGS), ('-20', '7', None, '#credential pin: 482913'))
        self.assertEqual(credential_of(message('#credential pin: 482913', is_topic_message=True, message_thread_id=4), TAGS)[2], 4)
        self.assertIsNone(credential_of(message('#credential', reply_to_message={'message_id': 3}), TAGS), 'a removal ask')
        self.assertIsNone(credential_of(message('#otr pin: 482913'), TAGS))
        self.assertIsNone(credential_of(message('#credential pin: 482913'), ('OTR',)), 'the owner took the tag off the list')
        self.assertIsNone(credential_of({**message('#credential pin: 482913'), 'chat': {'id': -1001, 'type': 'channel'}}, TAGS))
        self.assertIsNone(credential_of({**message('#credential pin: 482913'), 'from': {'id': 9, 'is_bot': True}}, TAGS))
        self.assertEqual(credential_of({'message_id': 30, 'chat': CHAT, 'from': SENDER, 'caption': 'card #credential cvc: 8274'}, TAGS)[3],
                         'card #credential cvc: 8274')


class CaptureCredentialTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_message_is_dropped_as_before_and_its_words_reach_only_the_saver(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch.dict('os.environ', {'NOCHEH_OFF_RECORD_TAGS': 'OTR,credential'}): capture = Capture(Path(folder), 'testbot')
            seen = []
            capture.on_credential = seen.append
            new = {'update_id': 11, 'message': message('#credential pin: 482913')}
            edit = {'update_id': 12, 'edited_message': {**message('#credential pin: 771205'), 'message_id': 29}}
            raw = json.dumps({'ok': True, 'result': [new, edit]}).encode()
            status, returned = await instrument_request(Request((200, raw)), capture, polling=True).do_request(
                url='https://api.telegram.org/botredacted/getUpdates')
            self.assertEqual(json.loads(returned)['result'], [{'update_id': 11}, {'update_id': 12}])
            stored = b''.join(path.read_bytes() for path in Path(folder).rglob('*.json'))
            self.assertNotIn(b'482913', stored)
            self.assertNotIn(b'771205', stored)
            self.assertEqual(seen, [('-20', '7', None, 30, '#credential pin: 482913')], 'an edit only removes, as before')
            await capture.sends.settle()


class ReplyTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_reply_answers_no_message_and_goes_once(self):
        from .gateway import TelegramService
        sent = []

        class Bot:
            async def send_message(self, chat, text, **options):
                sent.append((chat, text, options))

        with tempfile.TemporaryDirectory() as folder:
            service = TelegramService.__new__(TelegramService)
            service.receipts, service.action_lock, service.bot, service.status = Path(folder), asyncio.Lock(), Bot(), 'connected'
            for _ in range(2): await service.send_credential('-20', None, 30, '🔑 Saved as <pass_k3f9qa>: pin')
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][:2], (-20, '🔑 Saved as <pass_k3f9qa>: pin'))
        self.assertNotIn('reply_to_message_id', sent[0][2])
        self.assertNotIn('reply_parameters', sent[0][2])


if __name__ == '__main__':
    unittest.main()
