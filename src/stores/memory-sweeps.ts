import type pg from 'pg';
import type {GuardBinding} from './guards.js';

type Sweep='honcho'|'memory_review';
/** Epochs that change nothing a sweep checks, so it keeps its place across them (ADR-0361): an automatic learning revision
 *  rewords a Fact, which no Honcho write and no message's learning rests on; and Honcho keeps earlier reactions as evidence,
 *  while the reaction itself is learned as any new message, so the archive pass has nothing to ask again either (ADR-0462).
 *  Any other epoch starts a sweep over, unless its command kept the archive pass's place (keepArchivePass). */
const carriedEpochs=['learning','reaction'];

const newest=async(db:Pick<pg.PoolClient,'query'>,binding:GuardBinding,family:Sweep)=>(await db.query(`SELECT * FROM learning_refresh_sweeps
  WHERE installation_generation=$1 AND family=$2 AND guard_epoch<$3 ORDER BY guard_epoch DESC LIMIT 1`,[binding.generation,family,binding.epoch])).rows[0];
/** Whether only carried epochs came after this sweep's, up to `epoch`. */
const carries=async(db:Pick<pg.PoolClient,'query'>,binding:GuardBinding,from:number,epoch:number)=>
  Number((await db.query('SELECT count(*)::int AS n FROM guard_quiet_epochs WHERE generation=$1 AND epoch>$2 AND epoch<=$3 AND reason=ANY($4::text[])',
    [binding.generation,from,epoch,carriedEpochs])).rows[0].n)===epoch-from;
const start=(db:Pick<pg.PoolClient,'query'>,binding:GuardBinding,family:Sweep,place:unknown[])=>
  db.query(`INSERT INTO learning_refresh_sweeps(installation_generation,guard_epoch,family,source_after_sequence,learned_after,stage)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[binding.generation,binding.epoch,family,...place]);
const placeOf=(row:any)=>[row.source_after_sequence,row.learned_after,row.stage];

/** The family's sweep at the binding's epoch, made when missing. A new sweep starts where the newest earlier one stands
 *  when only carried epochs came after it, instead of from the first page; else from the first page. */
export async function sweepRow(db:Pick<pg.PoolClient,'query'>,binding:GuardBinding,family:Sweep,lock=false) {
  const read=async()=>(await db.query(`SELECT * FROM learning_refresh_sweeps WHERE installation_generation=$1 AND guard_epoch=$2 AND family=$3${lock?' FOR UPDATE':''}`,
    [binding.generation,binding.epoch,family])).rows[0];
  const row=await read();if(row)return row;
  const prior=await newest(db,binding,family),kept=!!prior&&await carries(db,binding,Number(prior.guard_epoch),binding.epoch);
  await start(db,binding,family,kept?placeOf(prior):[0,'','sources']);
  return await read();
}

/** An archive pass keeps its place across the new epoch of a command that asks for the few sources it touched itself, such
 *  as a hide (ADR-0462). Call it in that command's transaction, which holds the guard state, so no page of a pass runs
 *  beside it. A pass asked for by an earlier change that has not begun still starts from the first page. */
export async function keepArchivePass(db:pg.PoolClient,binding:GuardBinding):Promise<void> {
  const prior=await newest(db,binding,'memory_review');
  if(prior&&await carries(db,binding,Number(prior.guard_epoch),binding.epoch-1))await start(db,binding,'memory_review',placeOf(prior));
}
