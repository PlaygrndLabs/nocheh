import pg from 'pg';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {secret} from '../config.js';
import {failureSummary} from '../http.js';
import {closedStates} from './store.js';

/**
 * Optional expiry of Inngest's own run history and telemetry, Nocheh's spent
 * workflow publication records and run links, broker model-call events and
 * guard invalidation notes, superseded Honcho context summaries, and guard
 * fragments of already prepared sources. Nocheh
 * receipts, the workflow registry and Inngest's queue state are never removed.
 * Zero, the default, keeps every row.
 */
export function retentionDays(value=process.env.NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS??'0'):number {
  if(!/^\d{1,4}$/.test(value)||Number(value)>3650)throw Error('invalid_workflow_history_retention');
  return Number(value);
}

export const prunedTables=['traces','function_runs','function_finishes','events','event_batches','trace_runs','worker_connections'] as const;
export type Pruned=Record<typeof prunedTables[number],number>;
/**
 * Remove one bounded batch of run records older than the cutoff from every
 * table but `spans` and `history`. An event is kept while any run it triggered
 * is still recorded. Inngest stores `timestamp without time zone` columns in
 * UTC and the `trace_runs` and `worker_connections` times as Unix
 * milliseconds; a run that has not ended records a negative `ended_at`.
 */
export async function pruneWorkflowHistory(client:pg.ClientBase,cutoff:Date,batch=2000):Promise<Pruned> {
  if(!Number.isSafeInteger(batch)||batch<1)throw Error('invalid_retention_batch');
  const utc=`($1::timestamptz AT TIME ZONE 'UTC')`,count=async(sql:string,values:unknown[]=[cutoff,batch])=>(await client.query(sql,values)).rowCount??0;
  const traces=await count(`DELETE FROM traces WHERE ctid IN (SELECT ctid FROM traces WHERE "timestamp"<${utc} LIMIT $2)`,[cutoff,batch*20]);
  const function_runs=await count(`DELETE FROM function_runs WHERE ctid IN (SELECT r.ctid FROM function_runs r WHERE r.run_started_at<${utc}
    AND NOT EXISTS (SELECT 1 FROM history h WHERE h.run_id=r.run_id AND h.created_at>=${utc})
    AND NOT EXISTS (SELECT 1 FROM function_finishes f WHERE f.run_id=r.run_id AND f.created_at>=${utc}) LIMIT $2)`);
  const function_finishes=await count(`DELETE FROM function_finishes WHERE ctid IN (SELECT ctid FROM function_finishes WHERE created_at<${utc} LIMIT $2)`);
  const events=await count(`DELETE FROM events WHERE ctid IN (SELECT e.ctid FROM events e WHERE e.received_at<${utc}
    AND NOT EXISTS (SELECT 1 FROM function_runs r WHERE r.event_id=e.internal_id) LIMIT $2)`);
  const event_batches=await count(`DELETE FROM event_batches WHERE ctid IN (SELECT ctid FROM event_batches WHERE executed_at<${utc} LIMIT $2)`);
  const trace_runs=await count(`DELETE FROM trace_runs WHERE ctid IN (SELECT t.ctid FROM trace_runs t WHERE greatest(t.queued_at,t.started_at,t.ended_at)<$1
    AND NOT EXISTS (SELECT 1 FROM spans s WHERE s.run_id=t.run_id::text AND s.end_time>=to_timestamp($1/1000.0)) LIMIT $2)`,[cutoff.getTime(),batch]);
  const worker_connections=await count(`DELETE FROM worker_connections WHERE ctid IN (SELECT ctid FROM worker_connections
    WHERE disconnected_at IS NOT NULL AND greatest(disconnected_at,recorded_at,inserted_at)<$1 LIMIT $2)`,[cutoff.getTime(),batch]);
  return {traces,function_runs,function_finishes,events,event_batches,trace_runs,worker_connections};
}

