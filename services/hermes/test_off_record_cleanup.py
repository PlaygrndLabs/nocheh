import base64
import json
import tempfile
import unittest
from pathlib import Path
from tools.operations.archive.archive import canonical, desktop_records, digest
from tools.operations.archive.off_record_cleanup import clean_up, scan

TAGS = ('OTR', 'OFR', 'credential')
CHAT = {'id': -1005, 'type': 'supergroup'}


def update(number, text=None, kind='message', chat=CHAT, **more):
    message = {'message_id': number, 'date': 1700000000 + number, 'chat': chat, 'from': {'id': 7}, **({'text': text} if text else {}), **more}
    return record('telegram_update', {'update_id': 100 + number + 1000 * (kind != 'message'), kind: message})


def record(kind, payload, received='2026-01-01T00:00:00Z', artifacts=()):
    key = kind + canonical(payload)
    return {'id': digest(key), 'received_at': received, 'event': {'key': key, 'kind': kind, 'payload': payload}, 'artifacts': list(artifacts)}


class FakeArchive:
    """The routes the clean-up calls, over records kept here. It names every event asked for as one message."""
    def __init__(self, *records): self.records = list(records); self.files = {}; self.asked = []; self.importing = False; self.purged = []
    def call(self, path, body=None, binary=False, timeout=0):
        if path.startswith('/v1/exports/sources'):
            size = 2; at = next((n + 1 for n, item in enumerate(self.records) if 'after=' + item['id'] in path), 0)
            page = self.records[at:at + size]
            return {'records': page, 'next': page[-1]['id'] if len(page) == size else None}
        if path == '/v1/off-record/remove':
            self.asked.append(body)
            if body['apply'] and body['code'] != digest(canonical([body['events'], body['places']])): raise AssertionError('another list')
            count = len(body['events']) + len(body['places'])
            return {'code': digest(canonical([body['events'], body['places']])) if count else None, 'importing': self.importing, 'messages': count,
                    'only_inside_others': 0, 'replies': 0, 'exports': 0, 'tasks': 0, 'brought_back': 0, 'waiting': 0, 'gone': [*body['events'], *self.purged]}
        if path == '/v1/import':
            event = body['event']; self.records.append({'id': digest(event['key']), 'received_at': 'now', 'event': event, 'artifacts': body['artifacts']}); return {}
        kind, artifact = path.split('/')[2:4]
        if kind == 'original-files': return self.files[artifact]
        self.files[artifact] = base64.b64decode(body['bytes_base64'])
        for item in self.records:
            for file in item['artifacts']:
                if file['id'] == artifact: file['state'] = 'ready'
        return {}


def imported(document, mapping):
    """What an import before the hashtags kept: each message, and the whole export in two parts."""
    items = [{'id': digest(item['event']['key']), 'received_at': 'r', 'event': item['event'], 'artifacts': []}
             for item, _ in desktop_records(document, Path('/nowhere'), scope_map=mapping, tags=())]
    data = json.dumps(document, ensure_ascii=False).encode(); half = len(data) // 2
    parts = [{'id': digest(f'part{n}'), 'kind': 'telegram_export', 'state': 'ready', 'metadata': {'part': n + 1, 'parts': 2}} for n in (0, 1)]
    manifest = record('import_manifest', {'export_sha256': 'a' * 64, 'scope_map': mapping, 'messages': len(items)}, artifacts=reversed(parts))
    api = FakeArchive(*items, manifest); api.files = {parts[0]['id']: data[:half], parts[1]['id']: data[half:]}
    return api, items, manifest


