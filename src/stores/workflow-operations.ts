import type pg from 'pg';
import {blockingPublications} from './publications.js';
import {canonical} from '../archive.js';
import {HttpError,string} from '../http.js';
import type {RuntimeCall} from '../runtime.js';
import {observation,type Observation,type WorkflowOperation} from '../workflows/pipeline.js';
import {enterFamily,leaveFamily,releaseOperation,requestWorkflow,type ExecutionAuthority,type WorkflowFamily} from '../workflows/store.js';
import type {StorageServices} from './services.js';
import type {GuardBinding} from './guards.js';
import {nativeReconcileLimit} from './native-review.js';
import {terminalLearningCodes} from './learning-engine.js';
import {albumSettleMs} from './albums.js';
import {factsLearningOn} from './facts-learning.js';
import {advanceReactionEpoch} from './reaction-state.js';
import {outsideChat,ownerChat,preparedMemberChat,settleChat} from '../assistant-policy.js';

const waiting=(stage='admission',reason='prerequisite',delay=30000)=>observation('waiting',stage,0,Date.now()+delay,reason);
/** How often a paused notes review looks again; a resume never waits for it. */
export const pausedReviewLook=3600000;
const superseded=new Set(['native_review_missing','learning_job_missing','guard_context_changed','audience_context_changed','memory_context_retired','memory_refresh_required','learned_memory_not_found','memory_receipt_retired','memory_receipt_missing']);
const pending=new Set(['guard_transition_pending','guard_preparation_pending','guard_source_pending','derivative_selection_pending','learning_context_pending','learning_job_busy','learning_publication_pending','native_review_busy','memory_sync_busy','memory_session_rebuilt']);

/** Initial replies and their prerequisites, and the jobs people approved; every other storage family shares the background slot. */
export const foregroundFamilies:ReadonlySet<WorkflowFamily>=new Set(['preparation','telegram','browser','schedules','actions','background']);
export const backgroundFamilies=(families:Iterable<WorkflowFamily>)=>new Set([...families].filter(family=>!foregroundFamilies.has(family)));

/** How long after the last live operation imported history keeps to the background slot (ADR-0440). */
export const historyQuietMs=300000;
/** How long a live operation waits in the process for a slot imported history holds before it asks the engine again. */
const liveWaitMs=30000;
/** Imported history refused a slot asks again after 20-30 s (ADR-0444): spread, so the messages an import brought together
 *  do not keep asking together and one of them is nearly always there to take a freed slot, and seldom, as the engine
 *  stores every ask. */
export const historyRetryMs=20000;
const historyRetry=()=>Math.round(historyRetryMs*(1+Math.random()/2));

/** Bound admission before borrowing any pool connection, including nested publication work. `later` names the work of a
 *  foreground family that no reply waits for, such as preparing a message an import brought (ADR-0440): while live work
 *  ran in the last `quietMs` it is admitted as background work, so live work keeps a slot; when all is quiet it may take
 *  both, and a live operation that then finds both taken waits here for the first one free. */