/** Repeat bounded batches until one removes nothing, pausing so live writes keep priority. */
async function drain<T extends Record<string,number>>(prune:()=>Promise<T>,pause:number):Promise<T> {
  let total:T|undefined;
  for(;;) {
    const pruned=await prune();
    total=total?Object.fromEntries(Object.entries(total).map(([key,count])=>[key,count+pruned[key]!])) as T:pruned;
    if(Object.values(pruned).every(count=>!count))return total;
    await delay(pause);
  }
}
/** The time a run began, as the start of its id: Inngest's run ids are ULIDs, 48 bits of Unix milliseconds first. */
function runIdTime(at:Date):{text:string;bytes:Buffer} {
  const digits='0123456789ABCDEFGHJKMNPQRSTVWXYZ',ms=at.getTime();
  return {text:Array.from({length:10},(_,index)=>digits[Math.floor(ms/32**(9-index))%32]).join(''),bytes:Buffer.from(ms.toString(16).padStart(12,'0'),'hex')};
}
/**
 * Remove the `spans` or `history` of runs whose newest row precedes the cutoff; a
 * run that is still active keeps all of its rows. It walks the runs that began
 * before the cutoff once, in the order of their ids, and deletes them by their
 * counted rows, about `batch` at a time. Runs hold a few rows or thousands (400
 * looks at most, `coordinatedFunctions`), so a batch of 2,000 runs could hold a
 * million rows: it outlasted the statement limit, and so did every later pass,
 * on the same runs (ADR-0478).
 */
async function expireRuns(client:pg.ClientBase,table:'spans'|'history',cutoff:Date,pause:number,batch=5000):Promise<number> {
  const began=runIdTime(cutoff),[old,first,until]=table==='spans'?['end_time<$1','',began.text]:[`created_at<($1::timestamptz AT TIME ZONE 'UTC')`,Buffer.alloc(0),began.bytes];
  for(let after:unknown=first,removed=0;;) {
    const found=(await client.query(`SELECT run_id,bool_and(${old}) AS idle,count(*)::int AS rows FROM ${table} WHERE run_id>$2 AND run_id<$3 GROUP BY run_id ORDER BY run_id LIMIT 50`,
      [cutoff,after,until])).rows as {run_id:unknown;idle:boolean;rows:number}[];
    if(!found.length)return removed;
    after=found.at(-1)!.run_id;
    const idle=found.filter(run=>run.idle);
    while(idle.length) {
      const runs=[idle[0]!.run_id];
      for(let rows=idle.shift()!.rows;idle.length&&rows+idle[0]!.rows<=batch;)rows+=idle[0]!.rows,runs.push(idle.shift()!.run_id);
      removed+=(await client.query(`DELETE FROM ${table} WHERE run_id=ANY($2) AND ${old}`,[cutoff,runs])).rowCount??0;
      await delay(pause);
    }
  }
}
/** Remove everything past the cutoff. */
export async function expireWorkflowHistory(client:pg.ClientBase,cutoff:Date,pause=200):Promise<Pruned&{spans:number;history:number}> {
  const spans=await expireRuns(client,'spans',cutoff,pause),history=await expireRuns(client,'history',cutoff,pause);
  return {spans,history,...await drain(()=>pruneWorkflowHistory(client,cutoff),pause)};
}

export type PrunedRecords={workflow_outbox:number;workflow_runs:number};
/**
 * Remove Nocheh's own publication records and Inngest run links that can no
 * longer be used: those of a superseded dispatch, and those of a workflow closed
 * before the cutoff. The publisher and run-receipt check read only the current
 * dispatch of an open workflow, and every reopening moves to a new dispatch.
 * The workflow registry and effect receipts are never removed; they carry
 * permanent deduplication and exclude repeated effects.
 */
export async function pruneWorkflowRecords(client:pg.ClientBase,cutoff:Date,batch=2000):Promise<PrunedRecords> {
  if(!Number.isSafeInteger(batch)||batch<1)throw Error('invalid_retention_batch');
  const closed=closedStates.map(state=>`'${state}'`).join(',');
  const outbox=await client.query(`DELETE FROM workflow_outbox WHERE ctid IN (SELECT o.ctid FROM workflow_outbox o JOIN workflow_registry w ON w.id=o.workflow_id
    WHERE (o.dispatch<w.dispatch AND coalesce(o.published_at,o.created_at)<$1 OR w.state IN (${closed}) AND w.updated_at<$1)
    AND (o.lease_until IS NULL OR o.lease_until<now()) LIMIT $2)`,[cutoff,batch]);
  const runs=await client.query(`DELETE FROM workflow_runs WHERE ctid IN (SELECT r.ctid FROM workflow_runs r JOIN workflow_registry w ON w.id=r.workflow_id
    WHERE (r.dispatch<w.dispatch AND r.seen_at<$1 OR w.state IN (${closed}) AND w.updated_at<$1) LIMIT $2)`,[cutoff,batch]);
  return {workflow_outbox:outbox.rowCount??0,workflow_runs:runs.rowCount??0};
}
export const expireWorkflowRecords=(client:pg.ClientBase,cutoff:Date,pause=200)=>drain(()=>pruneWorkflowRecords(client,cutoff),pause);

