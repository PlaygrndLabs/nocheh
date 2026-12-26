import type pg from 'pg';
import {HttpError} from '../http.js';

/**
 * The owner's switch for Nocheh's own learning (ADR-0422): whether a new message is learned into Facts and People facts,
 * with their "Remember?" cards. Long-term memory learns every message either way. Off, no learning question is asked, a
 * stale one is not asked again, and notes reviews read only the rules the owner wrote. Off by default (ADR-0529).
 */
export type FactsLearning={enabled:boolean;changed_at:string|null;revision:number};

type Queryable=Pick<pg.Pool,'query'>|pg.PoolClient;

const view=(row:any):FactsLearning=>({enabled:row.enabled===true,changed_at:row.changed_at?new Date(row.changed_at).toISOString():null,
  revision:Number(row.revision)});

/** Whether new messages are learned into Facts and People facts. A missing row reads as off, the default. */
export async function factsLearningOn(db:Queryable):Promise<boolean> {
  return (await db.query('SELECT enabled FROM memory_facts_learning WHERE singleton')).rows[0]?.enabled===true;
}

export async function readFactsLearning(db:Queryable):Promise<FactsLearning> {
  return view((await db.query('SELECT * FROM memory_facts_learning WHERE singleton')).rows[0]??{enabled:false,changed_at:null,revision:0});
}

/** Turns learning on or off under the revision the owner saw. A change applies to the next message learned. */
export async function saveFactsLearning(db:Queryable,body:unknown):Promise<FactsLearning> {
  const enabled=(body as any)?.enabled,revision=(body as any)?.expected_revision;
  if(!body||typeof body!=='object'||Object.keys(body).some(key=>!['enabled','expected_revision','operation_id'].includes(key))
    ||typeof enabled!=='boolean'||!Number.isSafeInteger(revision))throw new HttpError(400,'invalid_facts_learning_request');
  const row=(await db.query(`UPDATE memory_facts_learning SET enabled=$1,
    changed_at=CASE WHEN enabled IS DISTINCT FROM $1 THEN now() ELSE changed_at END,revision=revision+1
    WHERE singleton AND revision=$2 RETURNING *`,[enabled,revision])).rows[0];
  if(!row)throw new HttpError(409,'facts_learning_revision_conflict');
  console.log(JSON.stringify({event:'memory_facts_learning',enabled}));
  return view(row);
}