export function boundStorageOperations(operations:Partial<Record<WorkflowFamily,WorkflowOperation>>,maximum=2,
  later:((family:WorkflowFamily,job:string)=>Promise<boolean>)|null=null,quietMs=historyQuietMs) {
  if(!Number.isSafeInteger(maximum)||maximum<1||maximum>2)throw Error('invalid_storage_workflow_concurrency');
  let active=0,history=0,liveAt=-Infinity;
  // At most one live callback waits for the background slot. A historical
  // retry hint cannot reserve an idle slot while its Inngest step is asleep.
  let backgroundWaiter:{start:()=>void;old:boolean}|null=null;
  // At most one live operation waits for a slot imported history holds; it takes the next free one before anything else.
  let liveWaiter:{start:()=>void}|null=null;
  const quiet=()=>Date.now()-liveAt>=quietMs;
  const handoff=(waiter:'live'|'background',timeoutMs:number,start:()=>Promise<Observation>,refused:()=>Observation,old=false)=>
    new Promise<Observation>((resolve,reject)=>{
      const entry={start:()=>{clearTimeout(timeout);void start().then(resolve,reject);},old};
      const timeout=setTimeout(()=>{
        if(waiter==='live'&&liveWaiter===entry)liveWaiter=null;
        if(waiter==='background'&&backgroundWaiter===entry)backgroundWaiter=null;
        resolve(refused());
      },timeoutMs);
      if(waiter==='live')liveWaiter=entry;else backgroundWaiter=entry;
    });
  return Object.fromEntries(Object.entries(operations).map(([family,operation])=>[family,async(...args:Parameters<WorkflowOperation>)=>{
    // Initial replies must retain one admission slot while memory derivation
    // and reviews run in the background. No pool connection is held while waiting.
    const foreground=foregroundFamilies.has(family as WorkflowFamily);
    const old=foreground&&!!later&&await later(family as WorkflowFamily,args[0]),immediate=foreground&&!old;
    const limit=immediate?maximum:Math.max(1,maximum-1);
    const run=async()=>{
      active++;if(old)history++;
      try{return await operation(...args);}finally{
        active--;if(old)history--;
        if(active<maximum&&liveWaiter){const next=liveWaiter;liveWaiter=null;next.start();}
        else if(backgroundWaiter&&(active<Math.max(1,maximum-1)||backgroundWaiter.old&&active<maximum&&quiet())) {
          const next=backgroundWaiter;backgroundWaiter=null;next.start();
        }
      }
    };
    if(immediate) {
      liveAt=Date.now();
      if(active<limit)return run();
      const refused=()=>waiting('admission','receipt_pending',2000);
      // Asking the engine again would queue behind every waiting import run, so the slot an import frees comes here.
      return history&&!liveWaiter?handoff('live',liveWaitMs,run,refused):refused();
    }
    if(old&&!liveWaiter&&active<maximum&&quiet())return run();
    if(active<limit&&!backgroundWaiter&&!liveWaiter)return run();
    const refuse=()=>waiting('admission','receipt_pending',old?historyRetry():10000);
    if(backgroundWaiter)return refuse();
    // This is a bounded handoff within an already admitted Inngest step, not
    // another retry loop. No database connection is borrowed while waiting.
    // One pending callback of each kind plus at most two operations leaves
    // worker slots free under the pipeline's worker concurrency limit.
    return handoff('background',1000,run,refuse,old);
  }])) as Partial<Record<WorkflowFamily,WorkflowOperation>>;
}

/** Epochs that change nothing a correction sweep checks, so a sweep keeps its place across them (ADR-0361): an automatic
 *  learning revision rewords a Fact, which no Honcho write and no message's learning rests on; and Honcho keeps earlier
 *  reactions as evidence, while a reaction asks the archive pass again on purpose. Any other epoch starts the sweep over. */
const carriedEpochs={honcho:['learning','reaction'],memory_review:['learning']} as const;

/** The family's sweep at the binding's epoch, made when missing. A new sweep starts where the newest earlier one stands
 *  when only carried epochs came after it, instead of from the first page; else from the first page. */
