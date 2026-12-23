"""Bounded Telegram upload inspection and resumable imports using archive.py."""
import hashlib
import json
import os
import shutil
import stat
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from services.off_record import DEFAULT_TAGS
from tools.operations.archive.archive import API, MAX_FILE, desktop_records, desktop_key, gone_messages, media_path, off_record_messages, upload, send_bytes, digest, canonical, served_chats

# One export, uploaded or unpacked, holds at most this much (ADR-0352). Free disk space is checked as well.
MAX_TOTAL = 4 * 1024 ** 3
MAX_FILES = 10000
MAX_EXPORT = 128 * 1024 * 1024
# The original export is kept as parts under the per-file limit.
EXPORT_PART = 32 * 1024 * 1024
# Export media types Nocheh transcribes: voice messages, audio files and round videos, and the speech in videos.
RECORDINGS = {'voice_message', 'audio_file', 'video_message'}
VIDEOS = {'video_file'}
# Files whose read text gets a short summary when it is longer than 2,000 characters (ADR-0425): documents, and audio and
# video files; never a voice note or a round video, which are talk.
SUMMARIZED = {'file', 'audio', 'video', 'audio_file', 'video_file'}
# Export media types kept as originals only; other images are read.
UNREAD = {'sticker', 'animation', 'video_file'}
# Audio, video and pictures sent as plain files are read as what they are (ADR-0420, src/stores/reprocessing.ts readingKind).
AUDIO_NAMES = {'.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.flac', '.wma', '.amr', '.aif', '.aiff', '.caf', '.weba', '.mka'}
VIDEO_NAMES = {'.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv', '.3gp', '.mpg', '.mpeg', '.flv', '.mts', '.m2ts'}
IMAGE_NAMES = {'.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic', '.heif', '.avif'}


def reading_kind(artifact):
    """What an export's file is read as: its preview picture never; a plain file by its MIME type, else its name."""
    if str(artifact.get('source_ref', '')).startswith('desktop:thumbnail:'):
        return 'thumbnail'
    if artifact['kind'] != 'file':
        return artifact['kind']
    mime = str(artifact['metadata'].get('mime_type') or '').split(';')[0].strip().lower()
    name = PurePosixPath(str(artifact['metadata'].get('relative_path') or '')).suffix.lower()
    for kind, names in (('audio', AUDIO_NAMES), ('video', VIDEO_NAMES), ('image', IMAGE_NAMES)):
        if mime.startswith(kind + '/') or (not mime.startswith(('audio/', 'video/', 'image/')) and name in names):
            return kind
    return 'file'


def safe_name(name):
    path = PurePosixPath(name)
    if not name or '\\' in name or '\0' in name or path.is_absolute() or any(x in ('..', '.') for x in name.split('/')):
        raise ValueError('unsafe_upload_path')
    return path


def check_mapping(mapping, owner, api):
    """An exported chat may join only the owner's private chat (by the owner's Telegram ID) or a group Nocheh serves now,
    by any Telegram ID the group has had. The served groups come from the app (ADR-0253), read only when one is named."""
    if not isinstance(mapping, dict) or any(not isinstance(key, str) or not isinstance(value, str) for key, value in mapping.items()):
        raise ValueError('scope_mapping_denied')
    groups = {value for value in mapping.values() if not owner or value != owner}
    if groups and not groups <= set(served_chats(api).served_externals('telegram')): raise ValueError('scope_mapping_denied')


def check_room(directory, needed):
    """Refuses work that would leave the disk nearly full, by the line the health warning uses (ADR-0345), so an
    import never stops backups or the database for want of space (ADR-0352)."""
    from tools.operations.provider.problems import DISK_FREE_MINIMUM, DISK_FREE_SHARE
    disk = shutil.disk_usage(directory)
    if disk.free - needed < max(disk.total * DISK_FREE_SHARE, DISK_FREE_MINIMUM): raise ValueError('not_enough_disk_space')