export type PrunedTelemetry={model_effects:number;guard_invalidations:number};
/**
 * Remove operational telemetry nothing reads after the window: the broker's
 * per-call `model.request` security events (their timings feed only the stage
 * breakdown of replies inside the window) and guard invalidation notes, which
 * record an epoch advance and are never read. Action and tool effects stay in
 * the security log: they are the owner's audit of approvals and outcomes.
 */
export async function pruneTelemetry(client:pg.ClientBase,cutoff:Date,batch=5000):Promise<PrunedTelemetry> {
  if(!Number.isSafeInteger(batch)||batch<1)throw Error('invalid_retention_batch');
  const effects=await client.query(`DELETE FROM security_events WHERE ctid IN (SELECT ctid FROM security_events
    WHERE kind='model.request' AND created_at<$1 LIMIT $2)`,[cutoff,batch]);
  const invalidations=await client.query(`DELETE FROM guard_invalidations WHERE ctid IN (SELECT ctid FROM guard_invalidations
    WHERE created_at<$1 LIMIT $2)`,[cutoff,batch]);
  return {model_effects:effects.rowCount??0,guard_invalidations:invalidations.rowCount??0};
}
export const expireTelemetry=(client:pg.ClientBase,cutoff:Date,pause=200)=>drain(()=>pruneTelemetry(client,cutoff),pause);

export type PrunedSummaries={memory_contexts:number;memory_results:number};
/**
 * Remove spent Honcho context summaries from derived storage. Each context read
 * records Honcho's output (`memory_result`) and its bounded `memory_context`
 * with a guarded copy, and uses them only in the call that records them; a
 * later identical read reuses or recreates them. A summary younger than
 * `before` is kept, so a read still in progress is never touched. A block of facts
 * is kept with its raw output (ADR-0261): the model opens its facts by the record's
 * id from stored history, and a retired message is found through it.
 */
export async function pruneMemorySummaries(derived:pg.ClientBase,before:Date,batch=200):Promise<PrunedSummaries> {
  if(!Number.isSafeInteger(batch)||batch<1)throw Error('invalid_retention_batch');
  await derived.query('BEGIN');
  try {
    const ids=(await derived.query(`SELECT d.id FROM derived_artifacts d WHERE d.kind='memory_context' AND d.operation_id LIKE 'native-context:%:bounded'
      AND d.created_at<$1 AND NOT coalesce(d.provenance->'configuration' ? 'facts_digest',false)
      AND NOT EXISTS (SELECT 1 FROM runtime_prepared_inputs p WHERE p.source_id='derived_artifacts:'||d.id) LIMIT $2 FOR UPDATE`,[before,batch])).rows.map(row=>String(row.id));
    const sources=ids.map(id=>'derived_artifacts:'+id);
    for(const table of ['guard_activations','guard_fragments','guard_revisions','guard_sources'])
      await derived.query(`DELETE FROM ${table} WHERE ${table==='guard_sources'?'id':'source_id'}=ANY($1::text[])`,[sources]);
    const contexts=await derived.query('DELETE FROM derived_artifacts WHERE id=ANY($1::text[])',[ids]);
    // A full representation goes with its bounded summary, or alone when no summary was saved from it.
    const results=await derived.query(`DELETE FROM derived_artifacts WHERE ctid IN (SELECT d.ctid FROM derived_artifacts d
      WHERE d.kind='memory_result' AND d.operation_id LIKE 'native-context:%' AND d.created_at<$1
      AND NOT EXISTS (SELECT 1 FROM derived_artifacts b WHERE b.operation_id=d.operation_id||':bounded') LIMIT $2)`,[before,batch]);
    await derived.query('COMMIT');
    return {memory_contexts:contexts.rowCount??0,memory_results:results.rowCount??0};
  } catch(error){await derived.query('ROLLBACK').catch(()=>{});throw error;}
}
export const expireMemorySummaries=(derived:pg.ClientBase,before:Date,pause=200)=>drain(()=>pruneMemorySummaries(derived,before),pause);