export async function sweepRow(db:Pick<pg.PoolClient,'query'>,binding:GuardBinding,family:keyof typeof carriedEpochs,lock=false) {
  const read=async()=>(await db.query(`SELECT * FROM learning_refresh_sweeps WHERE installation_generation=$1 AND guard_epoch=$2 AND family=$3${lock?' FOR UPDATE':''}`,
    [binding.generation,binding.epoch,family])).rows[0];
  const row=await read();if(row)return row;
  const prior=(await db.query(`SELECT * FROM learning_refresh_sweeps WHERE installation_generation=$1 AND family=$2 AND guard_epoch<$3
    ORDER BY guard_epoch DESC LIMIT 1`,[binding.generation,family,binding.epoch])).rows[0];
  const carried=!!prior&&Number((await db.query(`SELECT count(*)::int AS n FROM guard_quiet_epochs WHERE generation=$1 AND epoch>$2 AND epoch<=$3
    AND reason=ANY($4::text[])`,[binding.generation,prior.guard_epoch,binding.epoch,carriedEpochs[family]])).rows[0].n)===binding.epoch-Number(prior.guard_epoch);
  await db.query(`INSERT INTO learning_refresh_sweeps(installation_generation,guard_epoch,family,source_after_sequence,learned_after,stage)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[binding.generation,binding.epoch,family,...carried?[prior.source_after_sequence,prior.learned_after,prior.stage]:[0,'','sources']]);
  return await read();
}

export function storageWorkflowOperations(s:StorageServices,call:RuntimeCall):Partial<Record<WorkflowFamily,WorkflowOperation>> {
  const control=s.stores.control;
  const submit=async(family:WorkflowFamily,job:string,generation:number)=>{
    const db=await control.connect();try{await db.query('BEGIN');await requestWorkflow(db,family,job,generation);await db.query('COMMIT');}
    catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  };
  const fenced=async(family:WorkflowFamily,authority:ExecutionAuthority,run:()=>Promise<Observation>)=>{
    const db=await control.connect();let held=false;
    try{held=await enterFamily(db,family,authority.owner,authority.epoch);return held?await run():waiting('admission','owner_paused');}
    finally{await releaseOperation(db,async()=>{if(held)await leaveFamily(db,family);});}
  };
  /** Honcho keeps one workspace across guard epochs. After an epoch, a bounded sweep
   * rechecks written evidence and rebuilds only the sessions holding writes that became invalid. */
  const validate=async(authority:ExecutionAuthority)=>fenced('honcho',authority,async()=>{
    const binding=await s.guards.state();
    if((await control.query(`SELECT 1 FROM guard_publications WHERE ${blockingPublications} LIMIT 1`)).rowCount)throw new HttpError(409,'guard_transition_pending');
    await control.query("UPDATE memory_generations SET state='retired' WHERE installation_generation<>$1 AND state<>'retired'",[binding.generation]);
    const row=await sweepRow(control,binding,'honcho');
    if(row.stage==='done')return observation('completed','sync');
    // Only written sources are checked: learned notes are never written to Honcho (ADR-0348).
    const page=await s.memory.sweep(row.stage==='sources'?row.learned_after:'',binding);
    const stage=page.done?'done':'sources',after=page.done?'':page.after;
    await s.guards.assertCurrent(binding);
    const saved=await control.query(`UPDATE learning_refresh_sweeps SET stage=$3,learned_after=$4,updated_at=now()
      WHERE installation_generation=$1 AND guard_epoch=$2 AND family='honcho' AND stage=$5 AND learned_after=$6`,
      [binding.generation,binding.epoch,stage,after,row.stage,row.learned_after]);
    if(!saved.rowCount)throw new HttpError(409,'memory_sync_busy');
    return stage==='done'?observation('completed','sync'):waiting('sync','prerequisite',100);
  });
  /** The correction sweep and the deletion of a replaced session are what end a memory pause after an owner change
   * (native-memory.ts correcting). Each step works at the epoch current when it runs, but the epoch can move during a
   * step, as on a reaction, which asks for no sweep of its own. Closing the job then would leave memory paused with
   * nothing left to end it, so the step runs again instead (ADR-0339). */
  const holding=async(step:()=>Promise<Observation>)=>{
    try{return await step();}
    catch(error){if(error instanceof HttpError&&error.code==='guard_context_changed')return waiting('sync','prerequisite',1000);throw error;}
  };
  /** Persist bounded sweep progress alongside deterministic requests in control. */
  const refresh=async(family:'memory_review',authority:ExecutionAuthority)=>fenced(family,authority,async()=>{
    const binding=await s.guards.state(),db=await control.connect();
    try {
      await db.query('BEGIN');
      const state=(await db.query('SELECT mode,epoch FROM guard_state WHERE singleton FOR SHARE')).rows[0];
      if(Number(state.epoch)!==binding.epoch||state.mode!==binding.mode)throw new HttpError(409,'guard_context_changed');
      if((await db.query(`SELECT 1 FROM guard_publications WHERE ${blockingPublications} LIMIT 1`)).rowCount)throw new HttpError(409,'guard_transition_pending');
      const row=await sweepRow(db,binding,family,true);
      let stage=row.stage,after=row.source_after_sequence,learnedAfter=row.learned_after;
      if(stage==='sources') {
        const sources=await s.archive.page(String(after),25);
        for(const source of sources) {
          // As at capture, wire batches are transport evidence: their updates are prepared and reviewed on their own.
          if(source.kind==='telegram_wire')continue;
          await requestWorkflow(db,'preparation',source.reference.id,binding.epoch);
          await requestWorkflow(db,family,'source:'+source.reference.id,binding.epoch);
        }
        after=sources.at(-1)?.sequence??after;if(sources.length<25)stage='done';
      }
      await db.query(`UPDATE learning_refresh_sweeps SET stage=$4,source_after_sequence=$5,learned_after=$6,updated_at=now()
        WHERE installation_generation=$1 AND guard_epoch=$2 AND family=$3`,[binding.generation,binding.epoch,family,stage,after,learnedAfter]);
      await db.query('COMMIT');return stage==='done'?observation('completed','sync'):waiting('sync','prerequisite',100);
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  });
  const sourceReady=async(id:string):Promise<{source:Awaited<ReturnType<typeof s.archive.captured>>;binding:GuardBinding}|Observation>=>{
    const source=await s.archive.captured(id),binding=await s.guards.state();
    if(!await s.access.space(source.reference)) {
      // Button presses, import manifests and wire batches belong to no conversation and never will, so there is nothing to learn.
      // A reaction can still find its message's conversation, so it waits.
      const observed=await s.access.relationships.describe(source.reference);
      return observed.audience||observed.reaction?waiting('review','prerequisite'):observation('skipped','review',0,Date.now(),'no_conversation');
    }
    if(!await s.access.canLearn(source.reference,binding))return observation('denied','review',0,Date.now(),'consent_required');
    // Nocheh's own cards, notices and reminders are kept but not learned (ADR-0256). Checked here, after canLearn, so a card
    // is still context for the owner's reply to it; a review already waiting for one is withdrawn.
    const skip=await s.access.notLearned(source.reference);
    if(skip){await s.reviews.withdraw(source.reference);return observation('skipped','review',0,Date.now(),skip);}
    const ready=await s.preparation.status(id);if(ready.state==='failed')return ready;
    if(ready.state!=='completed')return waiting(ready.stage,'prerequisite',Math.max(1000,ready.next_attempt-Date.now()));
    return {source,binding};
  };
  const operations:Partial<Record<WorkflowFamily,WorkflowOperation>>={
    organization:async(job,authority)=>{
      if(!/^(proposal|learning):[a-f0-9]{64}$/.test(job))return observation('failed','admission');
      return fenced('organization',authority,async()=>{
        const result=await s.knowledge.process(job);
        if(result.state==='waiting'||result.state==='queued')return waiting('organization',result.reason?.includes('turn')||result.reason?.includes('reply')?'receipt_pending':'prerequisite',2000);
        if(result.state==='review')return observation('completed','review',0,Date.now(),'approval_required');
        if(result.state==='cancelled')return observation('cancelled','organization');
        if(result.state==='failed')return observation('failed','organization',0,Date.now(),'workflow_execution_failed');
        if(result.state==='stale'||result.state==='undone')return observation('skipped','organization',0,Date.now(),'superseded');
        if(result.state==='applied'||result.state==='noop')return observation('completed','organization');
        throw new HttpError(503,'invalid_organization_outcome');
      });
    },
    // A job id `continue:<action>` is an approved operation's follow-up turn in the chat that asked; others are event ids.
    // A job id `ask:<id>` answers the owner's ask about a member (step 4b).
    telegram:(id,authority)=>id.startsWith('continue:')?s.continuations.run(id.slice(9),authority):id.startsWith('ask:')?s.memberAskTurns.run(id.slice(4),authority):
      s.telegram.run(id,authority),
    browser:(id,authority)=>s.browser.run(id,authority),
    schedules:(id,authority)=>s.scheduled.operation(id,authority),
    background:(id,authority)=>s.jobs.operation(id,authority),
    actions:async(id,authority)=>{
      const result=await s.telegramActions.run(id,authority);
      // The approval card, if any, then says the message was sent, or that it was not and why.
      if(['completed','cancelled','denied'].includes(result.state))await s.actionCommands.settle('telegram',id).catch(()=>{});
      return result;
    },
    preparation:async(job,authority)=>{
      const match=/^reprocess:([a-f0-9]{64})$/.exec(job);
      if(match) {
        const result=await s.reprocessing.run(match[1]!,s.detectorVersion,s.detect,authority);
        const row=(await control.query('SELECT state,attempts,error_code FROM reprocess_jobs WHERE id=$1',[match[1]])).rows[0];
        return result?observation('completed','transcription',row.attempts):row.error_code==='invalid_transcription_response'?
          observation('failed','transcription',row.attempts):waiting('transcription','receipt_pending',2000);
      }
      if(!/^[a-f0-9]{64}$/.test(job))return observation('failed','admission');
      // Someone Nocheh doesn't serve costs no download and no model call. Skipping is final, so a chat this process has
      // not loaded yet (one recorded a moment ago) is looked up again first.
      const captured=await s.archive.captured(job);await settleChat(captured);
      // A member's own private chat that is open now is prepared too (step 4); it stays outside every other reader.
      if(outsideChat(s.access.policy(),captured)&&!await preparedMemberChat(s.access.policy(),captured))return observation('skipped','admission',0,Date.now(),'not_allowed');
      const before=await s.preparation.status(job);if(before.state==='completed'||before.state==='failed'||before.next_attempt>Date.now()+30000)return before;
      return s.preparation.run(job,async(ref,app)=>Buffer.from(string((await call('source.file',{app,file_id:ref})).bytes_base64,70*1024*1024),'base64'),s.detectorVersion,s.detect,authority);
    },
    memory_review:async(job,authority)=>{
      if(job==='refresh')return refresh('memory_review',authority);
      const reaction=/^reactions:(\d{1,15})$/.exec(job);
      if(reaction)return fenced('memory_review',authority,async()=>{
        const db=await control.connect();
        try {
          await db.query('BEGIN');const advanced=await advanceReactionEpoch(db,Number(reaction[1]));await db.query('COMMIT');
          return advanced?observation('completed','review'):waiting('review','receipt_pending',2000);
        }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
      });
      const match=/^(source|native|interpret):([a-f0-9]{64})$/.exec(job);if(!match)return observation('failed','admission');
      const kind=match[1],id=match[2]!;
      if(kind==='source')return fenced('memory_review',authority,async()=>{
        const ready=await sourceReady(id);if('state' in ready)return ready;
        // Imported history is learned by long-term memory only: a memory-notes review of every old message costs far more than it adds.
        const notes=ready.source.origin!=='import'?await s.reviews.queue(ready.source.reference):null;
        await s.learning.renew(ready.source.reference);
        // Honcho writes each source once; a later guard epoch only asks for sources it never wrote.
        if(!await s.memory.ingested(id))await submit('honcho','source:'+id,ready.binding.epoch);
        // A source this step kept out of the owner's notes says why: it still went to group memory and learning above.
        await s.guards.assertCurrent(ready.binding);return observation('completed','review',0,Date.now(),notes?.left_out??null);
      });
      if(kind==='interpret') {
        const attempts=async()=>Number((await control.query('SELECT attempts FROM interpretation_jobs WHERE id=$1',[id])).rows[0].attempts);
        try{await s.learning.run(id,text=>s.detect(text,true),authority);}
        catch(error) {
          // The saved reasoning result is reused on retry, so an unusable one closes the workflow; so does an input too large to ask.
          if(error instanceof HttpError&&terminalLearningCodes.has(error.code))return observation('failed','review',await attempts(),Date.now(),error.code==='learning_query_limit'?'input_limit':'invalid_model_output');
          // An epoch landed mid-run: the job is asked again under it now, and this workflow closes as superseded.
          if(error instanceof HttpError&&error.code==='guard_context_changed')
            await fenced('memory_review',authority,async()=>{await s.learning.renewJob(id);return observation('completed','review');});
          throw error;
        }
        return observation('completed','review',await attempts());
      }
      let row=await s.reviews.inspect(id);
      // A review the agent confirmed changed nothing, with no attempt left, ended failed: its task ends as skipped and says
      // why, since there is nothing to repeat or check (ADR-0344).
      const ended=(review:typeof row)=>observation('skipped','review',review.attempts,Date.now(),review.error_code);
      // A paused review does nothing until the owner resumes it, and a resume opens a new workflow that starts at once
      // (ADR-0376), so this one only looks again hourly. Each look is engine history kept on disk (ADR-0382).
      if(row.paused)return waiting('review','owner_paused',pausedReviewLook);
      if(row.state==='done')return observation('completed','review',row.attempts);
      if(row.state==='failed')return ended(row);
      if(row.state==='pending') {
        // A review queued before its source stopped being learned (such as a card queued before send classes) never runs,
        // nor one for a message whose sender is no longer allowed there.
        const stop=await s.reviews.unwanted(row.source_reference);
        if(stop)return fenced('memory_review',authority,async()=>{await s.reviews.withdraw(row.source_reference);return observation('skipped','review',0,Date.now(),stop);});
        try {
          if(canonical(row.binding)!==canonical(await s.guards.state())) {
            // A newer epoch renews a waiting review (never started, or failed without changing notes) where it waits,
            // instead of closing it for the next sweep to queue again.
            const renewed=await fenced('memory_review',authority,async()=>(await s.reviews.queue(row.source_reference)).ids.includes(id)?
              observation('running','review'):observation('skipped','review',0,Date.now(),'superseded'));
            if(renewed.state!=='running')return renewed;
            row=await s.reviews.inspect(id);
          }
          // A copy whose messages another source's review holds unchanged never runs once every fragment of that one started (ADR-0373).
          const copy=await fenced('memory_review',authority,async()=>await s.reviews.withdrawCovered(id)?
            observation('skipped','review',0,Date.now(),'superseded'):observation('running','review'));
          if(copy.state==='skipped')return copy;
          // A native note review can hold this background slot for minutes. Give
          // current primary-memory writes their first attempt before starting it.
          // Started/uncertain reviews must still reconcile their existing effect.
          await s.guards.assertCurrent(row.binding);
          const initial=(await control.query(`SELECT 1 FROM memory_ingestion_receipts r JOIN memory_generations g ON g.id=r.generation
            JOIN memory_engine_connection c ON c.singleton AND c.attached
            WHERE g.installation_generation=$1 AND g.state<>'retired' AND r.retired_at IS NULL
            AND r.state='pending' AND r.attempts=0 AND r.error_code IS NULL AND r.next_attempt<=now() LIMIT 1`,
            [row.binding.generation])).rowCount;
          if(initial)return waiting('review','prerequisite',10000);
          // Hermes runs one native review at a time, so a waiting review doesn't ask while another is running.
          if((await control.query(`SELECT 1 FROM native_review_jobs WHERE state='running' AND id<>$1 AND updated_at>now()-interval '10 minutes' LIMIT 1`,[id])).rowCount)
            return waiting('review','prerequisite',15000);
          if(row.next_attempt<=new Date())await s.reviews.run(id,authority);
        }catch(error) {
          // An epoch that lands while a waiting review is renewed, checked or started renews it on the next look, instead of closing it.
          if(error instanceof HttpError&&['guard_context_changed','audience_context_changed'].includes(error.code))return waiting('review','guard_pending',2000);
          throw error;
        }
        row=await s.reviews.inspect(id);
      }
      else if(row.next_attempt<=new Date()){await s.reviews.run(id,authority);row=await s.reviews.inspect(id);}
      // Uncertain native effects are observed under the same identity. Inngest
      // schedules reconciliation; no timer or fresh execution identity retries it.
      // After a bounded number of observations the review stays uncertain and its workflow closes.
      if(row.state==='failed')return ended(row);
      if(row.state==='ambiguous'&&row.reconciliations>=nativeReconcileLimit)return observation('ambiguous','reconcile',row.attempts,Date.now(),'native_review_unconfirmed');
      return observation(row.state==='done'?'completed':row.state==='running'?'running':'waiting',
        row.state==='ambiguous'?'reconcile':'review',row.attempts,Math.max(Date.now()+1000,row.next_attempt.getTime()),row.state==='done'?null:'receipt_pending');
    },
    honcho:async(job,authority)=>{
      const connection=(await control.query('SELECT attached FROM memory_engine_connection WHERE singleton')).rows[0];
      if(!connection.attached)return waiting('sync','prerequisite',60000);
      if(job==='refresh')return holding(()=>validate(authority));
      const match=/^(source|ingest|projection|receipt|reconcile|generation|context|delete|unwrite|retire|relearn):([a-f0-9]{64})$/.exec(job);if(!match)return observation('failed','admission');
      const kind=match[1],id=match[2]!;
      if(kind==='source'||kind==='ingest')return fenced('honcho',authority,async()=>{
        const ready=await sourceReady(id);if('state' in ready)return ready;
        // An edit waits until its message has had no newer edit for a while, so a burst of edits is learned once (ADR-0357).
        const settling=await s.memory.editSettling(ready.source.reference);if(settling>0)return waiting('sync','prerequisite',settling);
        const queued=await s.memory.queueSource(ready.source.reference);if(!queued.length)return observation('skipped','sync',0,Date.now(),'consent_required');
        const space=await s.access.space(ready.source.reference),audience=space===ownerChat(s.access.policy())?'owner':space;
        const selected=queued.find(value=>value.audience===audience);if(!selected)return observation('failed','sync');
        // Learning waits for this source's own sessions, not for the whole workspace.
        if(!await s.memory.settled(selected.receipts))return waiting('sync','prerequisite');
        // Imported history is read and summarized by Honcho, without a learning question about each old message. A pin of
        // Nocheh's own card, notice or reminder alone asks none either, and says why, as its notes review step does.
        if(ready.source.origin==='import')return observation('completed','sync');
        // With Facts learning off (ADR-0422), long-term memory still learns the message above; no learning question is asked.
        if(!await factsLearningOn(control))return observation('completed','sync',0,Date.now(),'facts_off');
        // A photo album is learned once, by its lead, after every part arrived and was prepared; the other parts ask
        // nothing (ADR-0377).
        const album=await s.learning.albumParts(ready.source.reference,ready.binding);
        if(album.parts.length>1&&album.parts[0]!.id!==ready.source.reference.id)return observation('completed','sync',0,Date.now(),'album_part');
        if(album.parts.length>1) {
          if(album.settling)return waiting('sync','prerequisite',albumSettleMs);
          for(const part of album.parts.slice(1)) {
            const prepared=await s.preparation.status(part.id);
            if(prepared.state!=='completed'&&prepared.state!=='failed')return waiting(prepared.stage,'prerequisite',Math.max(1000,prepared.next_attempt-Date.now()));
          }
        }
        const asked=await s.learning.request(ready.source.reference,selected.workspace,selected.audience);
        return observation('completed','sync',0,Date.now(),asked===null?'nocheh_message':null);
      });
      // Learned notes are no longer written; a job queued before that only takes an earlier write away (ADR-0348).
      if(kind==='projection')return fenced('honcho',authority,async()=>{await s.memory.retractProjection(id);return observation('completed','sync');});
      if(kind==='generation')return fenced('honcho',authority,async()=>{
        const ready=await s.memory.observe(id);if(!ready)return waiting('sync','prerequisite');
        await s.memory.requestPrefetch(id);return observation('completed','sync');
      });
      // A one-shot prefetch requested when Honcho finished new work for a conversation; nothing refreshes on a timer.
      if(kind==='context')return fenced('honcho',authority,async()=>{await s.memory.prefetch(id);return observation('completed','sync');});
      if(kind==='delete')return holding(async()=>await s.memory.deleteSession(id,authority)?observation('completed','sync'):waiting('sync','prerequisite',1000));
      // An edit's earlier write leaves Honcho by itself, once Honcho has finished learning from it (ADR-0357).
      if(kind==='unwrite')return holding(async()=>await s.memory.forgetWrite(id,authority)?observation('completed','sync'):waiting('sync','prerequisite',15000));
      if(kind==='retire')return await s.memory.retireWorkspace(id,authority)?observation('completed','sync'):waiting('sync','prerequisite',1000);
      // The owner asked to learn this session again; a session already rebuilt since then has nothing left to do.
      if(kind==='relearn')return fenced('honcho',authority,async()=>{await s.memory.relearnSession(id);return observation('completed','sync');});
      const load=async()=>{const row=(await control.query('SELECT state,attempts,next_attempt,retired_at FROM memory_ingestion_receipts WHERE id=$1',[id])).rows[0];
        if(!row)throw new HttpError(404,'memory_receipt_missing');return row;};
      let row=await load();if(row.state==='done')return observation('completed','sync',row.attempts);
      if(row.retired_at&&row.state!=='uncertain')return observation('skipped','sync',row.attempts,Date.now(),'superseded');
      if(row.next_attempt>new Date())return observation('waiting','sync',row.attempts,row.next_attempt.getTime(),'prerequisite');
      try {
        // A write found absent returns to pending, so even a reconcile job writes it again.
        if(row.state==='uncertain')await fenced('honcho',authority,async()=>{
          const done=await s.memory.reconcileReceipt(id);
          if(!done)await control.query("UPDATE memory_ingestion_receipts SET next_attempt=now()+interval '60 seconds' WHERE id=$1 AND state='uncertain'",[id]);
          return observation(done?'completed':'waiting','reconcile',row.attempts,Date.now()+60000,'receipt_pending');
        });
        else await s.memory.syncReceipt(id,authority);
      }catch(error){row=await load();if(row.state!=='uncertain')throw error;}
      row=await load();return observation(row.state==='done'?'completed':'waiting',row.state==='uncertain'?'reconcile':'sync',row.attempts,
        Math.max(Date.now()+1000,row.next_attempt.getTime()),row.state==='done'?null:'receipt_pending');
    },
  };
  // Preparing a message an import brought, its files read and its secrets checked, is old history no reply waits for: it
  // yields its slots to live work, as its secret checks already wait behind those for replies (ADR-0440). An event's
  // origin never changes, so each one is looked up once.
  const imported=new Map<string,boolean>();
  const later=async(family:WorkflowFamily,job:string)=>{
    if(family!=='preparation'||!/^[a-f0-9]{64}$/.test(job))return false;
    let known=imported.get(job);
    if(known===undefined) {
      // A lookup that fails leaves the work where it was; the operation itself meets the same store.
      const row=(await s.archive.pool.query("SELECT origin='import' AS imported FROM events WHERE id=$1",[job]).catch(()=>null))?.rows[0];
      if(!row)return false;
      if(imported.size>=20000)imported.clear();
      imported.set(job,known=row.imported===true);
    }
    return known;
  };
  return boundStorageOperations(Object.fromEntries(Object.entries(operations).map(([family,operation])=>[family,async(...args:Parameters<WorkflowOperation>)=>{
    try{return await operation(...args);}catch(error){
      if(error instanceof HttpError) {
        // A reply is never dropped for a newer epoch: it is rebuilt under the current one.
        if(family==='telegram'&&['guard_context_changed','audience_context_changed'].includes(error.code))return waiting('admission','guard_pending',2000);
        if(superseded.has(error.code))return observation('skipped','admission',0,Date.now(),'superseded');
        // A message removed for good as off the record leaves nothing for its waiting work to do (ADR-0456).
        const id=error.code==='source_not_found'?/[a-f0-9]{64}/.exec(args[0])?.[0]:undefined;
        // A job is named by its message, or by its own id: a learning question, a notes review or a memory write.
        const named=id?(await control.query(`SELECT source_reference->>'id' AS event FROM interpretation_jobs WHERE id=$1
          UNION ALL SELECT source_reference->>'id' FROM native_review_jobs WHERE id=$1 UNION ALL SELECT source_reference->>'id' FROM memory_ingestion_receipts WHERE id=$1`,[id])).rows.map(row=>row.event as string):[];
        if(id&&(await s.retirements.purged([id,...named])).size)return observation('skipped','admission',0,Date.now(),'superseded');
        if(pending.has(error.code))return waiting('admission',error.code.includes('guard')?'guard_pending':'prerequisite');
        if(error.code==='learning_consent_required')return observation('denied','review',0,Date.now(),'consent_required');
        if(error.code==='workflow_owner_changed')return waiting('admission','owner_paused');
      }
      throw error;
    }
  }])),2,later);
}
