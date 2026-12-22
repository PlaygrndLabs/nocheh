import type pg from 'pg';
import {attachmentRefs,canonical,digest,envelope,type Envelope} from '../archive.js';
import {isDoorApp} from '../chat-wire.js';
import {projectSource} from '../source-model.js';
import {observedSource} from '../observed-source.js';
import {HttpError} from '../http.js';
import {browserManifests} from './browser-capture.js';
import {searchText} from './search-words.js';

export interface SourceReference {
  store:'archive';kind:'event';id:string;revision:string;input_hash:string;
}
export interface FileReference {
  store:'archive';kind:'file';id:string;event:SourceReference;input_hash:string;byte_size:number;
}
export interface CapturedSource {
  reference:SourceReference;sequence:string;origin:'live'|'import';channel:string;kind:string;scope:string;
  artifact_ids:string[];
}
export interface OriginalManifest {id:string;source_ref:string;kind:string;metadata:Record<string,unknown>;file_hash?:string|null;byte_size?:number|null}
export function sourceIdentity(input:unknown) {
  const value=originalEnvelope(input),{channel,...identity}=value;
  return {value,id:digest(value.key),inputHash:digest(canonical({...identity,...(channel&&channel!=='telegram'?{channel}:{}),wire_base64:undefined}))};
}

const internalKinds=new Set(['runtime_context','transcript','extracted_text','shared_knowledge',
  'outbound_intent','outbound_result','schedule_definition','schedule_fire','guard_result','learning_result','learned_memory','extraction_status',
  'memory_input','memory_result','memory_context','runtime_result','browser_result','scheduled_result','scheduled_prompt','scheduled_trigger','action_request','action_result','action_decision','owner_action_decision','action_control_reply','controlled_action_request','controlled_action_summary','controlled_action_result']);
export function originalEnvelope(input:unknown):Envelope {
  const value=envelope(input);
  if(value.origin==='generated'||value.channel==='scheduler'||internalKinds.has(value.kind))
    throw new HttpError(400,'original_source_required');
  return value;
}

export class ArchiveRepository {
  constructor(readonly pool:pg.Pool){}