class ScanTests(unittest.TestCase):
    def found(self, *records):
        found = scan(FakeArchive(*records), TAGS); names = {item['id']: n for n, item in enumerate(records)}
        return [names[event] for event in sorted(found['events'], key=names.get)], found['places'], found['unnamed']

    def test_a_live_message_is_judged_by_its_newest_version(self):
        self.assertEqual(self.found(update(1, 'the code #Credential'), update(2, 'hello'), update(3, '#credentials are fine')), ([0], [], 0))
        first, later = update(1, 'the code #OFR'), update(1, 'the code', 'edited_message', edit_date=1700009999)
        self.assertEqual(self.found(first, later), ([], [], 0))
        self.assertEqual(self.found(update(1, 'the code #OFR', 'edited_message', edit_date=1700009999), update(1, 'the code')), ([0], [], 0))

    def test_an_album_goes_whole_and_so_does_a_marked_poll_or_list(self):
        photo = {'photo': [{'file_id': 'x'}], 'media_group_id': 'a'}
        self.assertEqual(self.found(update(1, **photo), update(2, caption='#OTR', **photo), update(3, photo=[], media_group_id='b')), ([0, 1], [], 0))
        stopped = record('telegram_update', {'update_id': 9, 'poll': {'question': 'Which one #OTR', 'options': []}})
        self.assertEqual(self.found(stopped, update(4, poll={'question': 'a', 'options': [{'text': 'b #OFR'}]})), ([0, 1], [], 0))

    def test_a_reply_of_only_a_hashtag_names_what_it_answers_with_its_album_and_who_sent_it(self):
        photo = {'photo': [{'file_id': 'x'}], 'media_group_id': 'a'}
        target = {'message_id': 1, 'chat': CHAT, 'media_group_id': 'a'}
        asked = update(3, '#credential', reply_to_message=target)
        self.assertEqual(self.found(update(1, **photo), update(2, **photo), asked),
                         ([2], [{'chat': '-1005', 'id': '1', 'by': '7'}, {'chat': '-1005', 'id': '2', 'by': '7'}], 0))
        # One with other words asks for nothing.
        self.assertEqual(self.found(update(3, 'see #credential', reply_to_message=target)), ([0], [], 0))

    def test_a_marked_message_inside_another_is_named_by_its_place(self):
        inner = {'message_id': 9, 'chat': CHAT, 'text': 'the code #OTR'}; place = [{'chat': '-1005', 'id': '9'}]
        self.assertEqual(self.found(update(1, 'ok', reply_to_message=inner)), ([], place, 0))
        self.assertEqual(self.found(update(1, pinned_message=inner)), ([], place, 0))
        self.assertEqual(self.found(record('telegram_delivered_message', {'message': {'message_id': 2, 'chat': CHAT, 'text': 'use #OTR', 'reply_to_message': inner}})), ([], place, 0))
        # A quote holds its words even where the message beside it has none, and a reply from another chat may name neither.
        self.assertEqual(self.found(update(1, 'ok', external_reply={'message_id': 9, 'chat': CHAT}, quote={'text': 'code #OTR'})), ([], place, 0))
        self.assertEqual(self.found(update(1, 'ok', external_reply={'origin': {}}, quote={'text': 'code #OTR'})), ([], [], 1))
        self.assertEqual(self.found(record('telegram_update', {'message_reaction': {'message_id': 9, 'chat': CHAT}})), ([], [], 0))

    def test_an_imported_chat_is_judged_as_an_import_would_judge_it_now(self):
        messages = [{'id': 1, 'type': 'message', 'text': 'door code'}, {'id': 2, 'type': 'message', 'text': '#OFR', 'reply_to_message_id': 1},
                    {'id': 3, 'type': 'message', 'text': 'lunch'}, {'id': 4, 'type': 'message', 'text': 'key #credential', 'date_unixtime': '5'}]
        document = {'id': 42, 'type': 'private_group', 'messages': messages}
        _, items, _ = imported(document, {})
        self.assertEqual(self.found(*items), ([0, 1, 3], [], 0))
        # Exported again after the hashtag was edited away.
        _, again, _ = imported({**document, 'messages': [{**messages[3], 'text': 'key', 'edited_unixtime': '9'}]}, {})
        self.assertEqual(self.found(*items, *again), ([0, 1], [], 0))


class CleanUpTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(); self.addCleanup(folder.cleanup); self.state = Path(folder.name)
        self.document = {'chats': {'list': [{'id': 5, 'type': 'private_supergroup', 'messages': [
            {'id': 1, 'type': 'message', 'text': 'متن lunch'}, {'id': 2, 'type': 'message', 'text': 'the code #credential'}, {'id': 3, 'type': 'message', 'text': 'edited live since'}]}]},
            'left_chats': {'list': [{'id': 6, 'type': 'private_group', 'messages': [{'id': 1, 'type': 'message', 'text': 'old #OTR'}, {'id': 2, 'type': 'message', 'text': 'keep me'}]}]}}

    def job(self, name, **values):
        folder = self.state / 'admin/jobs' / name; (folder / 'upload').mkdir(parents=True); (folder / 'upload/result.json').write_text('{}')
        (folder / 'job.json').write_text(json.dumps({'kind': 'import', 'state': 'ready', **values})); return folder

    def test_a_count_changes_nothing_and_its_code_removes_exactly_that(self):
        api, items, manifest = imported(self.document, {'5': '-1005'}); api.records.insert(0, update(9, 'live #OFR')); before = json.dumps(api.records)
        # A message removed since the import, by an edit, is cut out of the kept export too.
        api.purged = [items[2]['id']]
        old, new = self.job('old', preview={'off_record_tags': ['OTR']}), self.job('new', preview={'off_record_tags': ['otr', 'ofr', 'Credential']})
        counted = clean_up(api, self.state, TAGS)
        self.assertEqual((counted['messages'], counted['uploads'], counted['removed'], json.dumps(api.records)), (3, 1, False, before))
        self.assertTrue(old.joinpath('upload/result.json').exists())
        self.assertNotIn('code #', json.dumps(counted))
        self.assertFalse(any(body['apply'] for body in api.asked))

        with self.assertRaisesRegex(SystemExit, 'changed since'): clean_up(api, self.state, TAGS, 'another')
        api.importing = True
        with self.assertRaisesRegex(SystemExit, 'An import is running'): clean_up(api, self.state, TAGS, counted['code'])
        api.importing = False
        self.assertEqual(json.dumps(api.records), before)

        self.assertTrue(clean_up(api, self.state, TAGS, counted['code'])['removed'])
        self.assertEqual(sorted(api.asked[-1]['events']), sorted([api.records[0]['id'], items[1]['id'], manifest['id']]))
        kept = api.records[-1]
        self.assertEqual((kept['event']['kind'], kept['event']['payload']), ('import_manifest', {'export_sha256': 'a' * 64, 'scope_map': {'5': '-1005'}, 'messages': 1}))
        document = json.loads(api.files[kept['artifacts'][0]['id']])
        self.assertEqual([message['text'] for chat in (document['chats'], document['left_chats']) for message in chat['list'][0]['messages']], ['متن lunch', 'keep me'])
        self.assertEqual(sorted(path.name for path in old.iterdir()), ['job.json'])
        self.assertEqual(json.loads((old / 'job.json').read_text())['error'], 'off_record_tags_differ')
        self.assertTrue(new.joinpath('upload/result.json').exists())

        # A kept export whose upload stopped partway is named, not judged.
        half = record('import_manifest', {'export_sha256': 'b' * 64, 'scope_map': {}, 'messages': 1}, artifacts=[
            {'id': digest(f'half{n}'), 'kind': 'telegram_export', 'state': state, 'metadata': {'part': n + 1, 'parts': 2}} for n, state in enumerate(('ready', 'pending'))])
        api.records.append(half); self.assertEqual(clean_up(api, self.state, TAGS)['exports_unread'], 1); api.records.remove(half)

        # Once the archive has removed them, nothing is left to count.
        gone = {api.records[0]['id'], items[1]['id'], items[2]['id'], manifest['id']}
        api.records = [item for item in api.records if item['id'] not in gone]
        again = clean_up(api, self.state, TAGS)
        self.assertEqual((again['messages'], again['uploads'], again['code']), (0, 0, None))

    def test_a_message_marked_after_the_count_changes_the_code(self):
        api = FakeArchive(update(1, 'a #OTR')); code = clean_up(api, self.state, TAGS)['code']
        api.records.append(update(2, 'b #OTR'))
        with self.assertRaises(SystemExit): clean_up(api, self.state, TAGS, code)
        self.assertFalse(any(body['apply'] for body in api.asked))


if __name__ == '__main__': unittest.main()
