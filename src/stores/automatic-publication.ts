import type pg from 'pg';
import {carriesForward,type GuardBinding} from './guards.js';

/** Call while holding guard_state FOR UPDATE, the same lock used by reply admission. A reply, an operation's follow-up turn
 *  (ADR-0212), a browser or a scheduled run counts in its own epoch. A background job's running run counts while its binding carries to `binding`, except for a
 *  `quiet` change, a reaction or an automatic learning revision, which it goes on across (ADR-0208). */
export async function foregroundReplyActive(db:Pick<pg.PoolClient,'query'>,binding:GuardBinding,quiet=false):Promise<boolean> {
  if((await db.query(`SELECT 1 FROM dispatches WHERE state='running'
    AND binding->>'generation'=$1 AND (binding->>'epoch')::bigint=$2
    UNION ALL SELECT 1 FROM action_continuations WHERE state='running'
    AND binding->>'generation'=$1 AND (binding->>'epoch')::bigint=$2
    UNION ALL SELECT 1 FROM managed_runs WHERE state='running' AND lease_until>now() AND channel<>'background'
    AND binding->>'generation'=$1 AND (binding->>'epoch')::bigint=$2 LIMIT 1`,[binding.generation,binding.epoch])).rowCount)return true;
  if(quiet)return false;
  const jobs=(await db.query(`SELECT binding FROM managed_runs WHERE channel='background' AND state='running' AND lease_until>now()
    AND binding->>'generation'=$1`,[binding.generation])).rows;
  for(const run of jobs)if(await carriesForward(db,run.binding,binding))return true;
  return false;
}

/** Whether a notes review runs in the owner's profile of `binding`'s epoch (ADR-0387). A quiet change waits for it as for a
 *  reply: its new epoch refuses the review's next model call, and a review cut after it wrote a note can never be confirmed,
 *  so it stays uncertain and loses the rest of its notes. Only a row the agent was asked about in the last five minutes
 *  counts, so a lost one never holds a change for good; a review runs for at most a few minutes. */
export async function notesReviewRunning(db:Pick<pg.PoolClient,'query'>,binding:GuardBinding):Promise<boolean> {
  return !!(await db.query(`SELECT 1 FROM native_review_jobs WHERE state='running' AND NOT paused AND updated_at>now()-interval '5 minutes'
    AND binding->>'generation'=$1 AND (binding->>'epoch')::bigint=$2 LIMIT 1`,[binding.generation,binding.epoch])).rowCount;
}
