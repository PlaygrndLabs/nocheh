import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {HttpError,object} from '../http.js';
import {NO_CREDIT} from '../security/out-of-credit.js';
import {closeEvent} from './one-time-keys.js';
import {workflowIdentity} from '../workflows/client.js';
import {hash} from '../workflows/store.js';
import {workflowDetail,workflowView} from '../workflows/owner.js';

/** All relations in this view are control metadata. Source references are links, never SQL joins to content.
 *  The owner's ask about a member (`ask:<id>`, step 4b) closes on its own and tells the owner, so the page offers no
 *  Cancel or Retry for it: neither would reach its record (owner_member_asks).
 *  An unclear operation or send that was closed (ADR-0218) counts as done when the owner said it ran, else as skipped.
 *  An uncertain notes review's workflow counts as uncertain only while its review still is and no later workflow took
 *  it over: done when the review finished later, else skipped (ADR-0324). A review that ended failed, which changed
 *  nothing, is skipped, with its error code as the reason (ADR-0344).
 *  Every join is one equality Postgres can hash, with no sub-select per row: an OR join made System › Health compare
 *  each task with each managed run, and a per-row sub-select inflated the plan's cost until Postgres spent seconds
 *  compiling it (JIT) on a busy install. */
export const storageWorkflowOwnerSchema=`
CREATE OR REPLACE VIEW workflow_observations AS
SELECT w.id,w.family,w.job_id,w.version,w.generation,w.state AS registry_state,w.revision,w.dispatch,
 w.created_at,w.created_at::text AS created_cursor,w.updated_at,w.owner_epoch,o.owner,o.admission,
 (w.lease_until>now()) IS TRUE AS active_step,
 coalesce(k.source_reference->>'id',l.source_reference->>'id',d.event_id,c.event_id,CASE WHEN m.channel='browser' THEN m.event_id END,a.source_reference->>'id',t.source_reference->>'id',j.source_reference->>'id',h.source_reference->>'id',
   r.file_reference#>>'{event,id}',CASE WHEN w.family IN ('telegram','preparation') AND w.job_id ~ '^[a-f0-9]{64}$' THEN w.job_id
   WHEN w.family IN ('memory_review','honcho') AND w.job_id ~ '^source:[a-f0-9]{64}$' THEN substring(w.job_id FROM 8) END) AS source_event_id,
 CASE WHEN t.state='ambiguous' AND t.resolution IS NOT NULL THEN CASE t.resolution WHEN 'ran' THEN 'completed' ELSE 'skipped' END
 WHEN a.state='ambiguous' AND a.resolution IS NOT NULL THEN CASE a.resolution WHEN 'ran' THEN 'completed' ELSE 'skipped' END
 WHEN w.family='memory_review' AND w.state='ambiguous' AND w.job_id LIKE 'native:%' AND (j.state IS DISTINCT FROM 'ambiguous'
   OR newest.generation>w.generation)
   THEN CASE WHEN j.state='done' THEN 'completed' ELSE 'skipped' END
 WHEN w.state IN ('completed','failed','skipped','cancelled','ambiguous','denied') THEN w.state
WHEN k.id IS NOT NULL THEN CASE k.state WHEN 'applied' THEN 'completed' WHEN 'undone' THEN 'skipped' WHEN 'stale' THEN 'skipped' WHEN 'review' THEN 'waiting' WHEN 'queued' THEN w.state ELSE k.state END
WHEN d.event_id IS NOT NULL THEN CASE d.state WHEN 'done' THEN 'completed' WHEN 'suppressed' THEN 'skipped' WHEN 'failed' THEN 'retryable_failed' WHEN 'pending' THEN w.state ELSE d.state END
 WHEN c.action_id IS NOT NULL THEN CASE c.state WHEN 'done' THEN 'completed' WHEN 'suppressed' THEN 'skipped' WHEN 'skipped' THEN 'skipped' WHEN 'failed' THEN CASE WHEN c.attempts>=3 THEN 'failed' ELSE 'retryable_failed' END WHEN 'pending' THEN w.state WHEN 'waiting' THEN 'waiting' ELSE c.state END
 WHEN a.id IS NOT NULL THEN CASE a.state WHEN 'done' THEN 'completed' WHEN 'rejected' THEN 'denied' WHEN 'proposed' THEN 'waiting' WHEN 'approved' THEN w.state ELSE a.state END
 WHEN t.id IS NOT NULL THEN CASE t.state WHEN 'done' THEN 'completed' WHEN 'rejected' THEN 'denied' WHEN 'proposed' THEN 'waiting' WHEN 'approved' THEN w.state ELSE t.state END
 WHEN i.id IS NOT NULL THEN CASE WHEN i.state='queued' THEN w.state ELSE i.state END
 WHEN m.event_id IS NOT NULL THEN CASE m.state WHEN 'done' THEN 'completed' WHEN 'interrupted' THEN 'ambiguous' WHEN 'captured' THEN w.state ELSE m.state END
 WHEN j.id IS NOT NULL THEN CASE WHEN j.paused OR j.state='paused' THEN 'waiting' WHEN j.state='done' THEN 'completed' WHEN j.state='failed' THEN 'skipped' WHEN j.state='pending' THEN w.state WHEN j.state='ambiguous' THEN 'waiting' ELSE j.state END
 WHEN h.id IS NOT NULL THEN CASE h.state WHEN 'done' THEN 'completed' WHEN 'uncertain' THEN 'waiting' ELSE w.state END
 WHEN r.state='done' THEN 'completed' ELSE w.state END AS state,
 CASE WHEN j.state='ambiguous' OR h.state='uncertain' THEN 'reconcile'
 WHEN w.stage<>'admission' THEN w.stage WHEN d.event_id IS NOT NULL THEN d.runtime_stage
 WHEN w.family='imports' THEN 'import' WHEN w.family='preparation' THEN 'preparation' WHEN w.family='memory_review' THEN 'review'
 WHEN w.family='organization' THEN 'organization' WHEN w.family='honcho' THEN 'sync' WHEN w.family IN ('actions','tools') THEN 'action' ELSE w.stage END AS stage,
 greatest(w.attempts,coalesce(d.attempts,0),coalesce(c.attempts,0),coalesce(j.attempts,0),coalesce(h.attempts,0),coalesce(r.attempts,0),CASE WHEN t.started_at IS NOT NULL OR m.actor IS NOT NULL THEN 1 ELSE 0 END) AS attempts,
 coalesce(w.next_attempt,d.next_attempt,j.next_attempt,h.next_attempt) AS next_attempt,
 CASE WHEN k.state='review' THEN 'approval_required' WHEN a.state='proposed' OR t.state='proposed' THEN 'approval_required' WHEN j.paused OR j.state='paused' THEN 'owner_paused'
 WHEN j.state='ambiguous' OR h.state='uncertain' THEN 'receipt_pending' WHEN j.state='failed' THEN j.error_code ELSE w.waiting_reason END AS waiting_reason,
 i.total,i.completed,i.duplicates,i.learning_after,
 m.job_id AS native_job_id,m.logical_profile AS native_profile,
 (w.family='organization' AND (w.job_id LIKE 'learning:%' OR coalesce(k.state IN ('queued','waiting','review'),false)) OR w.family IN ('telegram','actions') AND w.job_id NOT LIKE 'ask:%' OR w.family='imports' AND coalesce(i.state='queued',false) OR w.family IN ('browser','schedules') AND coalesce(m.state='captured',false) OR w.family='tools' AND t.id IS NOT NULL OR w.family='memory_review' AND w.job_id LIKE 'native:%' AND coalesce(j.attempts,0)=0) AS domain_controllable,
 (w.family='organization' AND (coalesce(k.state IN ('failed','queued','waiting'),false) OR k.id IS NULL AND NOT EXISTS(SELECT 1 FROM knowledge_proposals linked WHERE linked.source_job_id=substring(w.job_id FROM 10) AND linked.state NOT IN ('failed','queued','waiting'))) OR w.family IN ('telegram','preparation','actions','memory_review','honcho') AND w.job_id NOT LIKE 'ask:%' OR w.family='imports' AND coalesce(i.state='queued',false) OR w.family IN ('browser','schedules') AND coalesce(m.state='captured',false) OR w.family='tools' AND t.id IS NOT NULL) AS retry_supported,
 EXISTS(SELECT 1 FROM workflow_receipts r WHERE r.workflow_id=w.id AND r.state IN ('started','ambiguous','done')) AS receipt_blocked
FROM workflow_registry w JOIN workflow_owners o USING(family)
LEFT JOIN knowledge_proposals k ON w.family='organization' AND w.job_id='proposal:'||k.id
LEFT JOIN interpretation_jobs l ON w.family='organization' AND w.job_id='learning:'||l.id
LEFT JOIN workflow_imports i ON w.family='imports' AND i.id::text=w.job_id
LEFT JOIN dispatches d ON w.family='telegram' AND d.event_id=w.job_id
LEFT JOIN action_continuations c ON w.family='telegram' AND w.job_id='continue:'||c.action_id
LEFT JOIN telegram_action_requests a ON w.family='actions' AND a.id=w.job_id
LEFT JOIN controlled_actions t ON w.family='tools' AND t.id=w.job_id
LEFT JOIN managed_runs m ON m.event_id=CASE WHEN w.family='browser' THEN w.job_id
 WHEN w.family='schedules' AND w.job_id LIKE 'run:%' THEN substring(w.job_id FROM 5) END
 AND m.channel=CASE w.family WHEN 'browser' THEN 'browser' WHEN 'schedules' THEN 'scheduler' END
LEFT JOIN native_review_jobs j ON w.family='memory_review' AND w.job_id='native:'||j.id
LEFT JOIN (SELECT job_id,max(generation) AS generation FROM workflow_registry WHERE family='memory_review' AND job_id LIKE 'native:%'
 GROUP BY job_id) newest ON w.family='memory_review' AND newest.job_id=w.job_id
LEFT JOIN memory_ingestion_receipts h ON w.family='honcho' AND h.id=CASE
 WHEN w.job_id LIKE 'receipt:%' THEN substring(w.job_id FROM 9)
 WHEN w.job_id LIKE 'reconcile:%' THEN substring(w.job_id FROM 11) END
LEFT JOIN reprocess_jobs r ON w.family='preparation' AND w.job_id='reprocess:'||r.id;
CREATE TABLE IF NOT EXISTS workflow_controls (
 workflow_id text NOT NULL REFERENCES workflow_registry(id),revision integer NOT NULL,action text NOT NULL CHECK(action IN ('retry','cancel')),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workflow_id,revision,action)
);
`;

