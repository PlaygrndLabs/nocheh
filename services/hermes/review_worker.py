"""Supervisor entry for a private, externally effect-free native review worker."""
import json
import os
import re
import subprocess
import sys
import time
import threading
from contextlib import ExitStack
from pathlib import Path
from . import agent_log
from .scopes import Scopes, Scope,check_claims
from .assistant_gateway import prepare_profile
from .usage import NO_CREDIT,credit_code


# What a failed review's marker says when the provider account was out of credit; any other failed one says b'{}'.
NO_CREDIT_MARK=json.dumps({'error_code':NO_CREDIT}).encode()


def observe(root,policy,body):
    """Read a durable review receipt without login, preparation or execution."""
    import fcntl
    from .native_memory import registered_profiles
    owner=policy.current().owner_chat
    if not owner or body.get('scope')!=owner:raise ValueError('owner_review_required')
    if not re.fullmatch('[a-f0-9]{64}',body.get('id','')):raise ValueError('invalid_review_request')
    found=[]
    for profile in registered_profiles(root):
        receipt=profile/'reviews'/body['id']
        if not receipt.exists():continue
        if receipt.is_symlink() or not receipt.resolve().is_relative_to(profile.resolve()):raise ValueError('review_receipt_path_denied')
        with receipt.open('r') as file:value=file.read(32)
        if value in ('done','failed'):found.append(value);continue
        lock=profile/'.memory.lock'
        if lock.is_symlink():raise ValueError('review_receipt_path_denied')
        if not lock.exists():found.append('ambiguous');continue
        with lock.open('rb') as file:
            try:fcntl.flock(file,fcntl.LOCK_EX|fcntl.LOCK_NB);found.append('ambiguous')
            except BlockingIOError:found.append('running')
    native=next((state for state in ('running','ambiguous','done','failed') if state in found),'not_found')
    directory=Path(root)/'nocheh-review-runs'
    if directory.is_symlink():raise ValueError('review_receipt_path_denied')
    started=directory/(body['id']+'.started');done=directory/(body['id']+'.done');lease=directory/(body['id']+'.lock')
    failed=directory/(body['id']+'.failed')
    if any(path.is_symlink() for path in (started,done,lease,failed)):raise ValueError('review_receipt_path_denied')
    # A child can finish after its supervisor disappeared. Its existing durable
    # receipt still reconciles the same effect; a launch marker never overrides it.
    if done.is_file() or native=='done':return {'state':'done'}
    if started.is_file():
        if lease.exists():
            with lease.open('rb') as file:
                try:fcntl.flock(file,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:return {'state':'running'}
        # Failed for want of credit, not for anything in the review (ADR-0485).
        if native in ('failed','not_found') and failed.is_file() and failed.read_bytes()==NO_CREDIT_MARK:
            return {'state':'failed','error_code':NO_CREDIT}
        if native in ('running','failed'):return {'state':native}
        # A failed receipt goes with its epoch's profile once a newer epoch's profile
        # replaces it; the supervisor's own failed marker still says it had no effect.
        return {'state':'failed' if native=='not_found' and failed.is_file() else 'ambiguous'}
    return {'state':native}


def review_profile(root,policy,model,body):
    # The owner's private chat by its Nocheh chat id, and the owner's account, from the app's served list (ADR-0252).
    served=policy.current();owner=served.owner_chat
    if not owner or body.get('scope') != owner:
        raise ValueError('owner_review_required')
    if not re.fullmatch(r'[a-f0-9]{64}',body.get('id','')) or not isinstance(body.get('content'),str) or len(body['content'])>12000:
        raise ValueError('invalid_review_request')
    scope=Scope(owner,served.owner_user() or '',True,Scopes.profile(owner),owner)
    claims=check_claims(body['archive_credential'],scope,body['event_id'],('review',))
    if claims.get('generation') and claims.get('purpose')!='memory-review':raise ValueError('review_capability_required')
    scope=Scopes.apply_revision(scope,claims)
    return prepare_profile(root,scope,model)


# Nocheh observes a start it saw fail no sooner than 60 seconds later and then starts a `not_found` review again,
# possibly under a newer id (ADR-0258), so a start still on its way to the launch after this long launches nothing.
LAUNCH_DEADLINE=45


def profile_recent(profile):
    activity=profile/'.foreground'
    return activity.exists() and time.time()-activity.stat().st_mtime<60


def review(root, policy, model, credentials, body):
    profile=review_profile(root,policy,model,body)
    import fcntl
    with (profile/'.turn.lock').open('a') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:return {'state':'waiting','error_code':'profile_busy'}
        # Leave a short quiet interval for conversational follow-ups. This
        # parent-owned timestamp contains no content and is not agent-mounted.
        # Existing review receipts stay authoritative; no running work is killed.
        if profile_recent(profile):
            return {'state':'waiting','error_code':'profile_busy'}
        return _review(profile,policy,model,credentials,body)


def start(root,policy,model,credentials,body):
    """Handoff one native review without holding a workflow/pool slot for its run.

    The supervisor journal contains only effect identities and state. Neither a
    crash nor a missing child receipt authorizes launching that identity again;
    only a child that reported a failure without changing the notes does.
    """
    import fcntl
    from services.durable import immutable_file
    from .native_memory import notes_snapshot
    began=time.monotonic()
    previous=observe(root,policy,body)
    if previous['state'] not in ('not_found','failed'):return previous
    profile=review_profile(root,policy,model,body)
    directory=Path(root)/'nocheh-review-runs'
    if directory.is_symlink():raise ValueError('review_receipt_path_denied')
    directory.mkdir(mode=0o700,exist_ok=True)
    locks=ExitStack()
    try:
        # One native review across all profiles. No unbounded thread queue; busy
        # calls have no start marker and retain the existing prerequisite wait.
        for path in (directory/'worker.lock',profile/'.turn.lock',directory/(body['id']+'.lock')):
            if path.is_symlink():raise ValueError('review_receipt_path_denied')
            file=locks.enter_context(path.open('a'));path.chmod(0o600)
            try:fcntl.flock(file,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:return {'state':'waiting','error_code':'profile_busy'}
        # The lease is held here, so no supervisor runs this identity: a failed run's
        # markers can go, its failed marker first. A competing request may have completed meanwhile.
        if previous['state']=='failed':
            for marker in ('.failed','.started'):(directory/(body['id']+marker)).unlink(missing_ok=True)
        previous=observe(root,policy,body)
        if previous['state'] not in ('not_found','failed'):return previous
        if profile_recent(profile) or time.monotonic()-began>LAUNCH_DEADLINE:return {'state':'waiting','error_code':'profile_busy'}
        immutable_file(directory,body['id']+'.started',b'{}')
        owned=locks.pop_all()
        def execute():
            with owned:
                before=notes_snapshot(profile);refused=False;mark=b'{}'
                try:
                    result=_review(profile,policy,model,credentials,body)
                    if result.get('state')=='done':immutable_file(directory,body['id']+'.done',b'{}')
                    if result.get('error_code')==NO_CREDIT:mark=NO_CREDIT_MARK
                except LaunchRefused:refused=True
                except Exception:
                    # The start marker survives. Observation reports ambiguity
                    # without saving protected input, credentials or exception text.
                    try:stopped(profile,body['id'],before)
                    except Exception:pass
                # Still under the lease: a run that ended failed without changing notes keeps that
                # beside its start marker, since its profile's receipt goes when a newer epoch's profile replaces it.
                # So does one the launcher refused before any turn ran: it changed nothing and may run again.
                try:
                    if failed_receipt(profile,body['id']) or refused and not_begun(profile,body['id'],before):
                        immutable_file(directory,body['id']+'.failed',mark)
                except Exception:pass
        try:threading.Thread(target=execute,daemon=True,name='nocheh-memory-review').start()
        except BaseException:owned.close();raise
        return {'state':'running'}
    finally:locks.close()


class LaunchRefused(RuntimeError):
    """The launcher refused the review's turn before any container ran it, so the turn never began."""


def not_begun(profile,review_id,before):
    """Whether no run of the review began: it left no receipt, and the notes are as they were before it."""
    from .native_memory import memory_lock, notes_snapshot
    receipt=profile/'reviews'/review_id
    with memory_lock(profile):
        return not receipt.exists() and not receipt.is_symlink() and notes_snapshot(profile)==before


def failed_receipt(profile,review_id):
    """Whether the review's own receipt says failed, read once no run of it holds the notes lock."""
    from .native_memory import memory_lock
    receipt=profile/'reviews'/review_id
    with memory_lock(profile):
        return receipt.is_file() and not receipt.is_symlink() and receipt.read_text()=='failed'


def stopped(profile,review_id,before):
    """A child stopped at its time limit never reports. Once the notes lock is free no run of
    this review is left, so a 'running' receipt with the notes unchanged had no effect."""
    from .native_memory import memory_lock, notes_snapshot, save_receipt
    receipt=profile/'reviews'/review_id
    with memory_lock(profile):
        if receipt.is_file() and not receipt.is_symlink() and receipt.read_text()=='running' and notes_snapshot(profile)==before:
            save_receipt(receipt,'failed')


def failed(code,cause):
    """One line in the agent's log for a review whose process failed: its exit code and cause, never content."""
    agent_log.line('memory_review_failed',exit_code=code if type(code) is int else None,cause=cause)


def unfinished(state,reason,cause,usage=None,counts=None):
    """One line in the agent's log for a review that ended without finishing, such as one a safety change stopped: its
    state, reason and cause as codes, never content (ADR-0387), and what it used, as counts: its model calls and their
    prompt tokens, how many calls asked to change notes, and how many of those changes were refused (ADR-0463)."""
    code=lambda value:value if isinstance(value,str) and re.fullmatch(r'[a-z0-9_:]{1,80}',value) else None
    def count(values,*names):
        found=[values.get(name) for name in names] if isinstance(values,dict) else []
        return sum(value for value in found if type(value) is int and 0<=value<10**9)
    agent_log.line('memory_review_unfinished',state=code(state),reason=code(reason),cause=code(cause),calls=count(usage,'calls'),
                   prompt_tokens=count(usage,'input_tokens','cache_read_tokens','cache_write_tokens'),
                   note_calls=count(counts,'note_calls'),refused=count(counts,'refused'))


def _review(profile,policy,model,credentials,body):
    served=policy.current()
    env={key:os.environ[key] for key in ('PATH','HOME','LANG','LC_ALL','PYTHONPATH','LD_LIBRARY_PATH','ARCHIVE_URL','GUARD_URL','NOCHEH_REPLY_ROUTE_URL','NOCHEH_GUARD_ROUTE_URL','NOCHEH_INSTALLATION_FIXTURE') if key in os.environ}
    env.update(HERMES_HOME=str(profile),GUARD_MODE=body.get('guard_mode','on'))
    transport = credentials.runtime()
    # This parent records who wrote each note the review adds or changes, outside the review's reach (ADR-0257).
    from . import note_sources
    watch=note_sources.before(profile,served.owner_chat)
    request={'review':True,'review_id':body['id'],'text':body['content'],'model':model,'archive_credential':body['archive_credential'],'memory_context':os.environ.get('NOCHEH_MEMORY_CONTEXT','legacy'),
             'session_id':'review-'+body['id'],'prompts':body.get('prompts') or {},'owner':True,'chat_id':served.owner_chat,'user_id':served.owner_user() or '',
             'note_sources':watch['sources'],**transport}
    from .security_transport import isolated_enabled,scoped_transport
    module='services.hermes.assistant_turn'
    if isolated_enabled():
        from .isolated_profile import prepare
        from .profile_config import inherited_config,read,preferences
        from .environment import agent_key
        prepare(profile)
        effective,_=inherited_config(profile,read(profile/'config.yaml'))
        request.update(scoped_transport(body['archive_credential'],transport['api_mode']))
        request['preferences']=preferences(effective)
        env['AGENT_KEY']=agent_key();module='services.hermes.security_client'
    from .usage import STOPS,record
    from .security_client import child_cause
    ops=None
    try:
        try:result=subprocess.run([sys.executable,'-m',module],input=json.dumps(request).encode(),
                                  stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env,timeout=220,cwd=Path(__file__).resolve().parents[2])
        except subprocess.TimeoutExpired:
            # A review stopped at its time limit reports nothing else; count it so its failure shows.
            record('memory_review',None,model,True,reason='timed_out');raise
        if result.returncode or len(result.stdout)>1024*1024:
            # The bridge's cause, such as the launcher's refusal; the child's other output is never kept or logged.
            cause=child_cause(result.stderr) if result.returncode else 'review_output_limit'
            failed(result.returncode,cause)
            record('memory_review',None,model,True,reason='nocheh_error',cause=cause)
            # The bridge reports a cause only when the launcher refused the turn or could not be reached, both before
            # any output: no turn ran.
            if result.returncode and cause and not result.stdout:raise LaunchRefused('review_launch_refused')
            raise RuntimeError('review_worker_failed')
        value=json.loads(result.stdout)
        if isinstance(value,dict):
            reason,cause=value.pop('failure_reason',None),value.pop('failure_cause',None)
            used,counts=value.pop('usage',None),value.pop('review_counts',None)
            # A review that reached its input limit before it changed a note runs again by itself, so that is no failure
            # yet. After its last try it is given up, which is one, also when a safety change stopped that try (ADR-0463).
            given_up=body.get('final_attempt') is True and reason in STOPS
            record('memory_review',used,model,value.get('state')!='done',reason='interrupted' if given_up else reason,
                   cause=None if given_up else cause,again=reason=='input_limit' and body.get('final_attempt') is False)
            if value.get('state')!='done':unfinished(value.get('state'),reason,cause,used,counts)
            if value.get('state')=='failed':value.update(credit_code(cause))
            # The memory operations the review asked for, so a note it rewrote keeps that note's sources.
            found=value.pop('memory_ops',None);ops=found if isinstance(found,list) else None
        return value
    finally:
        # Also after a failed or stopped review: its notes may have changed before it stopped.
        note_sources.after(profile,watch,{'by':'review','review':body['id']},ops)