  /** One archive transaction: source evidence only; no workflow or guard writes. */
  async capture(input:unknown,imported?:{received_at?:string;manifests:OriginalManifest[]}):Promise<{source:CapturedSource;duplicate:boolean}> {
    const {value,id,inputHash}=sourceIdentity(input),channel=value.channel;
    if(imported&&(imported.received_at!==undefined&&!Number.isFinite(Date.parse(imported.received_at))||imported.manifests.length>1000))throw new HttpError(400,'invalid_original_import');
    // Every chat app's front door writes media in the one chat message shape, so its files are found alike.
    const observed:OriginalManifest[]=channel===undefined||isDoorApp(channel)?attachmentRefs(value.payload).map(r=>({id:digest(`${id}:${r.ref}`),source_ref:r.ref,kind:r.kind,metadata:r.metadata})):browserManifests(id,value);
    const refs:OriginalManifest[]=imported?[...imported.manifests]:observed;
    if(imported)for(const original of observed) {
      const supplied=refs.find(ref=>ref.id===original.id);
      if(!supplied)refs.push(original);
      else if(supplied.kind!==original.kind||canonical(supplied.metadata)!==canonical(original.metadata)||
        original.file_hash!=null&&(supplied.file_hash!==original.file_hash||supplied.byte_size!==original.byte_size))throw new HttpError(409,'artifact_metadata_conflict');
    }
    for(const ref of refs) {
      if(ref.id!==digest(`${id}:${ref.source_ref}`)||!ref.source_ref||ref.source_ref.length>4096||!ref.kind||ref.kind.length>100||!ref.metadata||typeof ref.metadata!=='object'||Array.isArray(ref.metadata))
        throw new HttpError(400,'invalid_original_manifest');
      if(ref.file_hash!=null?(!/^[a-f0-9]{64}$/.test(ref.file_hash)||!Number.isSafeInteger(ref.byte_size)||Number(ref.byte_size)<0):ref.byte_size!=null)
        throw new HttpError(400,'invalid_file_manifest');
    }
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      // No conflict target: id and source_key are both unique, and a target names only one of them. Two
      // saves of one message at once would then fail on the other one instead of reading as a duplicate.
      const added=await client.query(`INSERT INTO events(id,source_key,channel,scope,source_id,revision,origin,kind,
        occurred_at,payload,payload_hash,original_text,search_text,wire,bot_id,source_descriptor,received_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,coalesce($17::timestamptz,now()))
        ON CONFLICT DO NOTHING RETURNING id`,
      [id,value.key,channel??'telegram',value.scope,value.source_id,value.revision,value.origin,value.kind,
        value.occurred_at,Buffer.from(canonical(value.payload)),inputHash,
        value.text===null?null:Buffer.from(value.text),searchText(value.text??''),
        value.wire_base64===undefined?null:Buffer.from(value.wire_base64,'base64'),value.bot_id,
        value.source?Buffer.from(canonical(value.source)):null,imported?.received_at??null]);
      if(!added.rowCount) {
        const previous=(await client.query('SELECT payload_hash,wire FROM events WHERE id=$1',[id])).rows[0];
        if(previous?.payload_hash!==inputHash)throw new HttpError(409,'source_identity_conflict');
        const wire=value.wire_base64===undefined?null:Buffer.from(value.wire_base64,'base64');
        // The wire of a message Nocheh sent only repeats its payload, which the hash above covers; both lose a message they
        // carry once that one is removed as off the record, and the send's journal is replayed as it was (ADR-0456).
        if(value.kind!=='telegram_delivered_message'&&((previous.wire===null)!==(wire===null)||(wire&&!wire.equals(previous.wire))))throw new HttpError(409,'source_wire_conflict');
      } else {
        await projectSource(client,id,value,observedSource(value));
      }
      for(const ref of refs) {
        await client.query(`INSERT INTO artifacts(id,event_id,kind,source_ref,metadata) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
          [ref.id,id,ref.kind,ref.source_ref,JSON.stringify(ref.metadata)]);
        const saved=(await client.query('SELECT event_id,source_ref,kind,metadata FROM artifacts WHERE id=$1',[ref.id])).rows[0];
        if(!saved||saved.event_id!==id||saved.source_ref!==ref.source_ref||saved.kind!==ref.kind||canonical(saved.metadata)!==canonical(ref.metadata))throw new HttpError(409,'artifact_metadata_conflict');
        if(ref.file_hash!=null) {
          const attached=await client.query(`UPDATE artifacts SET file_hash=$2,byte_size=$3 WHERE id=$1
            AND (file_hash IS NULL OR (file_hash=$2 AND byte_size=$3)) RETURNING id`,[ref.id,ref.file_hash,ref.byte_size]);
          if(!attached.rowCount)throw new HttpError(409,'file_manifest_conflict');
        }
      }
      const source=await this.captured(id,client);
      await client.query('COMMIT');return {source,duplicate:!added.rowCount};
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
  }

  async captured(id:string,db:Pick<pg.Pool,'query'>=this.pool):Promise<CapturedSource> {
    const row=(await db.query(`SELECT id,revision,payload_hash,capture_sequence,origin,channel,kind,scope,
      ARRAY(SELECT id FROM artifacts WHERE event_id=e.id ORDER BY id) AS artifact_ids FROM events e WHERE id=$1`,[id])).rows[0];
    if(!row)throw new HttpError(404,'source_not_found');
    return {reference:{store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash},
      sequence:String(row.capture_sequence),origin:row.origin,channel:row.channel,kind:row.kind,scope:row.scope,artifact_ids:row.artifact_ids};
  }

  /** captured() for many events in one read; an id the archive does not hold is left out. */
  async capturedMany(ids:readonly string[]):Promise<Map<string,CapturedSource>> {
    const found=new Map<string,CapturedSource>(),wanted=[...new Set(ids)];
    if(!wanted.length)return found;
    for(const row of (await this.pool.query(`SELECT id,revision,payload_hash,capture_sequence,origin,channel,kind,scope,
      ARRAY(SELECT id FROM artifacts WHERE event_id=e.id ORDER BY id) AS artifact_ids FROM events e WHERE id=ANY($1::text[])`,[wanted])).rows)
      found.set(row.id,{reference:{store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash},
        sequence:String(row.capture_sequence),origin:row.origin,channel:row.channel,kind:row.kind,scope:row.scope,artifact_ids:row.artifact_ids});
    return found;
  }

  async verify(reference:SourceReference):Promise<CapturedSource> {
    if(reference.store!=='archive'||reference.kind!=='event')throw new HttpError(400,'invalid_source_reference');
    const source=await this.captured(reference.id);
    if(source.reference.revision!==reference.revision||source.reference.input_hash!==reference.input_hash)
      throw new HttpError(409,'source_reference_conflict');
    return source;
  }

  async page(afterSequence:string,limit=100):Promise<CapturedSource[]> {
    if(!/^\d+$/.test(afterSequence)||!Number.isInteger(limit)||limit<1||limit>200)throw new HttpError(400,'invalid_capture_page');
    const rows=await this.pool.query('SELECT id FROM events WHERE capture_sequence>$1 ORDER BY capture_sequence LIMIT $2',[afterSequence,limit]);
    return Promise.all(rows.rows.map(row=>this.captured(row.id)));
  }

  async attach(id:string,hash:string,byteSize:number):Promise<FileReference> {
    if(!/^[a-f0-9]{64}$/.test(hash)||!Number.isSafeInteger(byteSize)||byteSize<0)throw new HttpError(400,'invalid_file_manifest');
    const row=(await this.pool.query(`UPDATE artifacts SET file_hash=$2,byte_size=$3 WHERE id=$1
      AND (file_hash IS NULL OR (file_hash=$2 AND byte_size=$3)) RETURNING event_id`,[id,hash,byteSize])).rows[0];
    if(!row)throw new HttpError(409,'file_manifest_conflict');
    return {store:'archive',kind:'file',id,event:(await this.captured(row.event_id)).reference,input_hash:hash,byte_size:byteSize};
  }
}
