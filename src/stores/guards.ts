import {blockingPublications} from './publications.js';
import type pg from 'pg';
import {canonical,digest} from '../archive.js';
import {HttpError,object,string} from '../http.js';
import {prepareValues,textValues} from '../guarded.js';
import {requestWorkflow} from '../workflows/store.js';
import {ArchiveRepository,type SourceReference,type FileReference} from './archive.js';
import type {DerivativeReference} from './derived.js';
import type {StorePools} from './connections.js';
import {revokeBeforePublication} from './publications.js';
import {OperationRepository} from './operations.js';
import type {Reader} from '../access.js';
import type {PreparedContextRepository} from './prepared-context.js';
import {refreshChatsOnEpoch} from '../chats.js';
import {keepNotes} from './notes-epochs.js';
import {searchText} from './search-words.js';

export type GuardReference=SourceReference|FileReference|DerivativeReference;
export interface GuardBinding {generation:string;epoch:number;mode:'on'|'off'}
export interface GuardRevision {source_id:string;revision:number;operation_id:string;expected_revision:number|null}

/** True when `binding` is `current`, or when every later epoch up to `current` is recorded as quiet, which
 *  only a reaction change and an automatic learning revision are (ADR-0200). Any other epoch, or a generation or mode change, means it does not carry. */
export async function carriesForward(db:Pick<pg.Pool,'query'>,binding:GuardBinding,current:GuardBinding):Promise<boolean> {
  const from=Number(binding.epoch),to=Number(current.epoch);
  if(current.generation!==binding.generation||current.mode!==binding.mode||!Number.isSafeInteger(from)||to<from)return false;
  if(to===from)return true;
  const quiet=(await db.query('SELECT count(*)::int AS n FROM guard_quiet_epochs WHERE generation=$1 AND epoch>$2 AND epoch<=$3',[binding.generation,from,to])).rows[0];
  return quiet.n===to-from;
}

/** Whether a credential is a background job run's (its signed `job-` profile): only such a run carries across quiet epochs while
 *  it runs, and only it waits out a pending publication (ADR-0208). */
export const jobRun=(principal:Pick<Reader,'admin'|'logical_profile'>)=>!principal.admin&&!!principal.logical_profile?.startsWith('job-');

/** A pending publication, such as an automatic learning batch a job's run goes on across, refuses every reader for a moment.
 *  For a job's run (`job`) the check waits for it, up to 4 s from its first refusal, so also after a check that ran long, and
 *  then runs again in full; anyone else is refused at once. */
export async function afterPending<T>(job:boolean,check:()=>Promise<T>):Promise<T> {
  let until:number|undefined;
  for(;;) {
    try{return await check();}
    catch(error){
      if(!job||!(error instanceof HttpError)||error.code!=='guard_transition_pending')throw error;
      until??=Date.now()+4000;if(Date.now()>=until)throw error;
    }
    await new Promise(resolve=>setTimeout(resolve,200));
  }
}

/** A read that takes the current binding once and then reads under it exactly (guards.read) fails when any epoch commits meanwhile,
 *  quiet or not. For a job's run (`job`) it waits out a pending publication and runs again in full, up to 3 times: its own audience
 *  check takes the new binding while the run carries to it and refuses once a change that is not quiet passed (ADR-0208).
 *  Anyone else is refused at once. */
export async function afterEpoch<T>(job:boolean,read:()=>Promise<T>):Promise<T> {
  for(let attempt=1;;attempt++) {
    try{return await afterPending(job,read);}
    catch(error){if(!job||attempt>=3||!(error instanceof HttpError)||error.code!=='guard_context_changed')throw error;}
  }
}

/** The earliest epoch whose context still carries to `current`: the latest epoch up to it that was not quiet.
 *  A sealed job box filled under it may be kept until a change that is not quiet (job-box.ts). */
export async function validFromEpoch(db:Pick<pg.Pool,'query'>,current:GuardBinding):Promise<number> {
  // The quiet epochs that run back from `current` without a gap; the epoch just before them is the last change.
  const run=(await db.query(`SELECT min(epoch) AS low FROM (SELECT epoch,$2::bigint-epoch AS back,row_number() OVER (ORDER BY epoch DESC)-1 AS n
    FROM guard_quiet_epochs WHERE generation=$1 AND epoch<=$2) q WHERE back=n`,[current.generation,current.epoch])).rows[0];
  const from=run?.low==null?Number(current.epoch):Number(run.low)-1;
  if(!await carriesForward(db,{...current,epoch:from},current))throw new HttpError(409,'guard_context_changed');
  return from;
}

