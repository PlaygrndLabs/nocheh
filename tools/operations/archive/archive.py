#!/usr/bin/env python3
"""Portable archive operations over the authenticated loopback API."""
from tools.paths import ROOT as REPO_ROOT
import argparse
import base64
import gzip
import hashlib
import json
import os
import shutil
import unicodedata
import urllib.parse
import urllib.request
import zlib
from contextlib import contextmanager,nullcontext
from pathlib import Path

from services.off_record import DEFAULT_TAGS, marked, only_off_record, tag_list

ROOT=REPO_ROOT
# The largest file the archive takes in one piece. A bigger file in an export is left out (ADR-0352).
MAX_FILE=50*1024*1024
# A row of messages one sender sent close together ends where no message of the archive could be either side of a gap, twice
# the seconds Telegram may date it apart (APART in src/stores/exported-messages.ts), and at the most the archive takes.
ROW_GAP=6
ROW_LIMIT=100


def digest(value):
    return hashlib.sha256(value.encode() if isinstance(value,str) else value).hexdigest()


def canonical(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'))


def file_digest(path):
    with path.open('rb') as source:return hashlib.file_digest(source,'sha256').hexdigest()


def error_code(error, fallback):
    """The storage API's own plain error code from an HTTPError, else `fallback`; never the body's other text."""
    import re
    try:code=json.load(error).get('error')
    except Exception:code=None
    return code if isinstance(code,str) and re.fullmatch('[a-z][a-z0-9_]{0,79}',code) else fallback


class API:
    def __init__(self, import_job=None, import_lease=None, import_owner='inngest'):
        state=Path(os.environ.get('NOCHEH_STATE_DIR',ROOT/'data/local'))
        from tools.operations.installation.configuration import load, archive_url
        config=load(state)
        port=config['NOCHEH_PORT']
        self.url=archive_url(state)
        self.token=config['SERVICE_TOKEN']
        self.storage_layout=config.get('NOCHEH_STORAGE_LAYOUT','legacy')
        self.import_headers={} if import_job is None else {'X-Nocheh-Import-Job':import_job,'X-Nocheh-Import-Owner':import_owner}
        if import_lease is not None:self.import_headers['X-Nocheh-Import-Lease']=import_lease

    def call(self,path,body=None,binary=False,timeout=120):
        req=urllib.request.Request(self.url+path,data=None if body is None else json.dumps(body,ensure_ascii=False).encode(),
                                   headers={'Authorization':'Bearer '+self.token,'Content-Type':'application/json',**self.import_headers})
        with urllib.request.urlopen(req,timeout=timeout) as response:
            return response.read() if binary else json.load(response)


def served_chats(api=None):
    """The chats Nocheh serves now, as the app lists them to its services (GET /internal/chats, services/chats.py). A
    tool that needs the served groups reads them here, never from a setting: Nocheh serves a group once the owner added
    it there or turned it on (ADR-0253)."""
    from services.chats import Served
    return Served((api or API()).call('/internal/chats'))


def message_text(value):
    if isinstance(value,str):
        return value
    if isinstance(value,list):
        result=[]
        for item in value:
            if isinstance(item,str): result.append(item)
            elif isinstance(item,dict) and isinstance(item.get('text'),str): result.append(item['text'])
            else: raise ValueError('unsupported_telegram_text_entity')
        return ''.join(result)
    if value is None: return None
    raise ValueError('unsupported_telegram_text')


def desktop_text(message):
    """An exported message's words: its text, else a to-do list's title and items (ADR-0354). An export does not say
    which items are done, so each item is a plain "- " line, never a ticked or empty box. A rich message's words are read
    from its blocks when the archive takes it in (ADR-0514)."""
    text=message_text(message.get('text'))
    todo=message.get('todo_list')
    if text or not isinstance(todo,dict): return text
    items=[message_text(item.get('text')) for item in todo.get('answers') or [] if isinstance(item,dict)]
    lines=[message_text(todo.get('title'))]+['- '+item for item in items if item]
    return '\n'.join(line for line in lines if line) or text


def media_path(root,relative):
    if not isinstance(relative,str) or Path(relative).is_absolute():
        raise ValueError('media_path_must_be_relative')
    path=(root/relative).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError('media_path_escapes_export')
    return path


def off_record_tags(state):
    """The owner's tags that keep a message off the record, as saved (ADR-0455)."""
    from tools.operations.installation.configuration import load
    return tag_list(load(state)['NOCHEH_OFF_RECORD_TAGS'])


def off_record_messages(messages,tags):
    """The positions of the messages of an exported chat that are off the record, as the live door leaves them out
    (ADR-0404, ADR-0455): each one marked and each one a reply of nothing but a tag answers, with the rest of its album,
    and notices with the items of a to-do list or poll that is. An export names no album, so an album is what one sender
    sent at one moment side by side, with files and no other words. It does not say who was a member either, so such a
    reply counts from anyone."""
    messages=[message if isinstance(message,dict) else {} for message in messages]
    def file(message): return bool(message.get('photo') or message.get('file'))
    def sent(message): return message.get('from_id'),message.get('date_unixtime',message.get('date'))
    found={index for index,message in enumerate(messages) if marked(message,desktop_text(message),tags)}
    # An answer in another chat names a message of that chat, not of this one, and a file is what its caption is about.
    answered={messages[index].get('reply_to_message_id') for index in found if only_off_record(desktop_text(messages[index]),tags)
              and messages[index].get('reply_to_peer_id') is None and not file(messages[index])}
    # In a topic a message that answers none names the topic's opening.
    found|={index for index,message in enumerate(messages) if type(message.get('id')) is int and message['id'] in answered
            and message.get('action')!='topic_created'}
    for index in [index for index in found if file(messages[index])]:
        for step in (-1,1):
            other=index+step
            while 0<=other<len(messages) and file(messages[other]) and sent(messages[other])==sent(messages[index]) and not desktop_text(messages[other]):
                found.add(other);other+=step
    # A notice of an item added to a to-do list or poll holds the item's words but names no list, so all of them go with
    # one that is left out.
    for field,notices in (('todo_list',('todo_append_tasks',)),('poll',('poll_append_answer','poll_delete_answer'))):
        if any(messages[index].get(field) for index in found):
            found|={index for index,message in enumerate(messages) if message.get('action') in notices}
    return found


def desktop_topics(messages):
    """Forum topic of each message. Telegram Desktop exports no topic field, but a topic's id is
    its topic_created service message, and every message in a topic replies to that message or to
    another message of the topic. General and messages whose chain leaves the export have none."""
    by_id={m['id']:m for m in messages if isinstance(m,dict) and type(m.get('id')) is int}
    roots={i for i,m in by_id.items() if i>0 and m.get('type')=='service' and m.get('action')=='topic_created'}
    topics={i:i for i in roots}
    if not roots: return topics
    for start in by_id:
        path=[];current=start
        while type(current) is int and current not in topics and current in by_id and current not in path:
            path.append(current);current=by_id[current].get('reply_to_message_id')
        topic=topics.get(current) if type(current) is int else None
        for item in path: topics[item]=topic
    return {i:t for i,t in topics.items() if t is not None}


def desktop_key(chat_type,chat_id,message):
    """The archive's key of an exported message as it stands; an edited one has another."""
    return f"telegram-desktop:{chat_type}:{chat_id}:{message['id']}:{digest(canonical(message))}"


# The types of an export's chat whose messages Telegram numbers once for everyone (src/chats-telegram.ts).
SHARED_NUMBERS={'private_supergroup','public_supergroup','private_channel','public_channel'}


def desktop_objects(chat_type,chat_id,message):
    """The ids the archive knows an exported message by, whatever it says (src/observed-source.ts): as its export numbers it
    and, where Telegram numbers a chat's messages once for everyone, as the live message."""
    spaces=[['desktop',chat_type,chat_id]]+[['bot-api','chat','-100'+chat_id]]*(chat_type in SHARED_NUMBERS)
    return {digest(canonical(['telegram',canonical(space),'message',str(message['id'])])) for space in spaces}


def gone_messages(chat,gone):
    """The positions of an exported chat's messages that `gone` names, by an archived copy's id or by the message's own."""
    if not gone: return set()
    place=str(chat.get('type','unknown')),str(chat.get('id'))
    return {index for index,message in enumerate(chat['messages']) if isinstance(message,dict) and 'id' in message
            and (digest(desktop_key(*place,message)) in gone or not desktop_objects(*place,message).isdisjoint(gone))}


def removed_messages(api):
    """The ids of the messages removed for good, or about to be: an import leaves them out (ADR-0469)."""
    return frozenset(api.call('/v1/off-record/remove',{'apply':False,'events':[],'places':[]},timeout=600)['gone'])


def removals(api):
    """What was removed for good, and whether a message is still being removed (src/stores/off-record-purge.ts removals)."""
    found=api.call('/v1/exports/removals')
    if not isinstance(found,dict) or not isinstance(found.get('events'),list) or not isinstance(found.get('revision'),str) \
            or any(type(found.get(name)) is not bool for name in ('removed','waiting','held','memory_waiting')):
        raise ValueError('removals_unavailable')
    return found


def holds(directory,events):
    """Whether an exported archive has one of these messages."""
    with (Path(directory)/'events.ndjson').open() as source:return bool(events) and any(json.loads(line).get('id') in events for line in source)


def without_export_file(record):
    """The ids of the export files that an import kept with this record, now marked as not held: each has everyone's
    messages in it, and a removal for good does not open them (ADR-0456)."""
    files=[artifact for artifact in record['artifacts'] if artifact.get('kind')=='telegram_export' and artifact['state']=='ready']
    for artifact in files:artifact.update(state='failed',file_hash=None,byte_size=None)
    return [artifact['id'] for artifact in files]


@contextmanager
def without_removed(api,directory,memory=False):
    """Run an export that holds no message removed for good (ADR-0531): not while one is being removed, or with `memory`
    while long-term memory still forgets one; and one that came in between stops it and takes what it wrote with it."""
    before=removals(api);made=not directory.exists()
    if before['waiting']:raise ValueError('removal_in_progress')
    # Memory that the owner disconnected forgets only once it is connected again, so this is not a matter of minutes.
    if memory and before['memory_waiting']:raise ValueError('memory_still_forgetting')
    settled=False
    try:yield before
    finally:
        try:
            after=removals(api);settled=not after['waiting'] and after['revision']==before['revision']
        finally:
            if not settled and made:shutil.rmtree(directory,ignore_errors=True)
        if not settled:raise ValueError('removal_in_progress')


def plain_words(text):
    return ' '.join(unicodedata.normalize('NFC',text or '').split())


def desktop_places(messages):
    """Where each message of an exported chat stands, for the archive to find one Nocheh received itself, which a basic group
    numbers and dates otherwise (ADR-0470): the row of messages its sender sent close together, each by its second and the
    start of its words' digest, and which of them it is. An old export gives no such times, and so no row."""
    times=[str(message.get('date_unixtime') or '') for message in messages]
    rows={};places=[{'row':[],'place':0} for _ in messages]
    for sent,index in sorted((int(at),index) for index,at in enumerate(times) if at.isdecimal()):
        message=messages[index];sender=message.get('from_id') or message.get('actor_id');row=rows.get(sender)
        if not row or sent-row[-1][0]>ROW_GAP or len(row)==ROW_LIMIT: row=rows[sender]=[]
        places[index]={'row':row,'place':len(row)};row.append([sent,digest(plain_words(desktop_text(message)))[:16]])
    return places


def animation_emoji(path):
    """The emoji an animated sticker's own file gives as its name, None when it gives none."""
    try:
        with gzip.open(path) as source: name=json.loads(source.read(4*1024*1024)).get('nm')
    except (OSError,ValueError,EOFError,AttributeError,RecursionError,zlib.error): return None
    kinds={unicodedata.category(letter) for letter in name} if isinstance(name,str) and len(name)<=8 else set()
    return name if 'So' in kinds and kinds<={'So','Sk','Mn','Me','Cf'} else None


def custom_emojis(chats,root):
    """The plain emoji the custom emojis on a message stand for, by the names an export gives them (ADR-0464). It names a
    custom emoji by its file alone, and one picture may have several files. A message that uses the picture in its words
    tells its emoji, else the picture itself does where its file has a name. An export without these files tells none."""
    files={};emojis={}
    def content(name):
        if name not in files:
            try: files[name]=file_digest(media_path(root,name))
            except (OSError,ValueError): files[name]=None
        return files[name]
    for message in (message for chat in chats for message in chat['messages'] if isinstance(message,dict)):
        for entity in message.get('text_entities') or []:
            if not isinstance(entity,dict) or entity.get('type')!='custom_emoji': continue
            name,text=entity.get('document_id'),entity.get('text')
            if isinstance(name,str) and isinstance(text,str) and text.strip() and content(name): emojis.setdefault(files[name],text.strip()[:8])
    def emoji(name):
        if content(name) and files[name] not in emojis: emojis[files[name]]=animation_emoji(media_path(root,name))
        return emojis.get(files[name])
    def named(message):
        names=[item.get('document_id') for item in message.get('reactions') or [] if isinstance(item,dict) and item.get('type')=='custom_emoji']
        return {name:emoji(name) for name in names if isinstance(name,str) and emoji(name)}
    return named


def desktop_records(document,root,scope=None,scope_map=None,tags=DEFAULT_TAGS,gone=frozenset()):
    chats=document.get('chats',{}).get('list') if isinstance(document.get('chats'),dict) else None
    if chats is None: chats=[document]
    if scope is not None and len(chats)!=1: raise ValueError('use_scope_map_for_multiple_chats')
    if any('id' not in chat or not isinstance(chat.get('messages'),list) for chat in chats): raise ValueError('expected_telegram_desktop_json')
    emojis=custom_emojis(chats,root)
    for chat in chats:
        chat_id=str(chat['id']); chat_type=str(chat.get('type','unknown'))
        mapped=scope or (scope_map or {}).get(chat_id) or f'desktop:{chat_type}:{chat_id}'
        metadata={k:v for k,v in chat.items() if k!='messages'}
        topics=desktop_topics(chat['messages'])
        # A message off the record is never imported, as it is never captured live (ADR-0404), nor is one that was removed.
        off_record=off_record_messages(chat['messages'],tags)|gone_messages(chat,gone);messages=[message for index,message in enumerate(chat['messages']) if index not in off_record]
        for message,place in zip(messages,desktop_places(messages)):
            key=desktop_key(chat_type,chat_id,message);revision=key.rpartition(':')[2]
            event_id=digest(key)
            event={'version':1,'key':key,'bot_id':'desktop-export','origin':'import','scope':str(mapped),
                   'kind':'telegram_desktop_'+str(message.get('type','message')),'source_id':str(message['id']),
                   'revision':revision,'occurred_at':str(message.get('date_unixtime',message.get('date'))) if message.get('date') else None,
                   'text':desktop_text(message),'payload':{'chat':metadata,'message':message}}
            if type(message['id']) is int and message['id'] in topics: event['payload']['topic_id']=topics[message['id']]
            artifacts=[]; uploads=[]
            for field in ('photo','file','thumbnail'):
                relative=message.get(field)
                if not isinstance(relative,str): continue
                ref=f'desktop:{field}:{relative}'; artifact_id=digest(f'{event_id}:{ref}')
                # Telegram uses human-readable placeholders when files were excluded. A file over the archive's limit is
                # left out too: its message keeps the file's name, and the file settles as missing (ADR-0352).
                path=media_path(root,relative)
                supplied=path.is_file() and path.stat().st_size<=MAX_FILE
                artifact={'id':artifact_id,'source_ref':ref,'kind':str(message.get('media_type',field)),
                          'state':'pending' if supplied else 'failed',
                          'metadata':{'relative_path':relative,'mime_type':message.get('mime_type')}}
                artifacts.append(artifact)
                if supplied: uploads.append((artifact_id,path))
            yield {'event':event,'export':{**place,'emojis':emojis(message)},'artifacts':artifacts,'derived':[]},uploads


def upload(api,artifact_id,path,expected=None,source_only=False,derived=False):
    if path.stat().st_size>MAX_FILE: raise ValueError('attachment_exceeds_50_mib')
    data=path.read_bytes()
    if expected and digest(data)!=expected: raise ValueError('artifact_integrity_failed')
    send_bytes(api,artifact_id,data,source_only,derived)


def send_bytes(api,artifact_id,data,source_only=False,derived=False):
    if len(data)>MAX_FILE: raise ValueError('attachment_exceeds_50_mib')
    route='imports/legacy/files' if derived else 'original-files' if source_only else 'artifacts'
    api.call(f'/v1/{route}/{artifact_id}/bytes',{'bytes_base64':base64.b64encode(data).decode(),'sha256':digest(data)})


def export_archive(api,directory,source_only=False):
    with without_removed(api,directory) if source_only else nullcontext() as removed:
        return _export_archive(api,directory,source_only,removed if removed and removed['removed'] else None)


def _export_archive(api,directory,source_only,removed):
    directory.mkdir(parents=True,exist_ok=False,mode=0o700)
    (directory/'files').mkdir(mode=0o700)
    manifest={'format':'nocheh-sources-v1' if source_only else 'nocheh-archive-v1','complete':False,'events':0,'files':0}
    if source_only:manifest.update(derivatives_included=False,credentials_included=False,
        consistency='Paginated immutable observations; use coordinated backup for a single recovery point.')
    gone=frozenset(removed['events'] if removed else ())
    if removed:manifest['chat_export_files_left_out']=[]
    (directory/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    (directory/'manifest.json').chmod(0o600)
    after=''
    with (directory/'events.ndjson').open('w') as output:
        (directory/'events.ndjson').chmod(0o600)
        while True:
            page=api.call(('/v1/exports/sources?' if source_only else '/v1/export?')+urllib.parse.urlencode({'after':after,'limit':20}))
            if source_only and page.get('format')!='nocheh-sources-v1':raise ValueError('unexpected_source_export_format')
            for record in page['records']:
                # A replayed send journal can bring a removed message back for a minute or two (ADR-0456).
                if record.get('id') in gone:continue
                if source_only and ('derived' in record or 'guarded' in record or record['event']['origin']=='generated'):
                    raise ValueError('original_source_required')
                if removed:manifest['chat_export_files_left_out'].extend(without_export_file(record))
                for artifact in record['artifacts']:
                    if artifact['state']!='ready': continue
                    checksum=artifact['file_hash']
                    if len(checksum)!=64 or any(c not in '0123456789abcdef' for c in checksum): raise ValueError('invalid_file_hash')
                    target=directory/'files'/checksum
                    if not target.exists():
                        route='original-files' if source_only else 'artifacts'
                        data=api.call(f"/v1/{route}/{artifact['id']}/bytes",binary=True)
                        if digest(data)!=checksum: raise ValueError('artifact_integrity_failed')
                        if source_only and len(data)!=artifact['byte_size']:raise ValueError('artifact_size_conflict')
                        target.write_bytes(data); target.chmod(0o600); manifest['files']+=1
                output.write(json.dumps(record,ensure_ascii=False,separators=(',',':'))+'\n'); manifest['events']+=1
            if not page['next']: break
            if source_only and (page['next']==after or len(page['next'])!=64 or any(c not in '0123456789abcdef' for c in page['next'])):
                raise ValueError('invalid_export_cursor')
            after=page['next']
    if source_only:manifest['records_sha256']=file_digest(directory/'events.ndjson')
    manifest['complete']=True
    (directory/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    return manifest


def validate_archive(directory,restore_guarded=False):
    directory=Path(directory)
    if directory.is_symlink() or (directory/'manifest.json').is_symlink() or (directory/'events.ndjson').is_symlink():raise ValueError('archive_path_denied')
    manifest=json.loads((directory/'manifest.json').read_text())
    if manifest.get('format') not in ('nocheh-archive-v1','nocheh-sources-v1') or manifest.get('complete') is not True: raise ValueError('incomplete_export')
    source_only=manifest['format']=='nocheh-sources-v1'
    if source_only and restore_guarded:raise ValueError('source_export_has_no_guarded_versions')
    if source_only:
        # Validate the full package before sending any record to an installation.
        if file_digest(directory/'events.ndjson')!=manifest.get('records_sha256'):raise ValueError('source_records_integrity_failed')
    checked=0
    with (directory/'events.ndjson').open() as source:
        for line in source:
            record=json.loads(line);checked+=1
            if source_only and ('derived' in record or 'guarded' in record or record['event']['origin']=='generated'):raise ValueError('original_source_required')
            for artifact in record['artifacts']:
                if artifact['state']!='ready':continue
                checksum=artifact['file_hash']
                if len(checksum)!=64 or any(c not in '0123456789abcdef' for c in checksum):raise ValueError('invalid_file_hash')
                file=media_path(directory/'files',checksum)
                if not file.is_file() or file.stat().st_size>50*1024*1024:raise ValueError('original_file_unavailable')
                data=file.read_bytes()
                size=artifact.get('byte_size')
                if not source_only and isinstance(size,str) and size.isascii() and size.isdigit() and len(size)<=20:size=int(size)
                if size is not None and (type(size) is not int or not 0<=size<2**53):raise ValueError('artifact_size_invalid')
                if digest(data)!=checksum or size is not None and len(data)!=size:raise ValueError('artifact_integrity_failed')
    if checked!=manifest.get('events'):raise ValueError('source_record_count_mismatch')
    return manifest


def import_archive(api,directory,restore_guarded=False):
    directory=Path(directory);manifest=validate_archive(directory,restore_guarded)
    source_only=manifest['format']=='nocheh-sources-v1'
    separated=getattr(api,'storage_layout','legacy')=='original-only-v1'
    count=left=0;gone=frozenset(removals(api)['events'] if separated else ());before=holds(directory,gone)
    with (directory/'events.ndjson').open() as source:
        for line in source:
            record=json.loads(line)
            # A message removed for good here does not come back from an export made before (ADR-0531).
            if record.get('id') in gone:left+=1;continue
            if before:without_export_file(record)
            route='/v1/imports/sources' if source_only else ('/v1/imports/legacy' if separated else '/v1/import')+('?restore_guarded=true' if restore_guarded else '')
            result=api.call(route,record)
            generated={item['id'] for item in result.get('files',[]) if item.get('store')=='derived'} if isinstance(result,dict) else set()
            for artifact in record['artifacts']:
                if artifact['state']=='ready':
                    checksum=artifact['file_hash']
                    if len(checksum)!=64 or any(c not in '0123456789abcdef' for c in checksum): raise ValueError('invalid_file_hash')
                    upload(api,artifact['id'],media_path(directory/'files',checksum),checksum,source_only,artifact['id'] in generated)
            count+=1
    return {'imported':count,'left_out':left,'telegram_replies':0}


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest='command',required=True)
    tg=sub.add_parser('import-telegram');tg.add_argument('file',type=Path);tg.add_argument('--scope');tg.add_argument('--scope-map',type=Path)
    tg.add_argument('--approve-memory-review',action='store_true',help='Explicitly approve a private Hermes memory review after successful import.')
    for name in ('export','import'):
        command=sub.add_parser(name);command.add_argument('directory',type=Path)
        if name=='export':command.add_argument('--sources-only',action='store_true')
        if name=='import':command.add_argument('--restore-guarded',action='store_true',help='Trust and restore guarded revision history from your own export; no re-detection.')
    sub.add_parser('replay').add_argument('event_ids',nargs='+')
    marked=sub.add_parser('remove-off-record',help='Count the saved messages that hold an off-the-record hashtag; with --commit, remove them for good.')
    marked.add_argument('--messages',type=Path,metavar='FILE',help='Take the messages this file names instead, one archived id on each line, with or without a hashtag.')
    marked.add_argument('--commit',metavar='CODE',help='The code the count printed: remove exactly what it counted. This cannot be undone.')
    held=sub.add_parser('placeholders',help='Count the guarded copies that still hide a secret as ***, and how many could get a placeholder from their own original; with --commit, rebuild exactly those in one batch.')
    held.add_argument('--commit',metavar='CODE',help='The code the count printed: give those copies placeholders in one batch. The originals stay as they are.')
    held.add_argument('--undo',action='store_true',help='Count the copies the rebuild made; with --commit and the code this printed, put their earlier copies back.')
    args=parser.parse_args(argv);api=API()
    if args.command=='export': result=export_archive(api,args.directory,args.sources_only)
    elif args.command=='import': result=import_archive(api,args.directory,args.restore_guarded)
    elif args.command=='replay': result=api.call('/v1/replay',{'event_ids':args.event_ids})
    elif args.command=='placeholders':
        path='/v1/guards/placeholders'
        if args.commit: result=api.call(path,{'commit':args.commit,**({'undo':True} if args.undo else {})},timeout=3600)
        else: result=api.call(path+('?undo=1' if args.undo else ''),timeout=1800)
    elif args.command=='remove-off-record':
        from tools.operations.archive.off_record_cleanup import clean_up
        state=Path(os.environ.get('NOCHEH_STATE_DIR',ROOT/'data/local'))
        chosen=None if args.messages is None else args.messages.read_text().split()
        result=clean_up(api,state,off_record_tags(state),args.commit,chosen)
    else:
        document=json.loads(args.file.read_text());count=missing=0;review_ids=[]
        mapping=json.loads(args.scope_map.read_text()) if args.scope_map else None
        tags=off_record_tags(Path(os.environ.get('NOCHEH_STATE_DIR',ROOT/'data/local')))
        for record,uploads in desktop_records(document,args.file.parent,args.scope,mapping,tags,removed_messages(api)):
            result=api.call('/v1/import',record)
            # What the archive holds already is not stored again (ADR-0464), and Nocheh learns what it received by itself.
            if result.get('held'): uploads=[]
            if not (result.get('held') and result.get('live_copy')): review_ids.append(result['id'])
            for artifact_id,path in uploads: upload(api,artifact_id,path)
            count+=1;missing+=sum(a['state']=='failed' for a in record['artifacts'])
        if args.approve_memory_review:
            review_ids=list(dict.fromkeys(review_ids))
            for start in range(0,len(review_ids),500):api.call('/v1/memory/reviews',{'event_ids':review_ids[start:start+500],'approved':True,'batch':'cli:'+digest(args.file.read_bytes())})
        result={'imported':count,'missing_files':missing,'telegram_replies':0,'review_approved':args.approve_memory_review}
    print(json.dumps(result))


if __name__=='__main__': main()