export type PrunedFragments={guard_fragments:number};
/**
 * Remove guard fragments of sources that already have a published guarded
 * revision. Fragments only let an interrupted preparation resume without
 * repeating detector calls; a source with an active revision is never prepared
 * again, so they are never read. A fragment younger than `before` is kept, so a
 * preparation that is still finishing keeps its own checkpoints.
 */
export async function pruneGuardFragments(derived:pg.ClientBase,before:Date,batch=5000):Promise<PrunedFragments> {
  if(!Number.isSafeInteger(batch)||batch<1)throw Error('invalid_retention_batch');
  const fragments=await derived.query(`DELETE FROM guard_fragments WHERE ctid IN (SELECT f.ctid FROM guard_fragments f
    JOIN guard_sources s ON s.id=f.source_id WHERE s.active_revision IS NOT NULL AND f.created_at<$1 LIMIT $2)`,[before,batch]);
  return {guard_fragments:fragments.rowCount??0};
}
export const expireGuardFragments=(derived:pg.ClientBase,before:Date,pause=200)=>drain(()=>pruneGuardFragments(derived,before),pause);

/** A database still starting after a restart takes no connection yet: try again every `pause` up to `attempts` times, so
 *  the day's pass is not lost to the restart (it runs once at start, then daily). The last refusal is thrown. */
export async function connectWhenReady<T>(connect:()=>Promise<T>,attempts=15,pause=60000):Promise<T> {
  for(let attempt=1;;attempt++) {
    try{return await connect();}catch(error){if(attempt>=attempts)throw error;await delay(pause);}
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  let days=0;
  try{days=retentionDays();}catch{console.error(JSON.stringify({event:'workflow_history_retention',state:'invalid'}));process.exit(1);}
  if(!days){console.log(JSON.stringify({event:'workflow_history_retention',state:'off'}));process.exit(0);}
  // Exit at once: PostgreSQL's shutdown waits for open sessions, and an
  // interrupted batch is its own transaction, so it simply rolls back.
  for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>process.exit(0));
  // Each store connects with its own role; one unavailable store does not stop the others.
  const connect=async(role:string,database:string,password:string)=>{
    const client=new pg.Client({host:'127.0.0.1',user:role,database,password:secret(password),
      application_name:'nocheh-workflow-retention',options:'-c statement_timeout=60000 -c client_connection_check_interval=1000'});
    // A dropped session (PostgreSQL restarting after a crash) fails the run in progress; without a listener it would end
    // this worker, and nothing starts it again until the database container restarts.
    client.on('error',()=>{});
    try{await client.connect();}catch(error){await client.end().catch(()=>{});throw error;}
    return client;
  };
  const run=async(event:string,expire:(clients:pg.Client[])=>Promise<Record<string,number>>,...stores:[string,string,string][])=>{
    const clients:pg.Client[]=[];
    try {
      for(const [role,database,password] of stores)clients.push(await connectWhenReady(()=>connect(role,database,password)));
      console.log(JSON.stringify({event,state:'pruned',days,...await expire(clients)}));
    } catch(error) {console.error(JSON.stringify({event,state:'unavailable',code:failureSummary(error).code}));}
    finally {for(const client of clients)await client.end().catch(()=>{});}
  };
  for(;;) {
    const cutoff=new Date(Date.now()-days*86400000);
    await run('workflow_history_retention',([client])=>expireWorkflowHistory(client!,cutoff),['nocheh_inngest','nocheh_inngest','INNGEST_POSTGRES_PASSWORD']);
    await run('workflow_record_retention',([client])=>expireWorkflowRecords(client!,cutoff),['nocheh_control','nocheh_control','NOCHEH_CONTROL_PASSWORD']);
    await run('telemetry_retention',([client])=>expireTelemetry(client!,cutoff),['nocheh_control','nocheh_control','NOCHEH_CONTROL_PASSWORD']);
    // The derived runtime role cannot delete, so this local worker uses the administrator role.
    await run('memory_summary_retention',([derived])=>expireMemorySummaries(derived!,new Date(Date.now()-3600000)),
      ['nocheh','nocheh_derived','POSTGRES_PASSWORD']);
    await run('guard_fragment_retention',([derived])=>expireGuardFragments(derived!,new Date(Date.now()-3600000)),
      ['nocheh','nocheh_derived','POSTGRES_PASSWORD']);
    // Expiry is measured in days, so one check per day is enough.
    await delay(86400000);
  }
}