export class GuardRepository {
  constructor(readonly stores:StorePools,readonly archive:ArchiveRepository){}

  async state():Promise<GuardBinding> {
    const row=(await this.stores.control.query(`SELECT i.generation,g.epoch,g.mode,
      EXISTS(SELECT 1 FROM guard_publications WHERE ${blockingPublications}) AS pending
      FROM guard_state g CROSS JOIN installation i WHERE g.singleton AND i.singleton`)).rows[0];
    if(!row||row.pending)throw new HttpError(409,'guard_transition_pending');
    // A newer epoch than the chat directory was loaded at reloads it (ADR-0252).
    refreshChatsOnEpoch(Number(row.epoch));
    return {generation:row.generation,epoch:Number(row.epoch),mode:row.mode};
  }

  async assertCurrent(binding:GuardBinding):Promise<void> {
    const state=await this.state();
    if(canonical(state)!==canonical(binding))throw new HttpError(409,'guard_context_changed');
  }

  /** The current binding, when `binding` still carries to it; nothing is rebound. */
  async assertCarried(binding:GuardBinding):Promise<GuardBinding> {
    const state=await this.state();
    if(!await carriesForward(this.stores.control,binding,state))throw new HttpError(409,'guard_context_changed');
    return state;
  }

  async setMode(mode:'on'|'off'):Promise<GuardBinding> {
    if(!['on','off'].includes(mode))throw new HttpError(400,'invalid_guard_mode');
    const client=await this.stores.control.connect();
    try {
      await client.query('BEGIN');
      const current=(await client.query('SELECT mode FROM guard_state WHERE singleton FOR UPDATE')).rows[0];
      if((await client.query(`SELECT 1 FROM guard_publications WHERE ${blockingPublications} LIMIT 1`)).rowCount)
        throw new HttpError(409,'guard_transition_pending');
      if(current.mode!==mode) {
        const epoch=Number((await client.query('UPDATE guard_state SET mode=$1,epoch=epoch+1 WHERE singleton RETURNING epoch',[mode])).rows[0].epoch);
        await requestWorkflow(client,'honcho','refresh',epoch);await requestWorkflow(client,'memory_review','refresh',epoch);
      }
      await client.query('COMMIT');
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
    return this.state();
  }

  async register(reference:GuardReference):Promise<string> {
    let id:string,eventId:string|null,kind:string,input:unknown;
    if(reference.store==='archive'&&reference.kind==='event') {
      await this.archive.verify(reference);
      const row=(await this.stores.archive.query('SELECT original_text,payload FROM events WHERE id=$1',[reference.id])).rows[0];
      kind='events';id=`events:${reference.id}`;eventId=reference.id;
      input={text:row.original_text?.toString()??null,payload:JSON.parse(row.payload.toString())};
    } else if(reference.store==='archive'&&reference.kind==='file') {
      await this.archive.verify(reference.event);
      const row=(await this.stores.archive.query('SELECT event_id,kind,metadata,file_hash,byte_size FROM artifacts WHERE id=$1',[reference.id])).rows[0];
      if(!row||row.event_id!==reference.event.id||row.file_hash!==reference.input_hash||Number(row.byte_size)!==reference.byte_size)
        throw new HttpError(409,'file_reference_conflict');
      kind='artifacts';id=`artifacts:${reference.id}`;eventId=row.event_id;input={kind:row.kind,metadata:row.metadata};
    } else if(reference.store==='derived'&&reference.kind==='artifact') {
      const row=(await this.stores.derived.query('SELECT event_id,operation_reference,content,content_hash,kind,provenance FROM derived_artifacts WHERE id=$1',[reference.id])).rows[0];
      if(!row||row.content_hash!==reference.input_hash)throw new HttpError(409,'derivative_reference_conflict');
      if(row.event_id)await this.archive.captured(row.event_id);
      else await new OperationRepository(this.stores.control).verify(row.operation_reference);
      let text:string;try {text=new TextDecoder('utf-8',{fatal:true}).decode(row.content);}
      catch {throw new HttpError(422,'guard_unsupported_binary');}
      kind='derived_artifacts';id=`derived_artifacts:${reference.id}`;eventId=row.event_id;input={text,kind:row.kind,provenance:row.provenance};
    } else throw new HttpError(400,'invalid_guard_reference');
    const bytes=Buffer.from(canonical(input)),hash=digest(bytes);
    await this.stores.derived.query(`INSERT INTO guard_sources(id,event_id,kind,source_id,reference,input_hash,input)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[id,eventId,kind,reference.id,JSON.stringify(reference),hash,bytes]);
    const saved=(await this.stores.derived.query('SELECT reference,input_hash FROM guard_sources WHERE id=$1',[id])).rows[0];
    if(saved.input_hash!==hash||canonical(saved.reference)!==canonical(reference))throw new HttpError(409,'guard_source_conflict');
    return id;
  }

  private async stage(id:string,expected:number|null,content:unknown,author:'automatic'|'owner',version:string,operationId:string):Promise<GuardRevision> {
    if(expected!==null&&(!Number.isSafeInteger(expected)||expected<1))throw new HttpError(400,'invalid_revision');
    if(!operationId||Buffer.byteLength(operationId)>200)throw new HttpError(400,'invalid_guard_operation');
    const value=object(content),serialized=canonical(value);
    if(Buffer.byteLength(serialized)>8*1024*1024)throw new HttpError(413,'guard_edit_too_large');
    const client=await this.stores.derived.connect();
    try {
      await client.query('BEGIN');
      const source=(await client.query('SELECT * FROM guard_sources WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!source)throw new HttpError(404,'guard_source_missing');
      if(source.kind==='events'){if(value.text!==null)string(value.text,2000000);object(value.payload);}
      else if(source.kind==='artifacts'){string(value.kind,100);object(value.metadata);}
      else {string(value.text,4000000);string(value.kind,100);object(value.provenance);}
      const previous=(await client.query('SELECT * FROM guard_revisions WHERE operation_id=$1',[operationId])).rows[0];
      if(previous) {
        if(previous.source_id!==id||previous.expected_revision!==expected||previous.content.toString()!==serialized||
          previous.author!==author||previous.preparation_version!==version)throw new HttpError(409,'guard_operation_conflict');
        await client.query('COMMIT');return {source_id:id,revision:previous.revision,operation_id:operationId,expected_revision:expected};
      }
      if(source.active_revision!==expected)throw new HttpError(409,'guard_revision_conflict');
      const revision=Number((await client.query('SELECT coalesce(max(revision),0)+1 AS revision FROM guard_revisions WHERE source_id=$1',[id])).rows[0].revision);
      await client.query(`INSERT INTO guard_revisions(id,source_id,revision,content,search_text,input_hash,author,preparation_version,operation_id,expected_revision)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[digest(`${id}:${revision}`),id,revision,Buffer.from(serialized),
        searchText(textValues(value).join('\n')),source.input_hash,author,version,operationId,expected]);
      await client.query('COMMIT');return {source_id:id,revision,operation_id:operationId,expected_revision:expected};
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
  }

  /** Begin revocation before changing any active derived pointer. */
  async beginPublication(revision:GuardRevision,binding?:GuardBinding):Promise<void> {
    const saved=(await this.stores.derived.query('SELECT source_id,revision,expected_revision FROM guard_revisions WHERE operation_id=$1',[revision.operation_id])).rows[0];
    if(!saved||saved.source_id!==revision.source_id||saved.revision!==revision.revision||saved.expected_revision!==revision.expected_revision)
      throw new HttpError(409,'guard_operation_conflict');
    await revokeBeforePublication(this.stores.control,{...revision,kind:'guard',...(binding?{input_binding:binding}:{})});
  }

  /** Safe to retry after either database commit, including an uncertain response. */
  async finishPublication(operationId:string):Promise<void> {
    const operation=(await this.stores.control.query('SELECT * FROM guard_publications WHERE id=$1',[operationId])).rows[0];
    if(!operation)throw new HttpError(404,'guard_publication_missing');
    if(operation.operation_kind!=='guard')throw new HttpError(409,'guard_operation_conflict');
    if(operation.state==='done')return;
    if(operation.state==='conflict')throw new HttpError(409,'guard_revision_conflict');
    const client=await this.stores.derived.connect();let conflict=false;
    try {
      await client.query('BEGIN');
      const source=(await client.query('SELECT active_revision FROM guard_sources WHERE id=$1 FOR UPDATE',[operation.source_id])).rows[0];
      const revision=(await client.query('SELECT source_id,revision FROM guard_revisions WHERE operation_id=$1',[operationId])).rows[0];
      if(!source||!revision||revision.source_id!==operation.source_id||revision.revision!==operation.revision)
        throw new HttpError(409,'guard_publication_incomplete');
      const activated=(await client.query('SELECT 1 FROM guard_activations WHERE operation_id=$1',[operationId])).rowCount;
      if(!activated) {
        if(source.active_revision!==operation.expected_revision)conflict=true;
        else {
          await client.query("UPDATE guard_sources SET active_revision=$2,state='ready' WHERE id=$1",[operation.source_id,operation.revision]);
          await client.query('INSERT INTO guard_activations(operation_id,source_id,revision) VALUES($1,$2,$3)',[operationId,operation.source_id,operation.revision]);
        }
      }
      await client.query('COMMIT');
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
    await this.stores.control.query("UPDATE guard_publications SET state=$2,completed_at=now() WHERE id=$1 AND state='pending'",[operationId,conflict?'conflict':'done']);
    if(conflict)throw new HttpError(409,'guard_revision_conflict');
  }

  async reconcile(limit=100):Promise<number> {
    if(!Number.isInteger(limit)||limit<1||limit>200)throw new HttpError(400,'invalid_reconciliation_limit');
    const rows=(await this.stores.control.query("SELECT id FROM guard_publications WHERE state='pending' AND operation_kind='guard' ORDER BY created_at,id LIMIT $1",[limit])).rows;
    for(const row of rows)try {await this.finishPublication(row.id);}
    catch(error) {if(!(error instanceof HttpError)||error.code!=='guard_revision_conflict')throw error;}
    return rows.length;
  }

  async prepare(reference:GuardReference,version:string,detect:(text:string)=>Promise<unknown>):Promise<GuardRevision|null> {
    return this.prepareMany(reference,[],version,detect);
  }

  /** Check `reference` together with `companions`, sharing detector calls. A companion that
   *  can't be registered or published is left for its own preparation to report. */
  async prepareMany(reference:GuardReference,companions:GuardReference[],version:string,detect:(text:string)=>Promise<unknown>):Promise<GuardRevision|null> {
    const id=await this.register(reference),ids=[id];
    for(const companion of companions)try {ids.push(await this.register(companion));}catch(error) {if(!(error instanceof HttpError))throw error;}
    // Includes authoritative owner edits.
    const sources=(await this.stores.derived.query('SELECT id,input,input_hash FROM guard_sources WHERE id=ANY($1::text[]) AND active_revision IS NULL',[ids])).rows;
    if(!sources.some(source=>source.id===id))return null;
    const client=await this.stores.derived.connect();let contents:Map<string,unknown>;
    try {contents=await prepareValues(client,sources.map(source=>({id:source.id,input:JSON.parse(source.input.toString())})),version,detect);}
    finally {client.release();}
    let primary:GuardRevision|null=null;
    for(const source of sources) {
      const operationId=digest(canonical(['guard',source.id,source.input_hash,version]));
      try {
        const revision=await this.stage(source.id,null,contents.get(source.id),'automatic',version,operationId);
        await this.beginPublication(revision);await this.finishPublication(operationId);
        if(source.id===id)primary=revision;
      } catch(error) {
        if(!(error instanceof HttpError))throw error;
        if(source.id===id&&error.code!=='guard_revision_conflict')throw error;
      }
    }
    return primary;
  }

  /**
   * Publish many new automatic revisions as one change (ADR-0527), for revisions that say what the copy said before in
   * another form, such as a placeholder where it had `***`: each is staged, then one epoch move revokes them all at once,
   * with every chat's Hermes notes kept and no memory refresh, and then each is activated. A copy that changed meanwhile
   * is left as it is and counted. Safe to run again with the same items: a staged or published one is not repeated.
   */
  async publishBatch(items:{id:string;expected:number;content:unknown;operation_id:string}[],version:string):Promise<{published:number;changed:number;epoch:number|null}> {
    const staged:GuardRevision[]=[];let changed=0;
    for(const item of items) {
      try {staged.push(await this.stage(item.id,item.expected,item.content,'automatic',version,item.operation_id));}
      catch(error) {if(!(error instanceof HttpError)||error.code!=='guard_revision_conflict')throw error;changed++;}
    }
    if(!staged.length)return {published:0,changed,epoch:null};
    const client=await this.stores.control.connect();let epoch:number;
    try {
      await client.query('BEGIN');
      const state=(await client.query('SELECT epoch FROM guard_state WHERE singleton FOR UPDATE')).rows[0];
      const known=new Set((await client.query('SELECT id FROM guard_publications WHERE id=ANY($1::text[])',[staged.map(revision=>revision.operation_id)])).rows.map(row=>row.id));
      const fresh=staged.filter(revision=>!known.has(revision.operation_id));
      epoch=Number(state.epoch);
      if(fresh.length) {
        epoch=Number((await client.query('UPDATE guard_state SET epoch=epoch+1 WHERE singleton RETURNING epoch')).rows[0].epoch);
        await keepNotes(client,epoch,'all');
        await client.query(`INSERT INTO guard_publications(id,operation_kind,source_id,revision,expected_revision,epoch)
          SELECT id,'guard',source_id,revision,expected,$5 FROM unnest($1::text[],$2::text[],$3::int[],$4::int[]) AS t(id,source_id,revision,expected)`,
          [fresh.map(r=>r.operation_id),fresh.map(r=>r.source_id),fresh.map(r=>r.revision),fresh.map(r=>r.expected_revision),epoch]);
        await client.query('INSERT INTO guard_invalidations(source_id,epoch) SELECT unnest($1::text[]),$2',[fresh.map(r=>r.source_id),epoch]);
      }
      await client.query('COMMIT');
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
    // All are activated in one transaction, so the moment every reader waits for them is short; one already done by an
    // earlier run stays done, and a copy that moved on meanwhile is a conflict, as finishPublication would record it.
    const ids=staged.map(revision=>revision.operation_id),derived=await this.stores.derived.connect();let done:string[]=[],conflicts:string[]=[];
    try {
      await derived.query('BEGIN');
      const rows=(await derived.query(`SELECT r.operation_id,r.source_id,r.revision,r.expected_revision,s.active_revision,a.operation_id IS NOT NULL AS activated
        FROM guard_revisions r JOIN guard_sources s ON s.id=r.source_id LEFT JOIN guard_activations a ON a.operation_id=r.operation_id
        WHERE r.operation_id=ANY($1::text[]) ORDER BY r.source_id FOR UPDATE OF s`,[ids])).rows;
      const fresh=rows.filter(row=>!row.activated&&row.active_revision===row.expected_revision);
      conflicts=rows.filter(row=>!row.activated&&row.active_revision!==row.expected_revision).map(row=>row.operation_id);
      done=rows.filter(row=>row.activated).map(row=>row.operation_id).concat(fresh.map(row=>row.operation_id));
      await derived.query(`UPDATE guard_sources s SET active_revision=t.revision,state='ready' FROM unnest($1::text[],$2::int[]) AS t(id,revision) WHERE s.id=t.id`,
        [fresh.map(row=>row.source_id),fresh.map(row=>row.revision)]);
      await derived.query('INSERT INTO guard_activations(operation_id,source_id,revision) SELECT * FROM unnest($1::text[],$2::text[],$3::int[])',
        [fresh.map(row=>row.operation_id),fresh.map(row=>row.source_id),fresh.map(row=>row.revision)]);
      await derived.query('COMMIT');
    } catch(error) {await derived.query('ROLLBACK');throw error;}
    finally {derived.release();}
    await this.stores.control.query(`UPDATE guard_publications SET state=CASE WHEN id=ANY($2::text[]) THEN 'conflict' ELSE 'done' END,completed_at=now()
      WHERE id=ANY($1::text[]) AND state='pending'`,[ids,conflicts]);
    return {published:done.length,changed:changed+conflicts.length,epoch};
  }

  async edit(id:string,expected:number|null,content:unknown,operationId:string):Promise<GuardRevision> {
    const revision=await this.stage(id,expected,content,'owner','owner-edit-v1',operationId);
    await this.beginPublication(revision);await this.finishPublication(operationId);return revision;
  }

  /** Prepare generated results through the authorized context boundary so exact owner-approved passages survive. */
  async prepareContext(reference:GuardReference,version:string,principal:Reader,contexts:PreparedContextRepository,
    detect:(text:string)=>Promise<unknown>):Promise<GuardRevision|null> {
    const binding=await contexts.audience.assert(principal);
    // A version created while guarding is off must still be safe for later activation with guarding on.
    if(binding.mode==='off')return this.prepare(reference,version,detect);
    const id=await this.register(reference),source=(await this.stores.derived.query('SELECT input,input_hash,active_revision FROM guard_sources WHERE id=$1',[id])).rows[0];
    if(source.active_revision!==null)return null;
    const preparationVersion=version+':authorized-context-v1',content=await contexts.prepare(principal,JSON.parse(source.input.toString()),detect);
    // The content depends on the binding's prepared values, so a job's run retried after a quiet epoch (ADR-0208) stages its
    // own revision under the later binding instead of conflicting with one staged earlier and never published. Anyone else
    // keeps one operation per source, so concurrent retries across an epoch still share it.
    const operationId=digest(canonical(['guard',id,source.input_hash,preparationVersion,...(jobRun(principal)?[binding]:[])]));
    let revision:GuardRevision;
    try{revision=await this.stage(id,null,content,'automatic',preparationVersion,operationId);}
    catch(error){if(error instanceof HttpError&&error.code==='guard_revision_conflict')return null;throw error;}
    await this.beginPublication(revision,binding);
    // Another attempt of a job's run, under another binding, published first: its revision is the one read.
    try{await this.finishPublication(operationId);}
    catch(error){if(error instanceof HttpError&&error.code==='guard_revision_conflict')return null;throw error;}
    return revision;
  }

  async restore(id:string,expected:number|null,oldRevision:number,operationId:string):Promise<GuardRevision> {
    if(!Number.isSafeInteger(oldRevision)||oldRevision<1)throw new HttpError(400,'invalid_revision');
    const old=(await this.stores.derived.query('SELECT content FROM guard_revisions WHERE source_id=$1 AND revision=$2',[id,oldRevision])).rows[0];
    if(!old)throw new HttpError(404,'guard_revision_missing');
    return this.edit(id,expected,JSON.parse(old.content.toString()),operationId);
  }

  async history(id:string,before=2147483647):Promise<{revisions:unknown[];next:number|null}> {
    if(!Number.isInteger(before)||before<1||before>2147483647)throw new HttpError(400,'invalid_revision');
    const rows=(await this.stores.derived.query(`SELECT r.revision,r.author,r.preparation_version,r.created_at,
      r.operation_id,r.expected_revision,a.activated_at FROM guard_revisions r LEFT JOIN guard_activations a USING(operation_id)
      WHERE r.source_id=$1 AND r.revision<$2 ORDER BY r.revision DESC LIMIT 51`,[id,before])).rows;
    return {revisions:rows.slice(0,50),next:rows.length>50?rows[49].revision:null};
  }

  /** Several guarded copies in one query, checked against the binding once before and once after, as read() does for one;
   *  a copy that is not ready yet maps to null (read's guard_preparation_pending). */
  async readMany(ids:readonly string[],binding:GuardBinding):Promise<Map<string,unknown|null>> {
    const found=new Map<string,unknown|null>();
    if(!ids.length)return found;
    await this.assertCurrent(binding);
    const rows=(await this.stores.derived.query(`SELECT s.id,s.input,s.state,r.content FROM guard_sources s
      LEFT JOIN guard_revisions r ON r.source_id=s.id AND r.revision=s.active_revision WHERE s.id=ANY($1::text[])`,[[...new Set(ids)]])).rows;
    const byId=new Map(rows.map(row=>[row.id as string,row]));
    for(const id of ids) {
      const row=byId.get(id);
      const content=binding.mode==='on'?row?.content:row?.input;
      // An empty copy is one emptied with a message removed as off the record (ADR-0405).
      if(!content?.length||binding.mode==='on'&&row!.state!=='ready'){found.set(id,null);continue;}
      found.set(id,JSON.parse(content.toString()));
    }
    await this.assertCurrent(binding);return found;
  }

  async read(id:string,binding:GuardBinding):Promise<{value:unknown;revision:number|null}> {
    await this.assertCurrent(binding);
    const row=(await this.stores.derived.query(`SELECT s.input,s.active_revision,s.state,r.content FROM guard_sources s
      LEFT JOIN guard_revisions r ON r.source_id=s.id AND r.revision=s.active_revision WHERE s.id=$1`,[id])).rows[0];
    if(!row)throw new HttpError(409,'guard_preparation_pending');
    if(binding.mode==='on'&&(row.state!=='ready'||!row.content))throw new HttpError(409,'guard_preparation_pending');
    const content=binding.mode==='on'?row.content:row.input;
    // Emptied with a message removed as off the record (ADR-0405).
    if(!content.length)throw new HttpError(404,'source_not_found');
    const result={value:JSON.parse(content.toString()),revision:binding.mode==='on'?row.active_revision:null};
    await this.assertCurrent(binding);return result;
  }
}
