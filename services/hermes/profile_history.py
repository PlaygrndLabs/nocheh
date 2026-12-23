"""Carry a chat's conversation into its profile for a newer guard epoch.

Each guard epoch gives a chat a new Hermes profile, so without this the chat
would start empty whenever memory changes, including automatic learning. A new
profile's sessions are seeded once, from the newest earlier-epoch profile of the
same chat that has any, with only the stored user messages and delivered
answers. Tool calls, tool results, reasoning and compaction summaries stay
behind. Rows already withheld for retired sources keep their placeholders, and
the profile's first turn withholds anything retired since, before its history
is prepared again for the new epoch.

Its Hermes notes carry separately (profile_notes.py, ADR-0292). Once a newer
profile exists, earlier-epoch profiles of the same chat are removed after they
have been idle for a while, so hidden or corrected content
does not stay behind in conversations that are no longer used. A private
answer's own profile, and the owner's ask about a member's, is removed once nothing can run in it any more.
"""
import fcntl
import json
import re
import shutil
import time
from pathlib import Path
from . import agent_log


CURSOR=re.compile(r'active-[0-9a-f]{64}\.json')
CARRIED='.history-carried'
# Enough recent conversation for continuity; older context stays searchable in the archive.
MESSAGES=120
# A superseded profile may still finish a turn or review that started before
# the epoch changed; it is removed only after this long without any change.
IDLE_SECONDS=15*60
# A private answer's profile serves one answer, which has at most an hour to arrive after its /start (ADR-0249); once it
# has been unused well past that, nothing can run in it again.
ANSWER_IDLE_SECONDS=2*60*60
COMPACTION=('[CONTEXT COMPACTION','[CONTEXT SUMMARY]:')


def _receipt(profile):
    try:value=json.loads((profile/'space.json').read_text())
    except (OSError,ValueError):return None
    return value if isinstance(value,dict) else None


def _logical(receipt):
    """A chat's own profile, whether a turn named it (the dashboard, a job) or left it blank (Telegram)."""
    from .scopes import Scopes
    space=receipt.get('space')
    return receipt.get('logical_profile') or (Scopes.profile(space) if isinstance(space,str) else None)


def _same_chat(current,other):
    """Same chat, owner flag, member, installation and logical profile; reviews share the assistant profile, filtering
    does not. A member's private chat carries only that member's own conversation (step 4), and the owner's ask about a
    member is never anyone's (step 4b)."""
    keys=('space','owner','member','member_read','generation')+(() if current.get('generation') else ('revision',))
    kind=lambda value:'filter' if value.get('purpose')=='filter' else 'assistant'
    return all(current.get(key)==other.get(key) for key in keys) and _logical(current)==_logical(other) and kind(current)==kind(other)


def _cursors(profile):
    found={}
    for path in profile.glob('active-*.json'):
        if not CURSOR.fullmatch(path.name) or path.is_symlink():continue
        try:session=json.loads(path.read_text()).get('session_id')
        except (OSError,ValueError,AttributeError):continue
        if isinstance(session,str) and 0<len(session)<=256:found[path.name]=session
    return found


def predecessor(profile):
    """The newest earlier-epoch profile of the same chat that holds a conversation."""
    from .scopes import Scopes
    current=_receipt(profile)
    if not current or type(current.get('guard_epoch')) is not int or not isinstance(current.get('space'),str):return None
    # Named runtime profiles keep their own sessions; only a chat's own profile carries its conversation.
    if current.get('logical_profile') not in ('',None,Scopes.profile(current['space'])):return None
    best=None
    for other in profile.parent.iterdir():
        if other==profile or other.is_symlink() or not other.is_dir():continue
        receipt=_receipt(other)
        epoch=receipt.get('guard_epoch') if receipt else None
        if type(epoch) is not int or not epoch<current['guard_epoch'] or not _same_chat(current,receipt):continue
        if not _cursors(other) or best and best[0]>=epoch:continue
        best=(epoch,other)
    return best[1] if best else None


def newest_copy(parent,chat):
    """The newest earlier-epoch copy of a chat's own profile that holds a conversation, for a chat whose current profile
    does not exist yet: what that profile's first turn would carry (ADR-0384). `chat` names the chat as a receipt does:
    space, owner, generation, guard_epoch and logical_profile. A private answer, the owner's ask about a member and a
    filtering profile are never a chat's conversation."""
    parent=Path(parent);epoch=chat.get('guard_epoch')
    if type(epoch) is not int or not isinstance(chat.get('space'),str) or parent.is_symlink() or not parent.is_dir():return None
    best=None
    for other in parent.iterdir():
        if other.is_symlink() or not other.is_dir():continue
        receipt=_receipt(other)
        found=receipt.get('guard_epoch') if receipt else None
        if type(found) is not int or not found<epoch or receipt.get('purpose')=='filter' or receipt.get('answer') or receipt.get('member_read'):continue
        if any(receipt.get(key)!=chat.get(key) for key in ('space','owner','generation')) or _logical(receipt)!=_logical(chat):continue
        if not _cursors(other) or best and best[0]>=found:continue
        best=(found,other)
    return best[1] if best else None


def _conversation(messages):
    from .native_store import limit_words
    kept=[]
    for message in messages:
        content=message.get('content')
        if limit_words(message):continue
        if message.get('_compressed_summary') or not isinstance(content,str) or not content.strip():continue
        if content.lstrip().startswith(COMPACTION):continue
        if message.get('role')=='user' or message.get('role')=='assistant' and not message.get('tool_calls'):
            kept.append({'role':message['role'],'content':content})
    while kept and kept[0]['role']!='user':kept.pop(0)
    return kept


