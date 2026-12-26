import {admin,type Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {HttpError,object,string} from '../http.js';
import {observedSource} from '../observed-source.js';
import {messageText} from '../rich-message.js';
import {sourceObjectId} from '../source-model.js';
import type {SourceAccessRepository} from './access.js';
import type {SourcePortabilityRepository} from './source-portability.js';
import {OwnerCommands} from './owner-commands.js';
import {sourceIdentity,type SourceReference} from './archive.js';
import {exportedPlace,heldMessage,keepReactions,listedReactions} from './exported-messages.js';
import type {RuntimeCall} from '../runtime.js';
import {telegramTarget} from '../frontdoor/telegram.js';
import {fillTemplate,importReady,ownerPrompts} from '../prompts.js';
import {importProgress,preparedImports} from '../workflows/imports.js';

export const storageImportSchema=`
CREATE TABLE IF NOT EXISTS import_sources (
 job_id uuid NOT NULL REFERENCES workflow_imports(id),event_id text NOT NULL,
 source_reference jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(job_id,event_id)
);
-- The id the export's own copy would have had, when an earlier export brought the message under another one (ADR-0464).
ALTER TABLE import_sources ADD COLUMN IF NOT EXISTS offered_id text;
`;

/** Live batch leases are held by the HTTP boundary through every repository write. */
export class ImportRepository {
  constructor(readonly sources:SourcePortabilityRepository,readonly access:SourceAccessRepository,
    private delivery?:{call:RuntimeCall;owner:()=>string|null|undefined}){}
  private get control(){return this.access.stores.control;}
  async record(principal:Reader,input:unknown,job?:any){
    admin(principal);const body=object(input),event=object(body.event);
    if(job&&event.origin!=='import')throw new HttpError(403,'import_original_required');
    if(typeof event.kind==='string'&&event.kind.startsWith('telegram_desktop_'))return this.exported(principal,body,job);
    const result=await this.sources.import(principal,body);
    if(job)await this.brought(job,result);
    return result;
  }
  /**
   * One message of a Telegram Desktop export (ADR-0464). What the archive holds already is not stored again, whether Nocheh
   * received it itself or an earlier export brought it: it counts as a duplicate and only the reactions on it are taken over.
   * A copy is kept all the same when the export has a photo or file that the archive lacks: of a message Nocheh received, as
   * evidence beside the live one (ADR-0156), and of an imported one as its newer version. A rich message gets its words as
   * its text (ADR-0514).
   */
  private async exported(principal:Reader,body:Record<string,unknown>,job?:any){
    const {value:offered,id}=sourceIdentity(body.event),value={...offered,text:messageText(offered.text,offered.payload)};
    const place=exportedPlace(body.export),control=this.control,own=observedSource(value).object;
    const held=await heldMessage(this.access.stores.archive,value,id,place),again=held?.events.has(id)===true;
    const supplied=Array.isArray(body.artifacts)&&body.artifacts.some(item=>object(item).state==='pending'&&!String(object(item).source_ref).startsWith('desktop:thumbnail:'));
    let result:{id:string;reference:SourceReference;duplicate:boolean;telegram_replies:number;held?:true;live_copy?:true};
    if(held&&!again&&(held.file||!supplied))result={id:held.reference.id,reference:held.reference,duplicate:true,held:true,...(held.live?{live_copy:true as const}:{}),telegram_replies:0};
    else {
      // The same record again finishes an import that was cut short, also when its chat has another name by now. A copy of a
      // message that is held stands with it: under its number, and in its topic, which an export only tells by replies.
      const known=held&&{...value,source_id:held.identity.external_id,payload:{...value.payload as object,topic_id:held.topic}};
      const event=again?(await this.sources.record(principal,id)).event:known?{...known,source:{...observedSource(known),object:held.identity}}:value;
      result=await this.sources.import(principal,{...body,event});
      if((await this.access.retirements?.liveCopies([result.id]))?.has(result.id))result={...result,live_copy:true};
    }
    await keepReactions(control,held?.id??sourceObjectId(own),value.scope,listedReactions(value.payload,place.emojis));
    // A message Nocheh received itself is no message of the import: it is prepared and learned as every live one is.
    if(job&&!(result.held&&result.live_copy))await this.brought(job,result,id);
    return result;
  }
  private async brought(job:any,{id,reference}:{id:string;reference:SourceReference},offered=id):Promise<void> {
    await this.control.query(`INSERT INTO import_sources(job_id,event_id,source_reference,offered_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[job.id,id,reference,offered===id?null:offered]);
    const saved=(await this.control.query('SELECT source_reference FROM import_sources WHERE job_id=$1 AND event_id=$2',[job.id,id])).rows[0];
    if(canonical(saved.source_reference)!==canonical(reference))throw new HttpError(409,'import_source_conflict');
  }
  async upload(principal:Reader,id:string,input:unknown,job?:any){
    admin(principal);
    if(job){
      const artifact=(await this.access.stores.archive.query('SELECT event_id FROM artifacts WHERE id=$1',[id])).rows[0];
      if(!artifact||!(await this.control.query('SELECT 1 FROM import_sources WHERE job_id=$1 AND event_id=$2',[job.id,artifact.event_id])).rowCount)
        throw new HttpError(403,'import_source_denied');
    }
    return this.sources.upload(principal,id,input);
  }
  /** Mark written imports ready once all their messages are prepared, then tell the owner once in Telegram. */
  async settle():Promise<number>{
    for(const job of await preparedImports(this.control))
      await this.control.query('UPDATE workflow_imports SET ready_at=now() WHERE id=$1 AND ready_at IS NULL',[job.id]);
    const ready=(await this.control.query('SELECT id,label,total FROM workflow_imports WHERE ready_at IS NOT NULL AND ready_notice IS NULL ORDER BY ready_at,id LIMIT 5')).rows;
    const owner=this.delivery?.owner();let told=0;
    for(const job of ready){
      if(!this.delivery||!owner){await this.control.query("UPDATE workflow_imports SET ready_notice='off' WHERE id=$1",[job.id]);continue;}
      const failed=(await importProgress(this.control,job.id)).failed;
      const text=fillTemplate((await ownerPrompts(this.control))['imports.ready']??importReady,{chats:job.label||'Telegram export',
        messages:job.total.toLocaleString('en-US'),failed:failed?failed.toLocaleString('en-US'):null}).slice(0,4000);
      let result:Record<string,unknown>;
      // The owner's private chat where it is in Telegram now (ADR-0252); a chat the directory does not know yet waits.
      try{result=await this.delivery.call('telegram.notice',{id:digest('import-ready:'+job.id),...telegramTarget(owner),text},30000);}catch{return told;}
      // Telegram not connected yet: try again on a later pass. An unclear send is never repeated.
      if(result.state==='not_started')return told;
      await this.control.query('UPDATE workflow_imports SET ready_notice=$2 WHERE id=$1',[job.id,result.state==='done'?'sent':'uncertain']);told++;
    }
    return told;
  }
  async approveLearning(principal:Reader,input:unknown,job?:any){
    admin(principal);const body=object(input),batch=string(body.batch,200),ids=body.event_ids;
    if(body.approved!==true||!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))||new Set(ids).size!==ids.length)
      throw new HttpError(400,'invalid_import_review');
    if(job&&(!job.review_approved||batch!==job.id))throw new HttpError(403,'import_consent_required');
    let events=ids as string[];
    if(job) {
      // Each message by the id it has here. One that came with an id the archive does not know is one Nocheh received itself.
      const brought=new Map((await this.control.query('SELECT event_id,coalesce(offered_id,event_id) AS offered FROM import_sources WHERE job_id=$1 AND coalesce(offered_id,event_id)=ANY($2::text[])',
        [job.id,ids])).rows.map(row=>[row.offered as string,row.event_id as string]));
      if((await this.access.archive.capturedMany(events.filter(id=>!brought.has(id)))).size)throw new HttpError(403,'import_source_denied');
      events=[...new Set(brought.values())];
    }
    const references:SourceReference[]=[];
    // One of them may have been removed for good as off the record since (ADR-0456); there is nothing to learn from it.
    const removed=new Set((await this.control.query('SELECT event_id FROM off_record_purged_events WHERE event_id=ANY($1::text[])',[events])).rows.map(row=>row.event_id as string));
    for(const id of [...events].sort())try{references.push((await this.access.archive.captured(id)).reference);}
    catch(error){if(!removed.has(id)||!(error instanceof HttpError&&error.status===404))throw error;}
    // A private chat that is not the owner's, and Nocheh's answer to the owner's ask about a member, are never learned:
    // no yes is kept for them, as setConsent refuses one (step 4). They are left out of the approval.
    const learnable:SourceReference[]=[];for(const source of references)if(!await this.access.privateHold(source))learnable.push(source);
    const operation='import-review:'+digest(canonical([batch,references]));
    return new OwnerCommands(this.control).run(principal,operation,{kind:'import_review',batch,references},async db=>{
      let changed=0;
      for(const source of learnable){
        // A replay or another import cannot override a later explicit owner
        // revocation. Subsequent changes use revision-checked consent controls.
        changed+=(await db.query(`INSERT INTO learning_consent(event_id,enabled,reason,revision) VALUES($1,true,'owner',1)
          ON CONFLICT DO NOTHING`,[source.id])).rowCount??0;
      }
      return {approved:true,accepted:learnable.length,newly_enabled:changed,telegram_replies:0};
    // Approving an import only allows learning (ADR-0292).
    },{notes:'all'});
  }
}
