"""Removes, once, what was saved before a hashtag kept it off the record (ADR-0457).

The live door and the importer leave out what holds one of the owner's hashtags (ADR-0404, ADR-0455). Messages saved
before a hashtag was on the list are found here by the same rules, counted, and removed for good only with the code that
the count printed. Nothing printed holds a message's words.
"""
import json
import shutil
import tempfile
import urllib.parse
from pathlib import Path

from services.off_record import tag_key
from services.telegram.capture import EDIT_KINDS, MESSAGE_KINDS, asks_to_remove, is_carried, left_out
from tools.operations.archive.archive import digest, off_record_messages
from tools.operations.archive.import_job import file_digest, keep_export, split_off_record

# What an import job's folder holds of its export (src/management.ts releaseUpload).
UPLOADED = ('upload', 'unpacked', 'export.json', 'records.jsonl', 'records.jsonl.partial')


def archived(api):
    """Every message, import and update of the archive, a page at a time; the poll batches repeat them."""
    after = ''
    while True:
        page = api.call('/v1/exports/sources?' + urllib.parse.urlencode({'after': after, 'limit': 50}))
        for record in page['records']:
            if record['event']['kind'] != 'telegram_wire': yield record
        if not page['next']: return
        after = page['next']


def carried(value, marked):
    """The marked messages that an update or a message carries inside it, at any depth: a reply's, a pin's or a notice's,
    and the one that a marked quote is taken from."""
    if isinstance(value, list):
        for item in value: yield from carried(item, marked)
    if not isinstance(value, dict): return
    quoted = isinstance(value.get('quote'), dict) and marked(value['quote'])
    for key, item in value.items():
        if is_carried(key, item) and (marked(item) or quoted and key in ('reply_to_message', 'external_reply')): yield item
        yield from carried(item, marked)


def scan(api, tags):
    """Reads the whole archive and returns what is marked: `events`, one archived event of each message, by its newest
    version; `places`, by chat and id, the messages that a reply of nothing but a hashtag asks to remove, with who sent
    it and, when another saved message carries one, who wrote it, and the marked ones that another message carries; `imports`, every import's own record; and how many carried ones say no
    chat or id, so nothing can name them."""
    marked = lambda message: left_out(message, tags)
    live, albums, chats, imports, places, inside, unnamed, events = {}, {}, {}, [], set(), {}, 0, []
    for record in archived(api):
        event, kind = record['event'], record['event']['kind']
        payload = event['payload'] if isinstance(event['payload'], dict) else {}
        if kind == 'import_manifest': imports.append(record)
        elif kind.startswith('telegram_desktop_') and isinstance(payload.get('message'), dict):
            message, chat = payload['message'], payload.get('chat') or {}
            versions = chats.setdefault((str(chat.get('type')), str(chat.get('id'))), {})
            order = int(message.get('edited_unixtime') or message.get('date_unixtime') or 0), record['received_at']
            newest = versions.get(message.get('id'))
            # A chat imported twice, once as its live chat and once on its own, has two records of one message.
            saved = [*(newest[1] if newest else []), record['id']]
            versions[message.get('id')] = (order, saved, message) if newest is None or newest[0] < order else (newest[0], saved, newest[2])
        elif kind in ('telegram_update', 'telegram_delivered_message'):
            for item in carried(payload, marked):
                chat, message_id = (item.get('chat') or {}).get('id'), item.get('message_id')
                if type(chat) is int and type(message_id) is int: places.add((str(chat), str(message_id)))
                else: unnamed += 1
            for item in carried(payload, lambda message: True):
                inside.setdefault((str((item.get('chat') or {}).get('id')), item.get('message_id')), set()).add(record['id'])
            # Nocheh's own messages are not judged by their words: some explain the hashtags.
            if kind == 'telegram_delivered_message': continue
            field = next((name for name in MESSAGE_KINDS if isinstance(payload.get(name), dict)), None)
            message = payload.get(field)
            if message is None:
                if isinstance(payload.get('poll'), dict) and marked({'poll': payload['poll']}): events.append(record['id'])
                continue
            chat, message_id = str((message.get('chat') or {}).get('id')), message.get('message_id')
            order = message.get('edit_date') or message.get('date') or 0, payload.get('update_id') or 0
            if (chat, message_id) in live and live[chat, message_id]['order'] > order: continue
            asked = asks_to_remove(message, tags) if field not in EDIT_KINDS else None
            live[chat, message_id] = {'order': order, 'event': record['id'], 'marked': marked(message), 'album': message.get('media_group_id'),
                                      'asked': asked and (asked[0]['message_id'], asked[0].get('media_group_id'), asked[1], (asked[0].get('from') or {}).get('id'))}
    for (chat, message_id), message in live.items():
        if message['album']: albums.setdefault((chat, message['album']), []).append(message_id)
    taken = {(chat, message['album']) for (chat, _), message in live.items() if message['marked'] and message['album']}
    for (chat, message_id), message in live.items():
        if message['marked'] or (chat, message['album']) in taken: events.append(message['event'])
        if message['asked']:
            target, album, sender, writer = message['asked']
            places |= {(chat, str(one), str(sender)) for one in albums.get((chat, album), []) if one != target}
            elsewhere = type(writer) is int and inside.get((chat, target), set()) - {message['event']}
            places.add((chat, str(target), str(sender), str(writer)) if elsewhere else (chat, str(target), str(sender)))
    for versions in chats.values():
        messages = [versions[key] for key in sorted(versions, key=lambda key: key if type(key) is int else 0)]
        events += [one for index in off_record_messages([message for _, _, message in messages], tags) for one in messages[index][1]]
    return {'events': sorted(events), 'imports': imports, 'unnamed': unnamed,
            'places': [dict(zip(('chat', 'id', 'by', 'from'), place)) for place in sorted(places)]}


