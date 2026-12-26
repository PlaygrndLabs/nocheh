"""Pinned Honcho context binding; the production gateway is the only inference egress."""
import contextvars
import json
import functools
import re

WORKSPACE=contextvars.ContextVar('nocheh_honcho_workspace',default=None)

class WorkspaceMiddleware:
    def __init__(self,app): self.app=app
    async def __call__(self,scope,receive,send):
        match=re.match(r'^/v3/workspaces/([a-zA-Z0-9_-]+)(?:/|$)',scope.get('path',''))
        token=WORKSPACE.set(match[1] if match else None)
        try: await self.app(scope,receive,send)
        finally: WORKSPACE.reset(token)

def bind_worker(manager,parse):
    original=manager.process_work_unit
    @functools.wraps(original)
    async def run(self,key,*args,**kwargs):
        # A malformed key binds no workspace; Honcho's own handler marks its items errored and frees the worker slot.
        try: workspace=parse(key).workspace_name
        except ValueError: workspace=None
        token=WORKSPACE.set(workspace)
        try: return await original(self,key,*args,**kwargs)
        finally: WORKSPACE.reset(token)
    manager.process_work_unit=run

# Honcho runs a gate-bypassing dream after every copy into a named scope (a memory wall) and a card refresh after a
# removal. Nocheh copies into walls often, and peer cards are off, so those dreams only add cost and crowd the learning
# queue. A wall still dreams on Honcho's normal timing, like every other memory (ADR-0298).
SKIPPED_DREAM_TRIGGERS=frozenset({'scope_backfill','scope_removal'})

def skipped_dream(payload):
    return getattr(payload,'trigger_reason',None) in SKIPPED_DREAM_TRIGGERS or str(getattr(getattr(payload,'dream_type',None),'value','')).lower()=='card_refresh'

def bind_dreams(consumer):
    original=consumer.process_dream
    @functools.wraps(original)
    async def run(payload,*args,**kwargs):
        if skipped_dream(payload): return None
        return await original(payload,*args,**kwargs)
    consumer.process_dream=run

# A conclusion a dream retires is hidden, never removed (ADR-0298): Honcho soft-deletes it, and it is then given a
# far-future deletion time, which Honcho's reads skip and its clean-up never reaches. The same literal is
# provenance.HIDDEN_AT; a test keeps them equal. Only a dream's deduction step calls delete_documents.
HIDE_SQL=("UPDATE documents SET deleted_at=TIMESTAMPTZ '9999-12-31 00:00:00+00', internal_metadata=internal_metadata"
          "||jsonb_build_object('nocheh_hidden',jsonb_build_object('reason',CAST(:reason AS text),'at',"
          "to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))) "
          "WHERE workspace_name=:workspace AND id=ANY(:ids) AND deleted_at IS NOT NULL AND deleted_at<TIMESTAMPTZ '9999-01-01 00:00:00+00'")

def bind_hiding(crud,text):
    original=crud.delete_documents
    @functools.wraps(original)
    async def run(db,workspace_name,document_ids,*args,**kwargs):
        deleted=await original(db,workspace_name,document_ids,*args,**kwargs)
        if deleted:
            await db.execute(text(HIDE_SQL),{'workspace':workspace_name,'ids':[identifier for identifier,_ in deleted],'reason':'replaced'})
            await db.commit()
        return deleted
    crud.delete_documents=run

# The gateway's bounds on one embeddings request (meter.validate): inputs, and their UTF-8 bytes. The gateway checks
# again after the archive prepares the texts, which can mask a few characters longer, so a part leaves some room.
EMBEDDING_INPUTS,EMBEDDING_BYTES=100,131072
PART_BYTES=EMBEDDING_BYTES-8192

def reconciler_parts(rows):
    # A message's rows stay together and in order; each part fits one embeddings request the gateway accepts.
    # A message too large on its own goes alone, and the gateway decides.
    messages={}
    for row in rows: messages.setdefault(getattr(row,'message_id',None) or id(row),[]).append(row)
    part,count,size=[],0,0
    for group in messages.values():
        length=sum(len((getattr(row,'content',None) or '').encode()) for row in group)
        if part and (count+len(group)>EMBEDDING_INPUTS or size+length>PART_BYTES):
            yield part;part,count,size=[],0,0
        part+=group;count+=len(group);size+=length
    if part: yield part

