"""Keep Honcho's learning through a model outage (ADR-0461).

Honcho gives a learning task up for good on the first answer it gets from a failing provider, and never runs it again.
Here learning waits instead: no new model work starts until the wait is over, while deletions go on. A task that still
fails is run again a few times by itself, in small groups. Only failures from here on carry the mark that allows it:
learning again costs money, so older ones wait for the owner's Retry."""
import contextvars
import functools
import json
import sys
import time

# A learning task that failed for good: how often, and when it last did. And whether the owner has seen that
# (provenance.py). Honcho's own code never reads either.
FAILED,SEEN='_nocheh_failed','_nocheh_seen'
# The gateway's words for a spending limit (meter.py): not the task's fault, so it waits as long as it takes.
SPENT=('monthly_spend_limit_reached','monthly_thinking_limit_reached','monthly_budget_exhausted','pilot_budget_exhausted')
# Its word for a provider account out of credit or at its limit (ADR-0485). No fault of the task's either, but credit can be
# back at any minute, so the waits start short and grow as in any outage.
NO_CREDIT='provider_out_of_credit'
LONGEST=3600
# How often a task may meet an outage before it counts as failed: with the waits between them, about half an hour.
TRIES=6
# How long a failed task rests before it runs again by itself: after its first failure, its second and so on, then never.
RESTS=('10 minutes','1 hour','6 hours','24 hours')
AGAIN_EVERY,AGAIN_LIMIT=300,10

def chain(error):
    seen=[]
    while error is not None and error not in seen: seen.append(error);error=error.__cause__
    return seen

def answered(cause):
    # Honcho's own errors carry a status too; only one with the answer itself says what the provider did.
    return isinstance(getattr(cause,'status_code',None),int) and getattr(cause,'response',None) is not None

def outage(error,unreachable):
    """The seconds to wait (None when unsaid) and whether the task's own tries count, or None when this is no outage."""
    for cause in filter(answered,chain(error)):
        status,response,said=cause.status_code,cause.response,str(cause)
        if any(word in said for word in SPENT): return LONGEST,False
        if NO_CREDIT in said: return None,False
        if response.headers.get('X-Should-Retry')=='false' or not (status>=500 or status in (408,429)): return None
        try: seconds=max(1,int(response.headers.get('Retry-After')))
        except (TypeError,ValueError): seconds=None
        return seconds,True
    return (None,True) if unreachable(error) else None

def refused(error):
    """The request itself was refused, so asking again gets the same answer."""
    return any(400<=cause.status_code<500 and cause.status_code not in (408,409,425,429) for cause in filter(answered,chain(error)))

class Pause:
    """Whether model work waits. Failures that meet the same outage together start one wait; each new failure after a wait doubles the next."""
    def __init__(self,clock=time.monotonic): self.clock,self.until,self.streak=clock,0,0
    def active(self): return self.clock()<self.until
    def begin(self,seconds=None):
        now=self.clock()
        if not self.active(): self.streak+=1
        elif seconds is None: return
        self.until=max(self.until,now+min(LONGEST,seconds or 60*2**min(self.streak-1,6)))
    def worked(self):
        if not self.active(): self.streak=0

def say(event,**fields): print(json.dumps({'event':event,**fields}),file=sys.stderr,flush=True)

def bind_claims(modules,exempt,pause,false,both):
    """While it waits, Honcho takes no model work: its own seam for a paused tenant, wherever it takes work."""
    original=modules[0].not_paused_clause
    @functools.wraps(original)
    def clause(tenant,task):
        rest=original(tenant,task)
        if not pause.active() or isinstance(task,str) and task in exempt: return rest
        waits=false() if isinstance(task,str) else task.in_(exempt)
        return waits if rest is None else both(waits,rest)
    for module in modules: module.not_paused_clause=clause

class NotReady(Exception):
    """Embeddings still fail, and nothing was paid to learn that: the task's own tries do not count."""

def bind_learning(module,embed,pause):
    """Honcho embeds what it learned only after the model was paid to learn it. So after a failure one word is embedded first:
    while embeddings fail, or their spending limit is used up, learning waits and pays for nothing."""
    learn=module.process_representation_tasks_batch
    @functools.wraps(learn)
    async def run(messages,*args,**kwargs):
        if messages and pause.streak:
            try: await embed('ready')
            except Exception as error: raise NotReady(str(error)) from error
        return await learn(messages,*args,**kwargs)
    module.process_representation_tasks_batch=run

