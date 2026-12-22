import type pg from 'pg';
import type {ArchiveRepository,SourceReference} from './archive.js';
import {requestWorkflow} from '../workflows/store.js';
import {foregroundReplyActive,notesReviewRunning} from './automatic-publication.js';
import {keepNotes} from './notes-epochs.js';

export const reactionStateSchema=`
CREATE TABLE IF NOT EXISTS reaction_states (
 target_id text NOT NULL,actor_id text NOT NULL,mode text NOT NULL CHECK(mode IN ('individual','aggregate')),
 update_id bigint NOT NULL,event_id text NOT NULL,value jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(target_id,actor_id,mode)
);
-- ADR-0252: an app's update order is a number, not always a 64-bit integer. Each value stays as it was.
DO $$BEGIN
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='reaction_states' AND column_name='update_id' AND data_type='bigint') THEN
  ALTER TABLE reaction_states ALTER COLUMN update_id TYPE numeric USING update_id::numeric;
 END IF;
END$$;
`;

/**
 * A reaction change makes contexts built on the earlier reaction state stale, so it advances the
 * guard epoch. A new epoch revokes every reply credential, so while a reply is running the
 * advance waits in a workflow instead of discarding that reply; current state is read live meanwhile.
 * Returns false when it was deferred.
 */
export async function advanceReactionEpoch(db:pg.PoolClient,deferredAt?:number):Promise<boolean> {
  const guard=(await db.query('SELECT i.generation,g.epoch,g.mode FROM installation i CROSS JOIN guard_state g WHERE i.singleton AND g.singleton FOR UPDATE OF g')).rows[0];
  const epoch=Number(guard.epoch);
  // Any later epoch already invalidated what this reaction changed.
  if(deferredAt!==undefined&&epoch>deferredAt)return true;
  // A background job's run goes on across it (ADR-0208), so only replies, browser and scheduled runs hold it, and a running
  // notes review (ADR-0387).
  const binding={generation:guard.generation,epoch,mode:guard.mode};
  if(await foregroundReplyActive(db,binding,true)||await notesReviewRunning(db,binding)) {
    await requestWorkflow(db,'memory_review','reactions:'+epoch);return false;
  }
  const next=Number((await db.query('UPDATE guard_state SET epoch=epoch+1 WHERE singleton RETURNING epoch')).rows[0].epoch);
  // A reaction change hides no message, it only retires the earlier reaction state, so waiting
  // approvals carry across this epoch (ADR-0200). An automatic learning revision is recorded the same
  // way (learned.ts). Work that hides a message or replaces what the owner or a guard set must advance
  // its own, unrecorded epoch.
  await db.query("INSERT INTO guard_quiet_epochs(generation,epoch,reason) VALUES($1,$2,'reaction') ON CONFLICT DO NOTHING",[guard.generation,next]);
  // Every chat keeps its Hermes notes across it too (ADR-0292).
  await keepNotes(db,next,'all');
  // Honcho keeps earlier reactions as evidence, so a reaction change never rechecks Honcho writes. Nor does it ask for an
  // archive pass (ADR-0462): the reaction is learned as any new message is, and learning or a notes review that waits, or
  // was cut off, renews itself. With a pass for each, none ever ended in a chat where people react often.
  return true;
}

/** Current state is indexed in control; every delivered update remains immutable in archive. */
export class ReactionStateRepository {
  constructor(readonly archive:ArchiveRepository,readonly control:pg.Pool){}
  private async observation(eventId:string) {
    return (await this.archive.pool.query(`SELECT o.operation,o.metadata->'reaction' AS reaction,
      target.target_id,coalesce(actor.target_id,'') AS actor_id
      FROM source_observations o
      JOIN source_relations target ON target.event_id=o.event_id AND target.kind='reaction_to'
      LEFT JOIN source_relations actor ON actor.event_id=o.event_id AND actor.kind='authored_by'
      WHERE o.event_id=$1`,[eventId])).rows[0];
  }
  async capture(db:pg.PoolClient,reference:SourceReference):Promise<void> {
    const row=await this.observation(reference.id);
    if(!row||!['reaction_change','reaction_counts'].includes(row.operation))return;
    const reaction=row.reaction,sequence=Number(reaction?.sequence),mode=row.operation==='reaction_counts'?'aggregate':'individual';
    if(!Number.isSafeInteger(sequence)||sequence<0||mode==='individual'&&!row.actor_id)return;
    const value=mode==='aggregate'?reaction.counts:reaction.after;
    if(value===null)return;
    const changed=await db.query(`INSERT INTO reaction_states(target_id,actor_id,mode,update_id,event_id,value)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(target_id,actor_id,mode) DO UPDATE
      SET update_id=$4,event_id=$5,value=$6,updated_at=now()
      WHERE reaction_states.update_id<$4 RETURNING event_id`,[row.target_id,row.actor_id,mode,sequence,reference.id,JSON.stringify(value)]);
    if(changed.rowCount)await advanceReactionEpoch(db);
  }
  /** The events among these that are reactions a later one by the same actor (or a later count) replaced: isCurrent() is
   * false for exactly these. Two reads for any number of events. */
  async staleAmong(eventIds:readonly string[]):Promise<Set<string>> {
    const wanted=[...new Set(eventIds)];
    if(!wanted.length)return new Set();
    const rows=(await this.archive.pool.query(`SELECT DISTINCT ON (o.event_id) o.event_id,o.operation,target.target_id,coalesce(actor.target_id,'') AS actor_id
      FROM source_observations o
      JOIN source_relations target ON target.event_id=o.event_id AND target.kind='reaction_to'
      LEFT JOIN source_relations actor ON actor.event_id=o.event_id AND actor.kind='authored_by'
      WHERE o.event_id=ANY($1::text[]) AND o.operation IN ('reaction_change','reaction_counts') ORDER BY o.event_id,target.target_id,actor.target_id`,[wanted])).rows;
    if(!rows.length)return new Set();
    const modes=rows.map(row=>row.operation==='reaction_counts'?'aggregate':'individual');
    const states=new Map((await this.control.query(`SELECT s.target_id,s.actor_id,s.mode,s.event_id FROM reaction_states s
      JOIN unnest($1::text[],$2::text[],$3::text[]) AS k(target_id,actor_id,mode) ON s.target_id=k.target_id AND s.actor_id=k.actor_id AND s.mode=k.mode`,
      [rows.map(row=>row.target_id),rows.map(row=>row.actor_id),modes])).rows.map(row=>[`${row.target_id}\n${row.actor_id}\n${row.mode}`,row.event_id as string]));
    return new Set(rows.filter((row,index)=>states.get(`${row.target_id}\n${row.actor_id}\n${modes[index]}`)!==row.event_id).map(row=>row.event_id as string));
  }
  async isCurrent(reference:SourceReference):Promise<boolean> {
    const row=await this.observation(reference.id);
    if(!row||!['reaction_change','reaction_counts'].includes(row.operation))return true;
    const state=(await this.control.query('SELECT event_id FROM reaction_states WHERE target_id=$1 AND actor_id=$2 AND mode=$3',
      [row.target_id,row.actor_id,row.operation==='reaction_counts'?'aggregate':'individual'])).rows[0];
    return state?.event_id===reference.id;
  }
}