def bind_reconciler(module):
    # The vector reconciler's work unit names no workspace: one batch holds pending rows of any workspace, up to 50
    # messages in one embeddings request. Each workspace's rows are synced on their own with that workspace bound, so
    # the gateway prepares them for it as it did their first embedding, in parts the gateway accepts. A row without a
    # workspace stays unbound and fails closed.
    def per_workspace(original):
        @functools.wraps(original)
        async def run(db,rows,*args,**kwargs):
            groups={}
            for row in rows: groups.setdefault(getattr(row,'workspace_name',None) or None,[]).append(row)
            synced=failed=0
            for workspace,group in groups.items():
                token=WORKSPACE.set(workspace)
                try:
                    for part in reconciler_parts(group):
                        done,lost=await original(db,part,*args,**kwargs)
                        synced+=done;failed+=lost
                finally: WORKSPACE.reset(token)
            return synced,failed
        return run
    for name in ('_sync_message_embeddings','_sync_documents'): setattr(module,name,per_workspace(getattr(module,name)))
    # Honcho gives a row up after 20 failed tries, at least 10 minutes apart, and nothing takes it up again: a night without
    # a provider would leave its messages out of memory's search for good. A week of tries instead (ADR-0485).
    module.MAX_SYNC_ATTEMPTS=max(module.MAX_SYNC_ATTEMPTS,1000)

def install_transport(httpx,background=False):
    # Hook each physical attempt, including SDK retries and redirects. The SDK
    # has no direct Internet route; a call with no bound workspace fails closed.
    # The deriver's work is background learning: its secret checks yield to replies.
    original=httpx.AsyncClient._send_single_request
    async def send(self,request):
        if str(request.url).startswith('http://honcho-provider-gateway:8790/v1/'):
            workspace=WORKSPACE.get()
            if not workspace: raise RuntimeError('honcho_workspace_required')
            request.headers['X-Nocheh-Workspace']=workspace
            if background: request.headers['X-Nocheh-Priority']='background'
        return await original(self,request)
    httpx.AsyncClient._send_single_request=send

# Learning reads a message with the few messages before it in the same chat (ADR-0369). Honcho adds at most the one
# message before a batch, and only when someone else wrote it, so a short reply ("it was fine, it only showed broken")
# was read alone and could be read the wrong way round. The earlier messages are read fresh from Honcho's own store,
# never copied into a record, and Nocheh takes out one hidden a moment ago that is still there (prepareRequest). They sit in
# their own block, marked as context only: the prompt's rules still learn only from the batch's own messages.
EARLIER_LIMIT,EARLIER_MINUTES,EARLIER_CHARACTERS=6,60,300
EARLIER=contextvars.ContextVar('nocheh_honcho_earlier',default=())
EARLIER_SQL=("SELECT id,peer_name,content,created_at FROM messages WHERE tenant_id=:tenant AND workspace_name=:workspace AND session_name=:session "
             "AND id<:first AND deleted_at IS NULL AND created_at>=:since ORDER BY id DESC LIMIT :limit")
EARLIER_HEADING=('Earlier messages in this chat, oldest first, for understanding the messages below only. '
                 'They were learned already: never write an observation from them on their own.')
MESSAGES_MARK='Messages to analyze:\n<messages>'
MESSAGE_KINDS=('message','edited_message','channel_post','edited_channel_post')
# ownVoice (src/source-facts.ts): Telegram names a live one by its field, and an export by its `media_type`.
OWN_VOICE=('voice','video_note','voice_message','video_message')

def _cut(text,limit=EARLIER_CHARACTERS):
    flat=' '.join(str(text).split());chars=list(flat)
    return flat if len(chars)<=limit else ''.join(chars[:limit-1]).rstrip()+'…'

def _escaped(text): return text.replace('<','&lt;').replace('"','&quot;')

# The line Nocheh writes above every record, with its source's id (queueDocument, src/stores/native-memory.ts).
SOURCE_LINE=re.compile(r'\A\[(nocheh:event:[0-9a-f]{64})\]\n')
# How a record's `source` names what is not the sender's own words (honchoSource, src/source-labels.ts). One that begins so
# names nothing else, yet its payload still has the text or caption, which the sender's own record shows.
FILE=('text of a file','a transcript of an audio file')
QUOTE="a quote of another person's message inside the sender's reply"

def _said(*texts): return [text for text in texts if isinstance(text,str) and text.strip()]

def earlier_words(content):
    # What one Nocheh record shows as an earlier message: its id, the sender's name, whose words they are, the words, and the
    # text of a file it brought. None for a record with neither, and for a piece of one over 12,000 characters, which alone is
    # raw JSON. A quote is left out: it is another message's words, which this one's id does not find.
    line=SOURCE_LINE.match(content or '')
    try: record=json.loads(content[line.end():]) if line and content.startswith('{',line.end()) else None
    # A file's text can nest deeper than Python reads, and one such record must not stop the learning of the next messages.
    except (ValueError,RecursionError): record=None
    if not isinstance(record,dict): return None
    name,source=(next(iter(_said(record.get(field))),None) for field in ('sender_name','source'))
    source=(source or '').removesuffix(QUOTE).removesuffix('; ')
    # Nocheh's note that something was forwarded or pinned is one text.
    words,read=_said(record.get('text')),[]
    for item in record.get('observations') or []:
        value=item.get('value') if isinstance(item.get('value'),dict) else {}
        payload=value.get('payload') if isinstance(value.get('payload'),dict) else {}
        message=next((payload[kind] for kind in MESSAGE_KINDS if isinstance(payload.get(kind),dict)),{})
        # A to-do list, or a message with headings or lists, holds its words in the archive's text only (ADR-0514).
        if record.get('source')!=QUOTE and not source.startswith(FILE):
            words+=_said(message.get('text'),message.get('caption')) or _said(value.get('text'))
        # What a voice or video note says is its sender's own words, as typed ones are.
        (words if any(kind in message for kind in OWN_VOICE) or message.get('media_type') in OWN_VOICE else read).extend(
            _said(*(derivative['value'].get('text') for derivative in item.get('derivatives') or [] if isinstance(derivative.get('value'),dict))))
    return (line[1],name,source or None,' '.join(words) or None,' '.join(read) or None) if words or read else None

