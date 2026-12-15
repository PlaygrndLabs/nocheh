import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {HttpError,object} from '../http.js';
import {workflowIdentity} from '../workflows/client.js';

/** The owner marks a failed or uncertain task as seen (ADR-0388), one at a time or every one in that state, so it no
 *  longer counts on System › Health, in its red count or in problem notices. Nothing is deleted or changed in the task:
 *  a mark holds only while the task stays as the owner saw it, the same state with no later write to its record, so a
 *  task that fails again after a retry counts again. Each mark records who made it and when, and is kept. */
export const workflowSeenSchema=`
CREATE TABLE IF NOT EXISTS workflow_seen (
 workflow_id text NOT NULL REFERENCES workflow_registry(id),
 state text NOT NULL CHECK(state IN ('failed','ambiguous')),
 updated_at timestamptz NOT NULL,
 seen_by text NOT NULL,
 seen_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workflow_id,state,updated_at)
);
`;

/** States a mark may cover: closed for good, never retried on their own. */
const markable=['failed','ambiguous'];
/** Only the owner reaches these routes, so every mark is the owner's. */
const OWNER='owner';
/** A task's current mark: one made in its current state since its record last changed. */
const current=`s.workflow_id=o.id AND s.state=o.state AND s.updated_at=o.updated_at`;

/** Marks one task (`{id}`) or every task in a state (`{state}`) as seen; a task already marked keeps its first mark. */
export async function markWorkflowsSeen(pool:pg.Pool,principal:Reader,input:unknown):Promise<{marked:number}> {
  admin(principal);
  const body=object(input),keys=Object.keys(body);
  if(keys.length!==1||!['id','state'].includes(keys[0]!))throw new HttpError(400,'invalid_workflow_seen');
  if(body.id!==undefined) {
    try{workflowIdentity(body.id);}catch{throw new HttpError(400,'invalid_workflow_seen');}
    const row=(await pool.query('SELECT state FROM workflow_observations WHERE id=$1',[body.id])).rows[0];
    if(!row)throw new HttpError(404,'workflow_not_found');
    if(!markable.includes(row.state))throw new HttpError(409,'workflow_not_failed');
  } else if(typeof body.state!=='string'||!markable.includes(body.state))throw new HttpError(400,'invalid_workflow_seen');
  const marked=(await pool.query(`INSERT INTO workflow_seen(workflow_id,state,updated_at,seen_by)
    SELECT o.id,o.state,o.updated_at,$3 FROM workflow_observations o
    WHERE o.state IN ('failed','ambiguous') AND ($1::text IS NULL OR o.id=$1) AND ($2::text IS NULL OR o.state=$2)
    ON CONFLICT DO NOTHING`,[body.id??null,body.state??null,OWNER])).rowCount??0;
  return {marked};
}

/** Health without the tasks the owner marked seen: they leave each count and are totalled apart under `seen`. */
export async function healthWithoutSeen<T extends {counts:{family:string;state:string;count:number}[]}>(pool:pg.Pool,health:T)
  :Promise<T&{seen:{failed:number;ambiguous:number}}> {
  const rows=(await pool.query(`SELECT o.family,o.state,count(*)::int AS count FROM workflow_seen s
    JOIN workflow_observations o ON ${current} GROUP BY o.family,o.state`)).rows as {family:string;state:string;count:number}[];
  const seen={failed:0,ambiguous:0};
  const counts=health.counts.map(row=>{
    const marked=rows.find(m=>m.family===row.family&&m.state===row.state)?.count??0;
    if(marked)seen[row.state as 'failed'|'ambiguous']+=marked;
    return {...row,count:row.count-marked};
  }).filter(row=>row.count>0);
  return {...health,counts,seen};
}

/** Adds to each listed task the owner's current mark, if any: when it was marked seen and by whom. */
export async function withSeen<T extends {id:string;state:string}>(pool:pg.Pool,rows:T[])
  :Promise<(T&{seen_at:string|null;seen_by:string|null})[]> {
  const ids=rows.filter(row=>markable.includes(row.state)).map(row=>row.id);
  const marks=ids.length?(await pool.query(`SELECT o.id,s.seen_at,s.seen_by FROM workflow_seen s
    JOIN workflow_observations o ON ${current} WHERE o.id=ANY($1::text[])`,[ids])).rows:[];
  return rows.map(row=>{
    const mark=marks.find(m=>m.id===row.id);
    return {...row,seen_at:mark?.seen_at??null,seen_by:mark?.seen_by??null};
  });
}