/** Control-only transactions; owner retry never changes a native execution identity. */
export async function controlStorageWorkflow(pool:pg.Pool,principal:Reader,id:string,action:string,input:unknown) {
  admin(principal);workflowIdentity(id);const body=object(input),revision=body.revision;
  if(Object.keys(body).some(k=>k!=='revision')||!['retry','cancel'].includes(action)||!Number.isSafeInteger(revision)||Number(revision)<1)
    throw new HttpError(400,'invalid_workflow_control');
  const db=await pool.connect();
  try {
    await db.query('BEGIN');const row=(await db.query('SELECT * FROM workflow_registry WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(!row)throw new HttpError(404,'workflow_not_found');
    const prior=(await db.query('SELECT 1 FROM workflow_controls WHERE workflow_id=$1 AND revision=$2 AND action=$3',[id,revision,action])).rowCount;
    if(!prior) {
      if(row.revision!==revision)throw new HttpError(409,'workflow_revision_changed');
      if(!(await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended(current_schema()||':workflow:'||$1,803321)) AS held",[row.family])).rows[0].held)
        throw new HttpError(409,'workflow_execution_in_progress');
      const current=workflowView((await db.query('SELECT * FROM workflow_observations WHERE id=$1',[id])).rows[0]);
      if(!current[action==='retry'?'can_retry':'can_cancel'])throw new HttpError(409,'workflow_'+(current.control_reason??'control_unavailable'));
      if((await db.query("SELECT 1 FROM workflow_receipts WHERE workflow_id=$1 AND state IN ('started','ambiguous','done') LIMIT 1",[id])).rowCount)
        throw new HttpError(409,'workflow_receipt_closed');
      const job=row.job_id;
      if(row.family==='organization') {
        const proposals=job.startsWith('proposal:')?[{id:job.slice(9)}]:(await db.query('SELECT id FROM knowledge_proposals WHERE source_job_id=$1 ORDER BY id',[job.slice(9)])).rows;
        for(const proposal of proposals)if(!(await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,803356)) AS held',[proposal.id])).rows[0].held)
          throw new HttpError(409,'workflow_execution_in_progress');
      }
      if(action==='retry') {
        if(row.family==='organization') {
          // Retry the same reviewed/delegated operation. Application independently
          // rechecks current evidence and authority; this never creates approval.
          await db.query(`UPDATE knowledge_proposals SET state='queued',error_code=NULL,revision=revision+1,updated_at=now()
            WHERE state='failed' AND ${job.startsWith('proposal:')?'id':'source_job_id'}=$1`,[job.slice(9)]);
        }
        // A follow-up turn runs again as its next attempt, so an owner retry adds exactly one.
        if(row.family==='telegram'&&job.startsWith('continue:'))await db.query("UPDATE action_continuations SET state='pending',error_code=NULL,next_attempt=now(),updated_at=now() WHERE action_id=$1 AND state='failed'",[job.slice(9)]);
        else if(row.family==='telegram')await db.query("UPDATE dispatches SET next_attempt=now(),revision=revision+1,updated_at=now() WHERE event_id=$1 AND state='failed'",[job]);
        if(row.family==='preparation'&&!job.startsWith('reprocess:'))await db.query("UPDATE attachment_retrievals SET next_attempt=now() WHERE event_id=$1 AND state='failed' AND error_code IS DISTINCT FROM 'import_bytes_pending'",[job]);
        if(row.family==='honcho'&&job.startsWith('receipt:'))await db.query("UPDATE memory_ingestion_receipts SET next_attempt=now() WHERE id=$1 AND state='pending'",[job.slice(8)]);
        if(row.family==='memory_review'&&job.startsWith('native:'))await db.query("UPDATE native_review_jobs SET next_attempt=now() WHERE id=$1 AND state='pending' AND NOT paused",[job.slice(7)]);
        // A file that waited for the provider account's credit says so until it is read, as an album's reply waits for it (ADR-0485).
        await db.query(`UPDATE workflow_registry SET state='queued',dispatch=dispatch+1,next_attempt=now(),waiting_reason=CASE WHEN family='preparation' AND waiting_reason=$2 THEN waiting_reason END,
          lease_token=NULL,lease_until=NULL,revision=revision+1,updated_at=now() WHERE id=$1`,[id,NO_CREDIT]);
        await db.query('INSERT INTO workflow_outbox(id,workflow_id,dispatch) VALUES($1,$2,$3)',[hash(id+':'+(row.dispatch+1)),id,row.dispatch+1]);
      } else {
        let changed=0;
        if(row.family==='organization') {
          if(job.startsWith('proposal:'))changed=(await db.query("UPDATE knowledge_proposals SET state='cancelled',error_code='owner_cancelled',revision=revision+1,updated_at=now() WHERE id=$1 AND state IN ('queued','waiting','review')",[job.slice(9)])).rowCount??0;
          else if(job.startsWith('learning:')) {
            await db.query("UPDATE knowledge_proposals SET state='cancelled',error_code='owner_cancelled',revision=revision+1,updated_at=now() WHERE source_job_id=$1 AND state IN ('queued','waiting','review')",[job.slice(9)]);
            changed=1; // Cancelling before extraction must also prevent later proposals.
          }
        }
        // A running follow-up turn is not cancelled here, like a reply that started.
        if(row.family==='telegram'&&job.startsWith('continue:'))changed=(await db.query("UPDATE action_continuations SET state='cancelled',error_code='owner_cancelled',updated_at=now() WHERE action_id=$1 AND state IN ('pending','waiting','failed')",[job.slice(9)])).rowCount??0;
        else if(row.family==='telegram') {
          await db.query(`INSERT INTO dispatches(event_id,source_reference) SELECT event_id,jsonb_build_object('store','archive','kind','event','id',event_id,'revision',source_revision,'input_hash',payload_hash)
            FROM capture_handoffs WHERE event_id=$1 ON CONFLICT DO NOTHING`,[job]);
          changed=(await db.query("UPDATE dispatches SET state='cancelled',error_code='owner_cancelled',revision=revision+1,updated_at=now() WHERE event_id=$1 AND state='pending' AND attempts=0",[job])).rowCount??0;
        }
        if(row.family==='imports')changed=(await db.query("UPDATE workflow_imports SET state='cancelled',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND state='queued'",[job])).rowCount??0;
        if(row.family==='actions')changed=(await db.query("UPDATE telegram_action_requests SET state='cancelled',error_code='owner_cancelled',revision=revision+1,updated_at=now() WHERE id=$1 AND state IN ('proposed','approved')",[job])).rowCount??0;
        if(row.family==='tools')changed=(await db.query("UPDATE controlled_actions SET state='rejected',error_code='owner_cancelled',revision=revision+1,updated_at=now() WHERE id=$1 AND state IN ('proposed','approved') AND started_at IS NULL",[job])).rowCount??0;
        if(row.family==='browser'||row.family==='schedules'&&job.startsWith('run:')) {
          const event=row.family==='browser'?job:job.slice(4);
          changed=(await db.query("UPDATE managed_runs SET state='cancelled',cancel_requested=true,error_code='owner_cancelled',revision=revision+1,updated_at=now() WHERE event_id=$1 AND state='captured' AND actor IS NULL",[event])).rowCount??0;
          await db.query("UPDATE runtime_turns SET state='closed',closed_at=now() WHERE id=$1 AND state='open'",[event]);
          await closeEvent(db,event,['scheduled','background'],'owner_changed');
        }
        if(row.family==='memory_review'&&job.startsWith('native:'))changed=(await db.query("UPDATE native_review_jobs SET paused=true,state='paused',error_code='owner_cancelled',revision=revision+1,updated_at=now() WHERE id=$1 AND state IN ('pending','paused') AND attempts=0",[job.slice(7)])).rowCount??0;
        if(!changed)throw new HttpError(409,'workflow_domain_changed');
        await db.query("UPDATE workflow_registry SET state='cancelled',next_attempt=NULL,waiting_reason=NULL,lease_token=NULL,lease_until=NULL,revision=revision+1,updated_at=now() WHERE id=$1",[id]);
      }
      await db.query('INSERT INTO workflow_controls(workflow_id,revision,action) VALUES($1,$2,$3)',[id,revision,action]);
    }
    await db.query('COMMIT');
  }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  return workflowDetail(pool,id);
}

/** Retry now every failed task that may be retried, as the owner would one by one; at most 100 a call.
 * Work that changed or started meanwhile is left alone. */
export async function retryFailedWorkflows(pool:pg.Pool,principal:Reader):Promise<{retried:number;skipped:number}> {
  admin(principal);
  const rows=(await pool.query(`SELECT * FROM workflow_observations WHERE state='retryable_failed' OR family='organization' AND state='failed'
    ORDER BY updated_at DESC LIMIT 100`)).rows.map(workflowView).filter(row=>row.can_retry);
  let retried=0;
  for(const row of rows) {
    try{await controlStorageWorkflow(pool,principal,row.id,'retry',{revision:row.revision});retried++;}
    catch(error){if(!(error instanceof HttpError)||error.status!==409&&error.status!==404)throw error;}
  }
  return {retried,skipped:rows.length-retried};
}