def unpack(directory):
    """The export's folder, and the files of a ZIP left out because each is over the per-file limit (ADR-0352)."""
    root = directory / 'upload'
    zips = list(root.glob('*.zip'))
    if len(zips) > 1: raise ValueError('upload_one_zip')
    if not zips: return root, []
    target = directory / 'unpacked'
    # Re-extraction is deterministic and never mixes a prior partial extraction.
    if target.exists(): shutil.rmtree(target)
    target.mkdir(mode=0o700)
    with zipfile.ZipFile(zips[0]) as source:
        members = source.infolist(); seen = set(); size = 0; kept = []; left_out = []
        if len(members) > MAX_FILES: raise ValueError('too_many_files')
        # Every member is checked before any is written.
        for member in members:
            path = safe_name(member.filename.rstrip('/'))
            mode = member.external_attr >> 16
            if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR)):
                raise ValueError('unsafe_zip_member')
            if str(path) in seen: raise ValueError('duplicate_zip_member')
            seen.add(str(path))
            if path.suffix == '.json':
                if member.file_size > MAX_EXPORT: raise ValueError('upload_size_limit')
            elif member.file_size > MAX_FILE and not member.is_dir():
                left_out.append({'name': str(path), 'size': member.file_size}); continue
            size += member.file_size
            if size > MAX_TOTAL: raise ValueError('upload_size_limit')
            kept.append((member, path))
        # The unpacked files and, later, their copy in the archive.
        check_room(directory, 2 * size)
        for member, path in kept:
            limit = MAX_EXPORT if path.suffix == '.json' else MAX_FILE
            destination = target / path
            destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            if member.is_dir(): destination.mkdir(exist_ok=True, mode=0o700); continue
            with source.open(member) as incoming, destination.open('xb') as output:
                total = 0
                while chunk := incoming.read(1024 * 1024):
                    total += len(chunk)
                    if total > member.file_size or total > limit: raise ValueError('upload_size_limit')
                    output.write(chunk)
            destination.chmod(0o600)
    return target, left_out


def uploaded_left_out(directory):
    """The files the dashboard did not upload because each is over the per-file limit, as it listed them (ADR-0352)."""
    try: listed = json.loads((directory / 'job.json').read_text()).get('left_out') or []
    except (OSError, ValueError): return []
    if not isinstance(listed, list): return []
    return [{'name': str(safe_name(item['name'])), 'size': item['size']} for item in listed[:MAX_FILES]
            if isinstance(item, dict) and isinstance(item.get('name'), str) and type(item.get('size')) is int]


def exported_chats(document):
    """Every chat of an export that has messages, the ones the owner has left included."""
    lists = [document[key].get('list') for key in ('chats', 'left_chats') if isinstance(document.get(key), dict)]
    return [chat for chat in [document, *(chat for chats in lists if isinstance(chats, list) for chat in chats)]
            if isinstance(chat, dict) and isinstance(chat.get('messages'), list)]


def split_off_record(document, tags, gone=frozenset()):
    """Takes the messages off the record out of an export, chats the owner has left included, and returns how many
    there were: Nocheh keeps the export it imported, and nothing of such a message is ever kept (ADR-0455). `gone` holds
    the archive's ids of messages that were removed for good, or are about to be (ADR-0457, ADR-0469)."""
    taken = 0
    for chat in exported_chats(document):
        found = off_record_messages(chat['messages'], tags) | gone_messages(chat, gone)
        taken += len(found)
        chat['messages'] = [message for index, message in enumerate(chat['messages']) if index not in found]
    return taken