def bind_told(asking,names,module,step,unreachable):
    """Honcho goes on without a word when a part of a task met an error: a summary whose model call failed is not saved, and
    learning is not saved for one of its observers, as a memory wall, when it was for another. Its task counts as done. In
    an outage that error reaches the worker instead, so the task waits and runs again like all other learning."""
    met=contextvars.ContextVar('nocheh_told_'+step,default=None)
    def telling(original):
        @functools.wraps(original)
        async def run(*args,**kwargs):
            try: return await original(*args,**kwargs)
            except Exception as error:
                if met.get() is not None: met.get().append(error)
                raise
        return run
    for name in names: setattr(asking,name,telling(getattr(asking,name)))
    whole=getattr(module,step)
    @functools.wraps(whole)
    async def run(*args,**kwargs):
        errors=[];token=met.set(errors)
        try: made=await whole(*args,**kwargs)
        finally: met.reset(token)
        lost=next((error for error in errors if outage(error,unreachable) is not None),None)
        if lost is not None: raise lost
        return made
    setattr(module,step,run)

_FAILED_TASK=" WHERE id=:id AND processed AND error IS NOT NULL AND task_type IN ('representation','summary')"
MARK_SQL=("UPDATE queue SET payload=payload||jsonb_build_object('"+FAILED+"',jsonb_build_object('times',"
          "coalesce((payload->'"+FAILED+"'->>'times')::int,0)+1,'at',now()))"+_FAILED_TASK)
UNMARK_SQL="UPDATE queue SET payload=payload-'"+FAILED+"'::text"+_FAILED_TASK
_TIMES="(payload->'"+FAILED+"'->>'times')::int"
DUE_SQL=("processed AND error IS NOT NULL AND task_type IN ('representation','summary') AND payload ? '"+FAILED+"' AND "
         "(payload->'"+FAILED+"'->>'at')::timestamptz<=now()-CASE "+_TIMES+' '
         +' '.join(f"WHEN {times} THEN interval '{rest}'" for times,rest in enumerate(RESTS,1))+" ELSE interval '100 years' END")
AGAIN_SQL=("UPDATE queue SET processed=false,error=NULL,payload=payload-'_retry_attempts'::text-'"+SEEN+"'::text WHERE id IN (SELECT id FROM queue WHERE "
           +DUE_SQL+' ORDER BY id LIMIT :limit FOR UPDATE SKIP LOCKED)')

def bind_failures(module,exempt,pause,unreachable,text,clock=time.monotonic):
    manager=module.QueueManager
    handle,done,claim,process=manager._handle_processing_error,manager.mark_queue_items_as_processed,manager.get_and_claim_work_units,module.process_item
    looked=[clock()]

    @functools.wraps(handle)
    async def failed(self,error,items,key,context):
        met=None if not items or items[0].task_type in exempt else outage(error,unreachable)
        if met is not None:
            seconds,counts=met
            pause.begin(seconds)
            say('memory_learning_waits',seconds=round(max(0,pause.until-pause.clock())))
            if not counts or isinstance(error,NotReady): return True
            try:
                tries=await self._get_work_unit_retry_attempts(key)+1
                if tries<TRIES:
                    await self._set_work_unit_retry_attempts(key,tries)
                    return True
            except Exception as problem:
                say('memory_learning_try_uncounted',kind=type(problem).__name__)
                return True
        released=await handle(self,error,items,key,context)
        if not released and items:
            # One refused now is asked no more, also when an earlier failure of it had been marked.
            try:
                async with module.service_db('nocheh_failed_learning') as db:
                    await db.execute(text(UNMARK_SQL if refused(error) else MARK_SQL),{'id':items[0].id})
                    await db.commit()
            except Exception as problem: say('memory_learning_unmarked',kind=type(problem).__name__)
        return released

    @functools.wraps(done)
    async def finished(self,items,key):
        # Only learning shows that the model answers: a dream swallows its errors, and other work may ask nothing.
        if items and items[0].task_type=='representation': pause.worked()
        return await done(self,items,key)

    @functools.wraps(claim)
    async def claimed(self):
        if clock()-looked[0]>=AGAIN_EVERY and not pause.active():
            looked[0]=clock()
            try:
                async with module.service_db('nocheh_learning_again') as db:
                    again=(await db.execute(text(AGAIN_SQL),{'limit':AGAIN_LIMIT})).rowcount
                    await db.commit()
                if again: say('memory_learning_again',tasks=again)
            except Exception as problem: say('memory_learning_not_again',kind=type(problem).__name__)
        return await claim(self)

    @functools.wraps(process)
    async def item(queued):
        # Honcho's payloads allow no key of others.
        if {FAILED,SEEN}&set(queued.payload or ()): queued.payload={key:value for key,value in queued.payload.items() if key not in (FAILED,SEEN)}
        return await process(queued)

    manager._handle_processing_error,manager.mark_queue_items_as_processed,manager.get_and_claim_work_units=failed,finished,claimed
    module.process_item=item