def earlier_lines(rows):
    # Oldest first; a message with no words is left out. Its `source` keeps other people's words from passing for the
    # sender's, as in the messages below, and a file's text has a mark of its own. Its id is what a removal finds a saved copy
    # of the prompt by, and what Nocheh leaves out a hidden message by (ADR-0528).
    lines=[]
    for row in reversed(list(rows)):
        shown=earlier_words(row.content)
        if not shown: continue
        identifier,name,source,words,read=shown
        named=''.join(f' {field}="{_escaped(_cut(value))}"' for field,value in (('name',name),('source',source)) if value)
        words=_cut(words or '');left=EARLIER_CHARACTERS-len(words)
        texts=[words.replace('<','&lt;')] if words else []
        if read and left>1: texts.append('<file>'+_cut(read,left).replace('<','&lt;')+'</file>')
        at=row.created_at.strftime('%Y-%m-%d %H:%M:%S')
        lines.append(f'<earlier id="{identifier}" peer="{row.peer_name}" time="{at}"{named}>{" ".join(texts)}</earlier>')
    return tuple(lines)

def with_earlier(prompt,lines):
    if not lines or MESSAGES_MARK not in prompt: return prompt
    block='\n'.join(('<earlier_messages>',EARLIER_HEADING,*lines,'</earlier_messages>',''))
    return prompt.replace(MESSAGES_MARK,block+MESSAGES_MARK,1)

# The messages the running batch read, and which of them are left once one was found gone.
READ=contextvars.ContextVar('nocheh_honcho_read',default=None)
STILL_SQL='SELECT id FROM messages WHERE workspace_name=:workspace AND id=ANY(:ids)'
# A save and a removal (provenance.FORGET_ALONE_SQL) never overlap, so the removal finds every fact of an earlier save.
SAVING_SQL="SELECT pg_advisory_xact_lock_shared(hashtextextended('nocheh_forget:'||CAST(:workspace AS text),0))"
class Gone(Exception): pass

def bind_saving(crud,text):
    # What learning wrote from a message that was removed or edited meanwhile is not saved: nothing would take it out again
    # (ADR-0461).
    original=crud.create_documents
    @functools.wraps(original)
    async def run(db,documents,workspace_name,*args,**kwargs):
        read=READ.get()
        if read:
            await db.execute(text(SAVING_SQL),{'workspace':workspace_name})
            left={row[0] for row in (await db.execute(text(STILL_SQL),{'workspace':workspace_name,'ids':sorted(read['ids'])})).all()}
            if left!=read['ids']:
                read['left']=left
                raise Gone('message_gone_while_learned')
        return await original(db,documents,workspace_name,*args,**kwargs)
    crud.create_documents=run

def bind_earlier(consumer,deriver,tracked_db,text,timedelta):
    batch,prompt=consumer.process_representation_tasks_batch,deriver.minimal_deriver_prompt
    @functools.wraps(batch)
    async def run(messages,*args,**kwargs):
        while True:
            lines,read=(),None
            if messages:
                first=min(messages,key=lambda message:message.id)
                async with tracked_db('nocheh.earlier_messages',read_only=True) as db:
                    rows=(await db.execute(text(EARLIER_SQL),{'tenant':first.tenant_id,'workspace':first.workspace_name,'session':first.session_name,'first':first.id,
                        'since':first.created_at-timedelta(minutes=EARLIER_MINUTES),'limit':EARLIER_LIMIT})).all()
                lines=earlier_lines(rows)
                read={'ids':{message.id for message in messages}|{row.id for row in rows},'left':None}
            tokens=EARLIER.set(lines),READ.set(read)
            done=None
            try: done=await batch(messages,*args,**kwargs)
            except Exception:
                if not read or read['left'] is None: raise
            finally: EARLIER.reset(tokens[0]);READ.reset(tokens[1])
            if not read or read['left'] is None: return done
            # Learned again without the message that has gone, unless it was the only one to learn.
            messages=[message for message in messages if message.id in read['left']]
            kwargs['queue_item_message_ids']=[identifier for identifier in kwargs['queue_item_message_ids'] if identifier in read['left']]
            if not kwargs['queue_item_message_ids']: return None
    @functools.wraps(prompt)
    def build(*args,**kwargs): return with_earlier(prompt(*args,**kwargs),EARLIER.get())
    consumer.process_representation_tasks_batch=run
    deriver.minimal_deriver_prompt=build