def inspect(directory, mapping=None, tags=DEFAULT_TAGS, gone=frozenset()):
    root, left_out = unpack(directory)
    left_out += uploaded_left_out(directory)
    candidates = list(root.rglob('result.json'))
    if not candidates:
        candidates = list(root.rglob('*.json'))
    if len(candidates) != 1: raise ValueError('select_one_telegram_export')
    file = candidates[0]
    if file.stat().st_size > MAX_EXPORT: raise ValueError('export_json_exceeds_128_mib')
    document = json.loads(file.read_text())
    if not isinstance(document, dict): raise ValueError('expected_telegram_desktop_json')
    chats = document.get('chats', {}).get('list') if isinstance(document.get('chats'), dict) else None
    chats = [document] if chats is None else chats
    if not isinstance(chats, list) or not chats: raise ValueError('empty_export')
    # Of what was removed for good, only what this export holds; the list stays the import's own, as the tags do.
    removed = sorted(digest(desktop_key(str(chat.get('type', 'unknown')), str(chat.get('id')), chat['messages'][index]))
                     for chat in exported_chats(document) for index in gone_messages(chat, gone))
    summaries = []
    # A file over the per-file limit is left out, whether it was never uploaded, never unpacked or is too big here.
    sizes = {(root / item['name']).resolve(): item['size'] for item in left_out}
    too_large = {}; stored = file.stat().st_size
    # Validate every record/path before committing anything to the archive.
    count = missing = supplied = characters = voices = seconds = videos = video_seconds = images = files = 0
    for record, uploads in desktop_records(document, file.parent, scope_map=mapping, tags=tags, gone=set(removed)):
        count += 1; supplied += len(uploads); characters += len(record['event']['text'] or '')
        length = record['event']['payload']['message'].get('duration_seconds')
        length = length if type(length) is int and 0 <= length < 10**6 else 0
        stored += sum(path.stat().st_size for _, path in uploads)
        for artifact in record['artifacts']:
            if artifact['state'] != 'failed': continue
            path = media_path(file.parent, artifact['metadata']['relative_path'])
            size = sizes.get(path) or (path.stat().st_size if path.is_file() else None)
            if size is None: missing += 1
            else: too_large[artifact['metadata']['relative_path']] = size
        kinds = [reading_kind(a) for a in record['artifacts'] if a['state'] == 'pending']
        if any(kind in RECORDINGS or kind == 'audio' for kind in kinds):
            voices += 1; seconds += length
        elif any(kind in VIDEOS or kind == 'video' for kind in kinds):
            videos += 1; video_seconds += length
        images += sum(kind in ('photo', 'image') for kind in kinds)
        files += sum(kind in SUMMARIZED for kind in kinds)
    # The tags this count was made with stay the import's own to its end, so every batch reads the same messages.
    whole = sum(len(chat['messages']) for chat in chats)
    cut = split_off_record(document, tags, set(removed)) > 0
    # The import copies the export and its files into the archive.
    check_room(directory, stored)
    for chat in chats:
        first, last = date_range(chat['messages'])
        summaries.append({'id': str(chat['id']), 'name': str(chat.get('name', 'Untitled chat')),
                          'messages': len(chat['messages']), 'type': str(chat.get('type', 'unknown')),
                          'topics': sum(isinstance(m, dict) and m.get('action') == 'topic_created' for m in chat['messages']),
                          'scope': (mapping or {}).get(str(chat['id']), f"desktop:{chat.get('type', 'unknown')}:{chat['id']}"),
                          'first_at': first, 'last_at': last})
    starts = [chat['first_at'] for chat in summaries if chat['first_at']]
    ends = [chat['last_at'] for chat in summaries if chat['last_at']]
    largest = sorted(too_large.items(), key=lambda item: (-item[1], item[0]))[:10]
    return {'file': str(file.relative_to(directory)), 'sha256': file_digest(file),
            'chats': summaries, 'messages': count, 'characters': characters, 'voice_notes': voices, 'voice_seconds': seconds,
            'videos': videos, 'video_seconds': video_seconds, 'image_files': images, 'summary_files': files,
            'missing_files': missing, 'supplied_files': supplied,
            # An export also holds the chats the owner has left. None of them is imported, but the kept export is cut there too.
            'off_record_messages': whole - sum(len(chat['messages']) for chat in chats), 'export_cut': cut, 'off_record_tags': list(tags),
            **({'removed': removed} if removed else {}),
            'too_large_files': len(too_large), 'too_large': [{'name': name, 'size': size} for name, size in largest],
            'first_at': min(starts, default=None), 'last_at': max(ends, default=None)}


