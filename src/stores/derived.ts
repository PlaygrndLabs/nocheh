import type pg from 'pg';
import {canonical,digest} from '../archive.js';
import {HttpError} from '../http.js';
import {ArchiveRepository,type SourceReference,type FileReference} from './archive.js';
import {OperationRepository,type OperationReference} from './operations.js';
import {searchText} from './search-words.js';

export interface DerivativeInput {
  operation_id:string;source:SourceReference|OperationReference;file?:FileReference;kind:string;content:Buffer;
  producer:string;producer_version:string;configuration:Record<string,unknown>;
  provenance?:Record<string,unknown>;parents?:DerivativeReference[];
}
export interface DerivativeReference {store:'derived';kind:'artifact';id:string;input_hash:string}

/** Those of these saved records whose content went with a message removed for good as off the record (ADR-0456). */
export async function emptied(pool:pg.Pool,ids:readonly string[]):Promise<Set<string>> {
  return new Set(!ids.length?[]:(await pool.query('SELECT id FROM derived_artifacts WHERE id=ANY($1::text[]) AND length(content)=0',[ids])).rows.map(row=>row.id as string));
}
export class DerivedRepository {
  constructor(readonly pool:pg.Pool,readonly archive:ArchiveRepository,readonly operations?:OperationRepository){}

  /** Imported history preserves evidence but cannot acknowledge current work. */
  async checkpoint(operation:string):Promise<any|undefined> {
    const row=(await this.pool.query('SELECT * FROM derived_artifacts WHERE operation_id=$1',[operation])).rows[0];
    if(row?.imported)throw new HttpError(409,'imported_result_not_execution_receipt');
    if(row&&digest(row.content)!==row.content_hash)throw new HttpError(409,'derivative_integrity_failed');
    return row;
  }

  /** checkpoint() for several operations in one query: each saved row by operation id, with the same checks. */
  async checkpoints(operations:readonly string[]):Promise<Map<string,any>> {
    const found=new Map<string,any>();if(!operations.length)return found;
    for(const row of (await this.pool.query('SELECT * FROM derived_artifacts WHERE operation_id=ANY($1::text[])',[[...new Set(operations)]])).rows) {
      if(row.imported)throw new HttpError(409,'imported_result_not_execution_receipt');
      if(digest(row.content)!==row.content_hash)throw new HttpError(409,'derivative_integrity_failed');
      found.set(row.operation_id,row);
    }
    return found;
  }

  /** The reference record() returns for `operation` and `content`, known before the row is written. */
  static reference(operation:string,content:Buffer):DerivativeReference {
    return {store:'derived',kind:'artifact',id:digest(`derivative:${operation}`),input_hash:digest(content)};
  }

  async record(input:DerivativeInput):Promise<DerivativeReference> {
    return this.write(input,this.pool);
  }
  async recordMany(inputs:DerivativeInput[]):Promise<DerivativeReference[]> {
    if(inputs.length>500)throw new HttpError(400,'derivative_batch_limit');
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');const outputs=[];
      for(const input of inputs)outputs.push(await this.write(input,client));
      await client.query('COMMIT');return outputs;
    } catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  private async write(input:DerivativeInput,db:Pick<pg.Pool,'query'>):Promise<DerivativeReference> {
    if(!input.operation_id||input.operation_id.length>1024||!input.kind||!input.producer||!input.producer_version)
      throw new HttpError(400,'invalid_derivative');
    const original=input.source.store==='archive'?input.source:null;
    if(original)await this.archive.verify(original);
    else {
      if(!this.operations)throw new HttpError(503,'operation_repository_required');
      await this.operations.verify(input.source as OperationReference);
    }
    let inputHash=input.source.input_hash;
    if(input.file) {
      if(!original||input.file.store!=='archive'||input.file.kind!=='file'||canonical(input.file.event)!==canonical(original))throw new HttpError(400,'invalid_file_reference');
      const file=(await this.archive.pool.query('SELECT event_id,file_hash,byte_size FROM artifacts WHERE id=$1',[input.file.id])).rows[0];
      if(!file||file.event_id!==input.source.id||file.file_hash!==input.file.input_hash||Number(file.byte_size)!==input.file.byte_size)
        throw new HttpError(409,'file_reference_conflict');
      inputHash=input.file.input_hash;
    }
    if(input.parents) {
      if(!input.parents.length||input.parents.length>100||input.file)throw new HttpError(400,'invalid_derivative_parents');
      for(const parent of input.parents) {
        if(parent.store!=='derived'||parent.kind!=='artifact')throw new HttpError(400,'invalid_derivative_reference');
        const row=(await db.query('SELECT content_hash FROM derived_artifacts WHERE id=$1',[parent.id])).rows[0];
        if(!row||row.content_hash!==parent.input_hash)throw new HttpError(409,'derivative_reference_conflict');
      }
      inputHash=input.parents.length===1?input.parents[0]!.input_hash:digest(canonical(input.parents));
    }
    const id=digest(`derivative:${input.operation_id}`),contentHash=digest(input.content),configurationHash=digest(canonical(input.configuration));
    const provenance={...input.provenance,source:input.source,...(input.file?{file:input.file}:{}),...(input.parents?{parents:input.parents}:{}),configuration:input.configuration};
    // The id derives from the operation id, so two concurrent writes of one operation meet on both unique keys. A conflict
    // target would turn the primary key's conflict into an error, so any conflict is left to the identity check below.
    await db.query(`INSERT INTO derived_artifacts(id,event_id,artifact_id,kind,content,content_hash,provenance,
      source_revision,input_hash,producer,producer_version,configuration_hash,operation_id,search_text,operation_reference)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT DO NOTHING`,
    [id,original?.id??null,input.file?.id??null,input.kind,input.content,contentHash,JSON.stringify(provenance),original?.revision??'0',
      inputHash,input.producer,input.producer_version,configurationHash,input.operation_id,searchText(input.content.toString('utf8')),
      original?null:JSON.stringify(input.source)]);
    const stored=(await db.query('SELECT * FROM derived_artifacts WHERE operation_id=$1',[input.operation_id])).rows[0];
    if(stored?.imported)throw new HttpError(409,'imported_result_not_execution_receipt');
    if(!stored)throw new HttpError(409,'derivative_identity_conflict');
    const differs=Object.entries({content_hash:stored.content_hash!==contentHash,input_hash:stored.input_hash!==inputHash,
      event_id:stored.event_id!==(original?.id??null),operation_reference:canonical(stored.operation_reference)!==canonical(original?null:input.source),
      artifact_id:stored.artifact_id!==(input.file?.id??null),kind:stored.kind!==input.kind,source_revision:stored.source_revision!==(original?.revision??'0'),
      producer:stored.producer!==input.producer,producer_version:stored.producer_version!==input.producer_version,
      configuration_hash:stored.configuration_hash!==configurationHash,provenance:canonical(stored.provenance)!==canonical(provenance)})
      .filter(([,different])=>different).map(([name])=>name);
    if(differs.length) {
      // Which fields differ, by name only, so a conflict can be traced without its content.
      console.warn(JSON.stringify({event:'derivative_identity_conflict',kind:input.kind,fields:differs}));
      throw new HttpError(409,'derivative_identity_conflict');
    }
    return {store:'derived',kind:'artifact',id,input_hash:contentHash};
  }
}
