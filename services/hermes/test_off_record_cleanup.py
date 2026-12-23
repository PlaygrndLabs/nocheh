import base64
import json
import tempfile
import unittest
from pathlib import Path
from tools.operations.archive.archive import canonical, desktop_objects, desktop_records, digest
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

    def test_a_list_of_ids_takes_those_messages_alone_with_every_copy(self):
        # A basic group: the bot's numbers are others than the export's, and only the sender, second and words tell a copy.
        group = {'id': -9, 'type': 'group'}; sent = {'date_unixtime': '1700000001', 'from_id': 'user7'}
        document = {'id': 9, 'type': 'private_group', 'messages': [
            {'id': 501, 'type': 'message', 'text': ['the key ', {'type': 'code', 'text': 'k-1'}], **sent}, {'id': 502, 'type': 'message', 'text': 'lunch', **sent},
            {'id': 503, 'type': 'message', 'text': 'old #OTR', **sent}, {'id': 504, 'type': 'message', 'text': 'the key k-1', **sent, 'from_id': 'user8'}]}
        api, items, manifest = imported(document, {'9': '-9'})
        same = {'message_id': 31, 'date': 1700000001, 'chat': group, 'from': {'id': 7}, 'text': 'the key  k-1'}
        live = record('telegram_update', {'update_id': 1, 'message': same})
        answer = record('telegram_update', {'update_id': 2, 'message': {'message_id': 32, 'date': 1700000500, 'chat': group, 'from': {'id': 8}, 'text': 'ok', 'reply_to_message': same}})
        api.records += [live, answer]; before = json.dumps(api.records)
        counted = clean_up(api, self.state, TAGS, chosen=[items[0]['id'], items[0]['id']])
        self.assertEqual((counted['listed'], 'hashtags' in counted, counted['removed'], json.dumps(api.records)), (1, False, False, before))
        self.assertEqual(sorted(api.asked[-1]['events']), sorted([items[0]['id'], live['id'], manifest['id']]))
        self.assertEqual(api.asked[-1]['places'], [{'chat': '-9', 'id': '31'}], 'the answer that carries it names it by its place')
        # The code is the list's own: another list has another.
        with self.assertRaisesRegex(SystemExit, 'changed since'): clean_up(api, self.state, TAGS, counted['code'], chosen=[items[1]['id']])
        # An upload may hold them whatever hashtags it was checked with.
        folder = self.job('new', preview={'off_record_tags': list(TAGS)})
        with self.assertRaisesRegex(SystemExit, 'changed since'): clean_up(api, self.state, TAGS, counted['code'], chosen=[items[0]['id']])
        code = clean_up(api, self.state, TAGS, chosen=[items[0]['id']])['code']
        self.assertTrue(clean_up(api, self.state, TAGS, code, chosen=[items[0]['id']])['removed'])
        self.assertFalse((folder / 'upload').exists())
        kept = json.loads(api.files[api.records[-1]['artifacts'][0]['id']])
        self.assertEqual([message['id'] for message in kept['messages']], [502, 503, 504])

    def test_a_list_takes_nothing_that_only_looks_the_same(self):
        said = {'type': 'message', 'text': 'the key k-1', 'from_id': 'user7', 'date_unixtime': '1700000001'}
        # One text sent to two chats at once, in chats with numbers of their own and in chats that share them.
        for kind, scope in (('private_group', '-{}'), ('private_supergroup', '-100{}')):
            chats = [{'id': chat, 'type': kind, 'messages': [{'id': chat * 100, **said}]} for chat in (5, 6)]
            api, items, _ = imported({'chats': {'list': chats}}, {str(chat): scope.format(chat) for chat in (5, 6)})
            clean_up(api, self.state, TAGS, chosen=[items[0]['id']])
            self.assertEqual([item['id'] in api.asked[-1]['events'] for item in items], [True, False])
            self.assertEqual(clean_up(api, self.state, TAGS, chosen=[item['id'] for item in items])['listed'], 2)
        # The same with both chats imported into one, as several private chats are into the owner's.
        for kind in ('private_group', 'personal_chat'):
            api, items, _ = imported({'chats': {'list': [{'id': chat, 'type': kind, 'messages': [{'id': chat * 100, **said}]} for chat in (5, 6)]}}, {'5': '7', '6': '7'})
            clean_up(api, self.state, TAGS, chosen=[items[0]['id']])
            self.assertEqual([item['id'] in api.asked[-1]['events'] for item in items], [True, False])
        # Another account's export has another message under the number: its copy is kept as the message it is (ADR-0464).
        _, items, _ = imported({'id': 9, 'type': 'private_group', 'messages': [{'id': 501, **said}, {'id': 620, **said, 'text': 'lunch', 'date_unixtime': '1700000900'}]}, {'9': '-9'})
        _, (other,), _ = imported({'id': 9, 'type': 'private_group', 'messages': [{'id': 501, **said, 'text': 'lunch', 'date_unixtime': '1700000900', 'file': 'a.txt'}]}, {'9': '-9'})
        other['event'] = {**other['event'], 'source': {'object': {'platform': 'telegram', 'namespace': canonical(['desktop', 'private_group', '9']), 'kind': 'message', 'external_id': '620'}}}
        for listed, taken in ((items[0], [True, False, False]), (items[1], [False, True, True])):
            api = FakeArchive(*items, other); clean_up(api, self.state, TAGS, chosen=[listed['id']])
            self.assertEqual([item['id'] in api.asked[-1]['events'] for item in (*items, other)], taken)
        # An old export gives only a local time, which tells nothing apart.
        api, items, _ = imported({'id': 9, 'type': 'private_group', 'messages': [
            {'id': number, 'type': 'message', 'text': '1234', 'from_id': 'user7', 'date': f'2021-0{number}-01T10:00:00'} for number in (1, 3)]}, {'9': '-9'})
        clean_up(api, self.state, TAGS, chosen=[items[0]['id']])
        self.assertEqual([item['id'] in api.asked[-1]['events'] for item in items], [True, False])

    def test_a_listed_message_that_came_live_goes_with_every_other_form_of_it(self):
        group = {'id': -9, 'type': 'group'}; sent = {'date_unixtime': '1700000031', 'from_id': 'user7'}
        def exported(*messages): return {'id': 9, 'type': 'private_group', 'messages': [{'type': 'message', **sent, **message} for message in messages]}
        # The import that brought its export kept no copy beside the live one, only the export itself.
        api, items, manifest = imported(exported({'id': 501, 'text': 'the key k-1'}, {'id': 502, 'text': 'lunch'}), {'9': '-9'})
        live = update(31, 'the key k-1', chat=group); api.records = [live, *items[1:], manifest]
        code = clean_up(api, self.state, TAGS, chosen=[live['id']])['code']
        self.assertEqual(sorted(api.asked[-1]['events']), sorted([live['id'], manifest['id']]))
        clean_up(api, self.state, TAGS, code, chosen=[live['id']])
        self.assertEqual([message['id'] for message in json.loads(api.files[api.records[-1]['artifacts'][0]['id']])['messages']], [502])
        # Edited before it was exported again: the listed first version leads to the second, and that one's words to the live edit.
        first, second = (imported(exported({'id': 501, 'text': text}), {'9': '-9'}) for text in ('the key k-1', 'the key k-12'))
        edit = update(31, 'the key k-12', 'edited_message', group); api = FakeArchive(*first[1], *second[1], edit)
        clean_up(api, self.state, TAGS, chosen=[first[1][0]['id']])
        self.assertEqual(sorted(api.asked[-1]['events']), sorted(item['id'] for item in api.records))
        # The first version is left only in an answer to it.
        answer = update(32, 'ok', chat=group, reply_to_message={'message_id': 31, 'date': 1700000031, 'chat': group, 'from': {'id': 7}, 'text': 'the key k-1'})
        api = FakeArchive(*first[1], edit, answer); clean_up(api, self.state, TAGS, chosen=[first[1][0]['id']])
        self.assertEqual(sorted(api.asked[-1]['events']), sorted([first[1][0]['id'], edit['id']]))
        # A to-do list, which the two write differently, in a chat the export gives no place to.
        listed = {'title': 'Codes', 'tasks': [{'id': 1, 'text': 'door 7788'}]}; live = update(31, chat=group, checklist=listed)
        for mapping in ({'9': '-9'}, {}, {'9': '-1005'}):
            api, items, _ = imported(exported({'id': 501, 'text': '', 'todo_list': {'title': 'Codes', 'answers': [{'id': 1, 'text': 'door 7788'}]}}), mapping)
            api.records.append(live); clean_up(api, self.state, TAGS, chosen=[items[0]['id']])
            self.assertIn(live['id'], api.asked[-1]['events'])
        # A picture without words, whose file came with an export and is kept as the live message's own (ADR-0464).
        _, (picture,), _ = imported(exported({'id': 501, 'text': '', 'photo': '(File not included)'}), {'9': '-9'}); live = update(31, chat=group, photo=[{'file_id': 'a'}])
        picture['event'] = {**picture['event'], 'source': {'object': {'platform': 'telegram', 'namespace': canonical(['bot-api', 'chat', '-9']), 'kind': 'message', 'external_id': '31'}}}
        api = FakeArchive(live, picture); clean_up(api, self.state, TAGS, chosen=[picture['id']])
        self.assertEqual(sorted(api.asked[-1]['events']), sorted([live['id'], picture['id']]))

    def test_a_list_that_names_no_saved_message_stops(self):
        api, items, manifest = imported({'id': 9, 'type': 'private_group', 'messages': [{'id': 1, 'type': 'message', 'text': 'key'}]}, {})
        for chosen in ([], ['x' * 64], ['key']):
            with self.assertRaisesRegex(SystemExit, 'one archived id'): clean_up(api, self.state, TAGS, chosen=chosen)
        for chosen in ([digest('nothing')], [items[0]['id'], manifest['id']]):
            with self.assertRaisesRegex(SystemExit, '1 of the listed ids'): clean_up(api, self.state, TAGS, chosen=chosen)
        api.purged = [digest('nothing')]
        self.assertEqual(clean_up(api, self.state, TAGS, chosen=[digest('nothing')])['messages'], 0, 'one that an earlier try took is no mistake')

    def test_an_export_that_says_a_removed_message_otherwise_is_cut_too(self):
        # Exported again with one more reaction, so its copy has another id; the message is known by its number.
        self.assertEqual(desktop_objects('private_supergroup', '5', {'id': 2}), {
            'eb6dad2919e3391a8bf61b23fe594c175c3028c4294ae993b88a4561cc143f51', 'e1aa0d826a68f4c1dde364f2a53b26d2e5438a6f7e0159228cb12851ddbe7f51'})
        api, _, _ = imported(self.document, {'5': '-1005'})
        for gone in desktop_objects('private_supergroup', '5', {'id': 3}):
            api.purged = [gone]; self.assertEqual(clean_up(api, self.state, ())['code'] is None, False)


if __name__ == '__main__': unittest.main()
