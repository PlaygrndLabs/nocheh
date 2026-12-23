import type pg from 'pg';
import {requestWorkflow} from '../workflows/store.js';

/** Learn these sources again as they are now, an edited message by its last revision whichever one is named here (ADR-0474).
 *  Each ask is a job of its own, so one asked while another runs is not lost. */
export async function requestIngest(db:pg.PoolClient,sources:Iterable<string>):Promise<void> {
  for(const source of new Set(sources))await requestWorkflow(db,'honcho','ingest:'+source,await nextRequest(db));
}
// Never 1, which is the number of a job asked for without one.
const nextRequest=async(db:pg.PoolClient)=>Number((await db.query("SELECT nextval('memory_ingest_requests')+1 AS value")).rows[0].value);

/** Take live writes out of memory one by one: each gets a job that forgets it in the engine with what rests on it, and the
 *  rest of its session stays (ADR-0357). `removed` when their words must not stay anywhere, rather than replaced by an
 *  edit: then memory is not read until those jobs are done (ADR-0461). */
export async function retireWrites(db:pg.PoolClient,receipts:readonly string[],removed=false):Promise<void> {
  const retired=(await db.query(`UPDATE memory_ingestion_receipts SET retired_at=now() WHERE id=ANY($1::text[]) AND retired_at IS NULL
    RETURNING id,generation,session_id,session_key`,[receipts])).rows;
  for(const row of retired) {
    await db.query('INSERT INTO memory_write_deletions(receipt_id,workspace,session_id,session_key,removed) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
      [row.id,row.generation,row.session_id,row.session_key,removed]);
    await requestWorkflow(db,'honcho','unwrite:'+row.id);
  }
}
/** Writes an edit replaced left memory as an earlier text, which a summary may still repeat. Once that text may not stay
 *  either, as when the message itself is removed, they are forgotten again as removed ones. */
export async function removeReplacedWrites(db:pg.PoolClient,receipts:readonly string[]):Promise<void> {
  const again=(await db.query(`UPDATE memory_write_deletions d SET removed=true,state='pending',completed_at=NULL WHERE d.receipt_id=ANY($1::text[]) AND NOT d.removed
    AND EXISTS (SELECT 1 FROM memory_sessions s WHERE s.workspace=d.workspace AND s.session_id=d.session_id) RETURNING d.receipt_id AS id`,[receipts])).rows;
  for(const row of again)await requestWorkflow(db,'honcho','unwrite:'+row.id,await nextRequest(db));
}