def _copy(source,profile):
    from . import native_store
    from persistence.conversation.messages import NewMessage
    from persistence.conversation.sessions import NewSession
    with native_store.reader(source) as old:
        found={}
        for name,session in _cursors(source).items():
            stored=native_store.session_row(old,session)
            window=native_store.messages(old,session,latest=True,limit=MESSAGES*3) if stored else []
            messages=_conversation(window)[-MESSAGES:]
            if messages:found[name]=(session,str(stored.get('source') or 'telegram'),messages,window)
    if not found:return 0
    # Isolated turns keep the database in native-state/; a fresh profile starts in that layout.
    if not (profile/'state.db').exists():(profile/'native-state').mkdir(exist_ok=True,mode=0o700)
    copied=0
    with native_store.writer(profile) as new:
        for name,(session,origin,messages,window) in found.items():
            if new.sessions.get(session):continue
            # What the carried messages read stays with them, or they are not carried (ADR-0293).
            from .note_sources import carry_reads
            carry_reads(profile,session,source,session,window)
            new.sessions.create(NewSession(session_id=session,source=origin))
            new.messages.append_batch(session,[NewMessage.from_live(message) for message in messages])
            copied+=len(messages)
            # The session keeps its day, so a new epoch never starts a new day's session early (ADR-0288).
            try:saved=json.loads((source/name).read_text())
            except (OSError,ValueError):saved={}
            kept={key:saved[key] for key in ('day','last_active') if isinstance(saved,dict) and key in saved}
            cursor=profile/name;temporary=cursor.with_suffix('.tmp')
            temporary.write_text(json.dumps({'session_id':session,**kept}));temporary.replace(cursor)
    return copied


def carry(profile):
    """Seed a new profile's chat sessions from its predecessor once; return the number of messages copied."""
    profile=Path(profile)
    if profile.is_symlink():raise ValueError('profile_path_denied')
    with (profile/'.carry.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if (profile/CARRIED).exists() or _cursors(profile):return 0
        source,copied,error=predecessor(profile),0,None
        try:
            if source is not None:copied=_copy(source,profile)
        except Exception as failure:
            # Carrying is continuity, not a gate: the turn still runs, as before, on an empty conversation.
            error=type(failure).__name__
            agent_log.line('profile_history_not_carried',kind=error)
        (profile/CARRIED).write_text(json.dumps({'from':source.name if source else None,'messages':copied,'error':error}))
        return copied


def _last_change(profile):
    """The newest change to a profile's own files and its isolated state."""
    newest=profile.stat().st_mtime
    for folder in (profile,profile/'native-state',profile/'memories',profile/'sessions'):
        if folder.is_dir() and not folder.is_symlink():
            for entry in folder.iterdir():
                try:newest=max(newest,entry.lstat().st_mtime)
                except OSError:continue
    return newest


def prune(profile,now=None):
    """Remove idle earlier-epoch profiles of the same chat; return their names."""
    profile=Path(profile)
    current=_receipt(profile)
    if not current or type(current.get('guard_epoch')) is not int:return []
    if current.get('purpose')!='filter':
        # Never remove the conversation a chat's profile could not carry over yet.
        try:carried=json.loads((profile/CARRIED).read_text())
        except (OSError,ValueError):carried=None
        if not (isinstance(carried,dict) and carried.get('error') is None or _cursors(profile)):return []
        # Nor the notes it could not carry over yet (ADR-0292).
        from .profile_notes import carries, done
        if carries(current) and not done(profile):return []
    now=time.time() if now is None else now
    removed=[]
    for other in profile.parent.iterdir():
        if other==profile or other.is_symlink() or not other.is_dir():continue
        receipt=_receipt(other)
        epoch=receipt.get('guard_epoch') if receipt else None
        if type(epoch) is not int or not epoch<current['guard_epoch'] or not _same_chat(current,receipt):continue
        if _remove(other,now,IDLE_SECONDS):removed.append(other.name)
    return removed


def prune_answers(profile,now=None):
    """Remove every other private answer's profile once it has been unused for ANSWER_IDLE_SECONDS; return their names.

    Each answer is its own profile that no later turn opens and no chat's newer profile replaces, so without this they
    would build up for good, and a message hidden since would stay in their conversations. The answer itself is in the
    asker's private chat (ADR-0249)."""
    profile=Path(profile)
    now=time.time() if now is None else now
    removed=[]
    for other in profile.parent.iterdir():
        if other==profile or other.is_symlink() or not other.is_dir():continue
        receipt=_receipt(other)
        # The owner's ask about a member (step 4b) is one such profile too: one ask, never carried, never opened again.
        if not receipt or not any(isinstance(receipt.get(key),str) and receipt[key] for key in ('answer','member_read')):continue
        if _remove(other,now,ANSWER_IDLE_SECONDS):removed.append(other.name)
    return removed


def _remove(other,now,idle):
    """Remove a profile unused for `idle` seconds whose memory and carry locks are free; return whether it was removed."""
    try:
        if now-_last_change(other)<idle:return False
        # A profile whose memory or carry lock is held is still in use.
        with (other/'.memory.lock').open('a') as memory,(other/'.carry.lock').open('a') as carrying:
            fcntl.flock(memory,fcntl.LOCK_EX|fcntl.LOCK_NB);fcntl.flock(carrying,fcntl.LOCK_EX|fcntl.LOCK_NB)
            shutil.rmtree(other)
        return True
    except (OSError,BlockingIOError) as failure:
        agent_log.line('profile_not_pruned',kind=type(failure).__name__)
        return False