def date_range(messages):
    """Earliest and latest message time as UTC ISO strings; undated messages are skipped."""
    times = []
    for message in messages:
        value = message.get('date_unixtime') if isinstance(message, dict) else None
        try: seconds = int(value)
        except (TypeError, ValueError): continue
        if 0 < seconds < 2**37: times.append(seconds)
    if not times: return None, None
    stamp = lambda seconds: datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace('+00:00', 'Z')
    return stamp(min(times)), stamp(max(times))


def file_digest(file):
    value = hashlib.sha256()
    with file.open('rb') as source:
        while chunk := source.read(1024 * 1024): value.update(chunk)
    return value.hexdigest()


def export_parts(file, batch_key, sha256):
    """The original export as one file, or as numbered parts when it is over the per-file limit."""
    size = file.stat().st_size; base = digest(batch_key); count = max(1, -(-size // EXPORT_PART))
    if count == 1:
        return [{'id': digest(base + ':original-export'), 'source_ref': 'original-export', 'metadata': {'sha256': sha256}, 'offset': 0, 'size': size}]
    return [{'id': digest(f'{base}:original-export:{n + 1}'), 'source_ref': f'original-export:{n + 1}',
             'metadata': {'sha256': sha256, 'part': n + 1, 'parts': count, 'offset': n * EXPORT_PART},
             'offset': n * EXPORT_PART, 'size': min(EXPORT_PART, size - n * EXPORT_PART)} for n in range(count)]


def keep_export(api, file, file_sha256, identity, messages, send=True):
    """Archives what an import was, and with `send` the export it keeps. `identity` is what makes two imports one."""
    batch_key = 'telegram-import:' + digest(canonical(identity)); sha256 = identity['sha256']
    event = {'version': 1, 'key': batch_key, 'bot_id': 'desktop-export', 'origin': 'import',
             'scope': 'import:' + sha256, 'kind': 'import_manifest', 'source_id': sha256,
             'revision': digest(batch_key), 'occurred_at': None, 'text': None,
             'payload': {'export_sha256': sha256, 'scope_map': identity['mapping'], 'messages': messages}}
    parts = export_parts(file, batch_key, file_sha256)
    api.call('/v1/import', {'event': event, 'artifacts': [{'id': part['id'], 'source_ref': part['source_ref'],
             'kind': 'telegram_export', 'state': 'pending', 'metadata': part['metadata']} for part in parts], 'derived': []})
    if not send: return
    with file.open('rb') as source:
        for part in parts:
            source.seek(part['offset']); send_bytes(api, part['id'], source.read(part['size']))


def prepared_records(directory, file, sha256, mapping, tags=DEFAULT_TAGS, gone=frozenset()):
    """Parse the export once into one line per message, so each batch reads only its lines. When it holds messages off
    the record, export.json is the same export without them, the one the archive keeps."""
    target = directory / 'records.jsonl'; status = file.stat()
    header = {'sha256': sha256, 'mapping': digest(canonical(mapping)), 'size': status.st_size, 'mtime_ns': status.st_mtime_ns}
    try:
        with target.open() as lines:
            if json.loads(lines.readline()) == header: return target
    except (OSError, ValueError): pass
    if file_digest(file) != sha256: raise ValueError('export_integrity_failed')
    document = json.loads(file.read_text()); partial = directory / 'records.jsonl.partial'
    with partial.open('w') as output:
        partial.chmod(0o600)
        output.write(json.dumps(header) + '\n')
        for record, uploads in desktop_records(document, file.parent, scope_map=mapping, tags=tags, gone=gone):
            output.write(json.dumps({'record': record, 'uploads': [[artifact_id, str(path.relative_to(file.parent.resolve()))] for artifact_id, path in uploads]}, ensure_ascii=False) + '\n')
    if split_off_record(document, tags, gone):
        kept = directory / 'export.json'; kept.touch(mode=0o600)
        kept.write_text(json.dumps(document, ensure_ascii=False, indent=1))
    os.replace(partial, target)
    return target


def records(path, root, after=0):
    with path.open() as lines:
        lines.readline()
        for index, line in enumerate(lines):
            if index < after: continue
            item = json.loads(line)
            yield index, item['record'], [(artifact_id, media_path(root, name)) for artifact_id, name in item['uploads']]


def run(directory, mapping, after=0, api=None, *, limit=None, duplicates=None, learning_after=0):
    if limit is not None and (type(limit) is not int or not 1 <= limit <= 100): raise ValueError('invalid_import_batch_limit')
    if type(after) is not int or after < 0 or type(learning_after) is not int or learning_after < 0: raise ValueError('invalid_import_checkpoint')
    # The immutable preview identifies the already-validated uploaded file.
    metadata = json.loads((directory / 'job.json').read_text())
    preview = metadata['preview']; file = directory / safe_name(preview['file'])
    duplicates = metadata.get('duplicates', 0) if duplicates is None else duplicates
    if type(duplicates) is not int or duplicates < 0: raise ValueError('invalid_import_checkpoint')
    if after > preview['messages'] or learning_after > preview['messages']: raise ValueError('invalid_import_checkpoint')
    lines = prepared_records(directory, file, preview['sha256'], mapping, preview.get('off_record_tags', ('OTR',)),
                             frozenset(preview.get('removed', ()))); api = api or API()
    # The archive keeps the export itself, or export.json when messages were taken out of it (split_off_record). Other
    # messages imported are another import, so the same file can come again after the owner changed the tags.
    kept = directory / 'export.json' if preview.get('export_cut') else file
    kept_sha256 = preview['sha256'] if kept == file else file_digest(kept)
    identity = {'sha256': preview['sha256'], 'mapping': mapping}
    # An import begun before the tags were a setting goes on under the key it began with.
    if 'off_record_tags' in preview: identity |= {'kept_sha256': kept_sha256, 'messages': preview['messages']}
    if after == 0 and file_digest(file) != preview['sha256']: raise ValueError('export_integrity_failed')
    # The first batch sends the kept export; a later batch runs only after an earlier one finished.
    keep_export(api, kept, kept_sha256, identity, preview['messages'], send=after == 0)
    completed = after
    for index, record, uploads in records(lines, file.parent, after):
        if limit is not None and index >= after + limit: break
        result = api.call('/v1/import', record)
        # A message the archive holds already is not stored again, so it takes no files (ADR-0464).
        if not result.get('held'):
            for artifact_id, path in uploads: upload(api, artifact_id, path)
        # A message the bot already saved live counts as a duplicate too.
        duplicates += int(bool(result.get('duplicate') or result.get('live_copy')))
        completed = index + 1
        print(json.dumps({'completed': index + 1, 'duplicates': duplicates}), flush=True)
    # Only queue after all records and available file bytes were ingested. The
    # persisted import-step decision survives cancellation and retries.
    approved = metadata.get('review_approved') is True
    if approved and completed == preview['messages']:
        ids = [digest(record['event']['key']) for _, record, _ in records(lines, file.parent)]
        end = len(ids) if limit is None else min(len(ids), learning_after + limit)
        for start in range(learning_after, end, 500):
            api.call('/v1/memory/reviews', {'approved': True, 'batch': directory.name, 'event_ids': ids[start:min(end,start+500)]})
        learning_after = end
    result = {'completed': completed, 'duplicates': duplicates, 'telegram_replies': 0, 'review_approved': approved}
    if limit is not None:
        result.update(learning_after=learning_after, complete=completed == preview['messages'] and (not approved or learning_after == preview['messages']))
    return result