def cut_export(api, record, tags, gone, directory):
    """An import's kept export without what is marked or removed, saved in `directory`; None when it holds none of it."""
    parts = sorted((part for part in record['artifacts'] if part['kind'] == 'telegram_export'), key=lambda part: part['metadata'].get('part', 1))
    if not parts or any(part['state'] != 'ready' for part in parts): return None
    document = json.loads(b''.join(api.call(f"/v1/original-files/{part['id']}/bytes", binary=True) for part in parts))
    if not split_off_record(document, tags, gone): return None
    file = directory / f"{record['id']}.json"; file.touch(mode=0o600)
    # As an import writes its own (import_job.prepared_records), so the same export imported again is the same import.
    file.write_text(json.dumps(document, ensure_ascii=False, indent=1))
    chats = document['chats']['list'] if isinstance(document.get('chats'), dict) else [document]
    return file, sum(len(chat['messages']) for chat in chats)


def old_uploads(state, tags):
    """The import jobs that still hold an upload which was not checked with these hashtags: it may hold what they leave out."""
    found = []
    for path in sorted((state / 'admin/jobs').glob('*/job.json')):
        try: job = json.loads(path.read_text())
        except (OSError, ValueError): continue
        checked = (job.get('preview') or {}).get('off_record_tags')
        if job.get('kind') != 'import' or not any((path.parent / name).exists() for name in UPLOADED): continue
        if checked is None or {tag_key(tag) for tag in checked} != {tag_key(tag) for tag in tags}: found.append((path, job))
    return found


def clean_up(api, state, tags, code=None):
    """Counts what is saved with one of the hashtags; with the `code` of that count, removes exactly that."""
    found = scan(api, tags)
    ask = lambda events, **more: api.call('/v1/off-record/remove', {'apply': False, 'events': events, 'places': found['places'], **more}, timeout=600)
    gone = set(ask(found['events'])['gone'])
    with tempfile.TemporaryDirectory(prefix='nocheh-off-record-') as folder:
        exports = [(record, *cut) for record in found['imports'] if (cut := cut_export(api, record, tags, gone, Path(folder)))]
        events = found['events'] + [record['id'] for record, _, _ in exports]
        # One whose upload stopped partway cannot be read, so it is only named.
        stored = [{part['state'] == 'ready' for part in record['artifacts'] if part['kind'] == 'telegram_export'} for record in found['imports']]
        uploads = old_uploads(state, tags)
        answer = ask(events)
        # The code names the uploads too, so nothing is deleted that was not counted.
        listed = digest(json.dumps([answer['code'], [str(path) for path, _ in uploads]]))[:12] if answer['code'] or uploads else None
        if code is not None:
            if answer['importing']: raise SystemExit('An import is running. Try again when it has finished.')
            if code != listed: raise SystemExit('What is marked has changed since that count, so this try removed nothing. Count again; what an earlier try took shows as waiting.')
            for record, file, messages in exports:
                payload, sha256 = record['event']['payload'], file_digest(file)
                keep_export(api, file, sha256, {'sha256': payload['export_sha256'], 'mapping': payload['scope_map'],
                                                'kept_sha256': sha256, 'messages': messages}, messages)
            if answer['code']: ask(events, apply=True, code=answer['code'])
            for path, job in uploads:
                for name in UPLOADED:
                    target = path.parent / name
                    shutil.rmtree(target) if target.is_dir() else target.unlink(missing_ok=True)
                # The dashboard then says that the hashtags changed and to upload the export again (ADR-0455).
                if job.get('state') != 'complete': path.write_text(json.dumps({**job, 'state': 'failed', 'error': 'off_record_tags_differ'}))
    return {'hashtags': list(tags), **{key: answer[key] for key in ('messages', 'only_inside_others', 'replies', 'exports', 'tasks', 'brought_back', 'waiting')},
            'uploads': len(uploads), 'unnamed': found['unnamed'], 'exports_unread': stored.count({True, False}), 'removed': code is not None, 'code': None if code else listed}
