import {blockingPublications} from './publications.js';
import type pg from 'pg';
import {type KeyKind,type Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {HttpError,object,string} from '../http.js';
import type {Agent} from '../agent/agent.js';
import {observation,type Observation} from '../workflows/pipeline.js';
import {enterFamily,leaveFamily,releaseOperation,type ExecutionAuthority} from '../workflows/store.js';
import type {SourceAccessRepository} from './access.js';
import type {DerivedRepository,DerivativeReference} from './derived.js';
import type {RuntimeTurnRepository} from './turns.js';
import {carriesForward,type GuardBinding} from './guards.js';
import {RuntimeProfileRepository} from './runtime-profiles.js';
import {ownerChat} from '../assistant-policy.js';
import {servedGroup} from '../spaces.js';
import {closeEvent} from './one-time-keys.js';
import {activeAgent} from '../agent/agents.js';

export const managedStorageSchema=`
CREATE TABLE IF NOT EXISTS managed_runs (
 event_id text PRIMARY KEY,channel text NOT NULL CHECK(channel IN ('browser','scheduler','background')),
 source_reference jsonb NOT NULL,scope text NOT NULL,space_id text NOT NULL,logical_profile text NOT NULL,conversation_id text NOT NULL,
 binding jsonb NOT NULL,state text NOT NULL DEFAULT 'captured' CHECK(state IN ('captured','running','done','failed','cancelled','interrupted')),
 admitted boolean NOT NULL DEFAULT true,actor text,owner_epoch integer,lease_until timestamptz,
 cancel_requested boolean NOT NULL DEFAULT false,input_reference jsonb,result_reference jsonb,error_code text,job_id text,
 revision integer NOT NULL DEFAULT 1,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS managed_conversation_busy ON managed_runs(scope,logical_profile,conversation_id)
 WHERE admitted AND state IN ('captured','running');
CREATE INDEX IF NOT EXISTS managed_run_lease ON managed_runs(lease_until) WHERE state='running';
ALTER TABLE managed_runs ADD COLUMN IF NOT EXISTS launch_requested_at timestamptz;
-- Background job runs joined browser and scheduled runs after the first table.
ALTER TABLE managed_runs DROP CONSTRAINT IF EXISTS managed_runs_channel_check;
ALTER TABLE managed_runs ADD CONSTRAINT managed_runs_channel_check CHECK(channel IN ('browser','scheduler','background'));
-- Who a run is for and which agent it was made for (ADR-0305): its one-time key names both, and a key for anyone else
-- never drives it. Null only on a row Nocheh made without a person, which is never claimed.
ALTER TABLE managed_runs ADD COLUMN IF NOT EXISTS person text CHECK(person IS NULL OR person='owner' OR person ~ '^[a-f0-9]{64}$');
ALTER TABLE managed_runs ADD COLUMN IF NOT EXISTS agent text CHECK(agent IS NULL OR agent ~ '^[a-z][a-z0-9-]{0,31}$');
`;
const closed=new Set(['done','failed','cancelled','interrupted']);
/**
 * The kinds of one-time key a managed run's pass is (ADR-0305). A browser run is the owner's own chat turn, so its key is
 * a turn's; its event is the run's own operation id, never a Telegram message's.
 */
const runKeys=(channel:string):readonly KeyKind[]=>channel==='browser'?['turn']:['scheduled','background'];
export const managedIdentity=(value:unknown)=>{const id=string(value,128);if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new HttpError(400,'invalid_run_identity');return id;};
export const managedEventId=(value:unknown)=>{const id=string(value,64);if(!/^[a-f0-9]{64}$/.test(id))throw new HttpError(400,'invalid_run_identity');return id;};
export type ManagedInput={principal:Reader;text:string;transcripts:string[];files:Record<string,unknown>[];source_key:string};

/** Claims and receipts share one recovery protocol. Each channel provides its
 * authorized typed root and prepared input through explicit repositories. */
export abstract class ManagedExecutionRepository {
  protected abstract readonly channel:'browser'|'scheduler'|'background';
  protected abstract readonly family:'browser'|'schedules'|'background';
  protected readonly rebindBeforeLaunch:boolean=false;
  /** A background job's run goes on across quiet epochs, and keeps its binding when relaunched, while that binding carries
   *  (`carriesForward`, ADR-0208). Browser and scheduled runs need their exact binding. */
  protected readonly carries:boolean=false;
  protected get resultKind():string{return this.channel==='browser'?'browser_result':'scheduled_result';}
  protected get protocol():string{return this.channel==='browser'?'managed-browser-v2':'managed-scheduler-v2';}
  protected abstract sourceAllowed(row:any,binding:GuardBinding):Promise<void>;
  protected abstract readiness(row:any):Promise<Observation>;
  protected abstract build(row:any):Promise<{reference:DerivativeReference;input:ManagedInput}>;
  protected async contextDetails(_row:any):Promise<Record<string,unknown>>{return {};}
  /** When a run's credential expires, in epoch milliseconds; a background job's run lasts longest. */
  protected async credentialExpiry(_row:any):Promise<number>{return Date.now()+600000;}
  protected workflowJob(id:string){return this.channel==='browser'?id:'run:'+id;}
  constructor(readonly access:SourceAccessRepository,readonly derived:DerivedRepository,
    readonly turns:RuntimeTurnRepository,readonly token:string,readonly agent:Agent){}
  protected get control(){return this.access.stores.control;}
  protected get guards(){return this.access.guards;}
  protected async row(id:string){return (await this.control.query("SELECT * FROM managed_runs WHERE event_id=$1 AND channel=$2",[id,this.channel])).rows[0];}
  /** Another chat this channel's runs may be in, besides the owner's private chat and the served groups: none here. */
  protected otherScope(_scope:string):boolean{return false;}
  protected scope(value:unknown){const scope=string(value,64),policy=this.access.policy();
    const owner=ownerChat(policy);if(!policy.owner_id||!owner||scope!==owner&&!servedGroup(scope)&&!this.otherScope(scope))throw new HttpError(403,'run_scope_denied');return scope;}
  protected principal(row:any):Reader {return {admin:false,scope:row.scope===ownerChat(this.access.policy())?null:row.scope,space:row.space_id,
    turnEvent:row.event_id,logical_profile:row.logical_profile,generation:row.binding.generation,guard_epoch:row.binding.epoch,revision:row.binding.epoch};}
  protected async scoped(input:unknown){const body=object(input),id=managedEventId(body.event_id),scope=this.scope(body.scope),profile=managedIdentity(body.profile),row=await this.row(id);
    if(!row||row.scope!==scope)throw new HttpError(404,'captured_run_not_found');
    if(profile!==row.logical_profile||body.conversation!==undefined&&body.conversation!==row.conversation_id)throw new HttpError(403,'run_profile_mismatch');return row;}
  protected async profile(scope:string,space:string,profile:string,binding:GuardBinding){
    const entry=await new RuntimeProfileRepository(this.access).resolve({admin:true,scope:null},{profile,space});
    if(entry.logical_profile!==profile||entry.scope!==scope)throw new HttpError(403,'profile_scope_denied');
    if(entry.generation!==binding.generation||entry.guard_epoch!==binding.epoch)throw new HttpError(409,'guard_context_changed');
  }
  protected async bound(binding:GuardBinding){if(this.carries)await this.guards.assertCarried(binding);else await this.guards.assertCurrent(binding);}
  protected async current(row:any){this.scope(row.scope);await this.bound(row.binding);
    await this.profile(row.scope,row.space_id,row.logical_profile,row.binding);
    await this.sourceAllowed(row,row.binding);await this.bound(row.binding);}
  protected async fence(db:pg.PoolClient,binding:GuardBinding){
    const row=(await db.query('SELECT i.generation,g.epoch,g.mode FROM installation i CROSS JOIN guard_state g WHERE i.singleton AND g.singleton FOR SHARE OF i,g')).rows[0];
    const guard=row&&{generation:row.generation,epoch:Number(row.epoch),mode:row.mode};
    if(!guard||!(this.carries?await carriesForward(db,binding,guard):canonical(guard)===canonical(binding)))throw new HttpError(409,'guard_context_changed');
    if((await db.query(`SELECT 1 FROM guard_publications WHERE ${blockingPublications} LIMIT 1`)).rowCount)throw new HttpError(409,'guard_transition_pending');
  }
  /** Capture/admission is not a prepared execution context. Bind after initial
   * extraction/selection, before the first native request can exist. A run that carries keeps the binding it was given. */
  protected async bindPrepared(row:any,epoch:number){
    if((await this.readiness(row)).state!=='completed')throw new HttpError(409,'run_preparation_pending');
    if(!this.rebindBeforeLaunch)await this.bound(row.binding);
    const binding=this.carries?row.binding:await this.guards.state();this.scope(row.scope);
    await this.profile(row.scope,row.space_id,row.logical_profile,binding);
    if(binding.generation!==row.binding.generation)throw new HttpError(409,'audience_context_changed');
    await this.sourceAllowed(row,binding);
    const db=await this.control.connect();try{await db.query('BEGIN');await this.fence(db,binding);
      const owner=(await db.query("SELECT * FROM workflow_owners WHERE family=$1 FOR SHARE",[this.family])).rows[0];
      if(owner.owner!=='inngest'||!owner.admission||owner.epoch!==epoch||row.owner_epoch!==epoch)throw new HttpError(409,'workflow_owner_changed');
      await db.query(`UPDATE managed_runs SET binding=$2,launch_requested_at=now(),revision=revision+1,updated_at=now()
        WHERE event_id=$1 AND state='captured' AND NOT cancel_requested AND launch_requested_at IS NULL`,[row.event_id,binding]);
      const saved=(await db.query('SELECT * FROM managed_runs WHERE event_id=$1',[row.event_id])).rows[0];
      if(saved.state!=='captured'||saved.cancel_requested)throw new HttpError(409,'run_lease_lost');
      await db.query('COMMIT');await this.current(saved);return saved;
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  async context(input:unknown){const body=object(input);let row=await this.row(managedEventId(body.event_id));
    const owner=(await this.control.query("SELECT * FROM workflow_owners WHERE family=$1",[this.family])).rows[0];
    if(!row?.admitted||owner.owner!=='inngest'||!owner.admission||owner.epoch!==body.owner_epoch||row.owner_epoch!==owner.epoch)throw new HttpError(409,'workflow_owner_changed');
    if(row.state==='captured'&&!row.launch_requested_at)row=await this.bindPrepared(row,owner.epoch);
    await this.current(row);return {event_id:row.event_id,scope:row.scope,space:row.space_id,profile:row.logical_profile,conversation:row.conversation_id,
      revision:row.binding.epoch,generation:row.binding.generation,actor:'run_'+row.event_id,owner_epoch:owner.epoch,storage_layout:'original-only-v1',...await this.contextDetails(row)};
  }
  protected async savedInput(row:any):Promise<ManagedInput>{
    const ref=row.input_reference,data=(await this.derived.pool.query('SELECT content,content_hash FROM derived_artifacts WHERE id=$1',[ref?.id])).rows[0];
    if(!data||data.content_hash!==ref.input_hash||digest(data.content)!==ref.input_hash)throw new HttpError(409,'run_input_conflict');return JSON.parse(data.content.toString());
  }
  async claim(input:unknown){
    if(this.token.length<24)throw new HttpError(503,'service_credential_required');
    const body=object(input);await this.context(body);const row=await this.scoped(body);
    if(body.actor!=='run_'+row.event_id)throw new HttpError(403,'run_actor_mismatch');
    if(row.state!=='captured')return {claimed:false,event_id:row.event_id,state:row.state};
    // The run's one-time key (ADR-0305), for the person and agent its row was made for, checked before the run is claimed
    // so a run nobody can be named for never starts. A browser run is the owner's.
    const person=this.channel==='browser'?'owner':row.person;
    if(!person)throw new HttpError(409,'one_time_key_person_required');
    if(row.agent&&row.agent!==activeAgent)throw new HttpError(409,'one_time_key_agent_changed');
    const key={kind:this.channel==='scheduler'?'scheduled' as const:this.channel==='browser'?'turn' as const:'background' as const,subject:row.event_id,attempt:1,
      person:person as string,agent:row.agent??null};
    const built=await this.build(row),expires=await this.credentialExpiry(row),db=await this.control.connect();let held=false;
    try {
      held=await enterFamily(db,this.family,'inngest',Number(body.owner_epoch));if(!held)throw new HttpError(409,'workflow_owner_changed');
      await db.query('BEGIN');await this.fence(db,row.binding);
      const owner=(await db.query("SELECT * FROM workflow_owners WHERE family=$1 FOR SHARE",[this.family])).rows[0];
      if(owner.owner!=='inngest'||!owner.admission||owner.epoch!==body.owner_epoch)throw new HttpError(409,'workflow_owner_changed');
      const changed=await db.query(`UPDATE managed_runs SET state='running',actor=$2,owner_epoch=$3,input_reference=$4,
        lease_until=now()+interval '60 seconds',revision=revision+1,updated_at=now() WHERE event_id=$1 AND state='captured' AND NOT cancel_requested RETURNING event_id`,
        [row.event_id,body.actor,body.owner_epoch,built.reference]);
      if(!changed.rowCount){await db.query('COMMIT');return {claimed:false,event_id:row.event_id,state:(await this.row(row.event_id)).state};}
      await db.query(`INSERT INTO workflow_receipts(workflow_id,step,attempt,state) SELECT id,$2,1,'started' FROM workflow_registry WHERE family=$3 AND job_id=$1
        ON CONFLICT(workflow_id,step,attempt) DO NOTHING`,[this.workflowJob(row.event_id),this.channel,this.family]);
      await db.query('COMMIT');
    }catch(error){await db.query('ROLLBACK');throw error;}finally{await releaseOperation(db,async()=>{if(held)await leaveFamily(db,this.family);});}
    await this.current(row);await this.turns.binding(built.input.principal);
    return {claimed:true,event_id:row.event_id,state:'running',channel:this.channel,scope:row.scope,owner:row.scope===ownerChat(this.access.policy()),
      guard_mode:row.binding.mode,text:built.input.text,source_key:built.input.source_key,payload:{profile:row.logical_profile,space:row.space_id,conversation_id:row.conversation_id},
      archive_credential:await this.turns.prepared.audience.turn(this.token,built.input.principal,row.event_id,expires,key,this.carries?row.binding:undefined)};
  }
  async prepare(input:unknown){const row=await this.scoped(input);await this.leased(row,object(input));const saved=await this.savedInput(row);
    await this.turns.binding(saved.principal);await this.current(row);return {transcripts:saved.transcripts,files:saved.files};}
  protected async leased(row:any,body:Record<string,unknown>){
    if(row.actor!==body.actor||row.owner_epoch!==body.owner_epoch||row.state!=='running'||!row.lease_until||row.lease_until<=new Date()||row.cancel_requested)
      throw new HttpError(409,'run_lease_lost');await this.context(body);await this.current(row);
  }
  async heartbeat(input:unknown){const body=object(input),row=await this.scoped(body);
    if(row.cancel_requested)return {event_id:row.event_id,state:row.state,cancel_requested:true};
    await this.leased(row,body);const db=await this.control.connect();try{await db.query('BEGIN');await this.fence(db,row.binding);
      const changed=await db.query(`UPDATE managed_runs SET lease_until=now()+interval '60 seconds',updated_at=now() WHERE event_id=$1 AND actor=$2
        AND owner_epoch=$3 AND state='running' AND lease_until>now() AND NOT cancel_requested RETURNING event_id`,[row.event_id,body.actor,body.owner_epoch]);
      if(!changed.rowCount)throw new HttpError(409,'run_lease_lost');await db.query('COMMIT');return {event_id:row.event_id,state:'running',cancel_requested:false};
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}}
  protected async complete(row:any,result:any,reference:DerivativeReference){
    const db=await this.control.connect();try{await db.query('BEGIN');
      const saved=(await db.query('SELECT * FROM managed_runs WHERE event_id=$1 FOR UPDATE',[row.event_id])).rows[0];
      if(saved.result_reference){if(canonical(saved.result_reference)!==canonical(reference))throw new HttpError(409,'run_result_conflict');await db.query('COMMIT');return {event_id:row.event_id,state:saved.state,duplicate:true};}
      // Retain late evidence without claiming that its execution stayed supervised.
      const guard=(await db.query('SELECT i.generation,g.epoch,g.mode FROM installation i CROSS JOIN guard_state g WHERE i.singleton AND g.singleton FOR SHARE OF i,g')).rows[0];
      const moved=this.carries?!await carriesForward(db,row.binding,{generation:guard.generation,epoch:Number(guard.epoch),mode:guard.mode}):
        guard.generation!==row.binding.generation||Number(guard.epoch)!==row.binding.epoch;
      const interrupted=saved.state==='interrupted'||!saved.lease_until||saved.lease_until<=new Date()||moved;
      const state=interrupted?'interrupted':saved.cancel_requested?'cancelled':result.state;
      await db.query(`UPDATE managed_runs SET state=$2,result_reference=$3,error_code=$4,lease_until=NULL,revision=revision+1,updated_at=now() WHERE event_id=$1`,
        [row.event_id,state,reference,interrupted?'execution_interrupted':result.error_code]);
      await db.query("UPDATE runtime_turns SET state='closed',closed_at=now() WHERE id=$1 AND state='open'",[row.event_id]);
      // The run ended: its one-time key closes with it (ADR-0305).
      await closeEvent(db,row.event_id,runKeys(this.channel),state==='done'||state==='failed'?'run_finished':state==='cancelled'?'run_cancelled':'run_interrupted');
      await db.query(`UPDATE workflow_receipts SET state=$2,receipt_id=$3,updated_at=now() WHERE step=$4 AND workflow_id IN
        (SELECT id FROM workflow_registry WHERE family=$5 AND job_id=$1) AND state IN ('started','ambiguous')`,[this.workflowJob(row.event_id),state==='done'?'done':state==='interrupted'?'ambiguous':'failed',reference.id,this.channel,this.family]);
      await db.query('COMMIT');return {event_id:row.event_id,state,duplicate:false};
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  async finish(input:unknown){const body=object(input),row=await this.row(managedEventId(body.event_id));
    if(!row?.actor||row.actor!==body.actor||!row.input_reference)throw new HttpError(403,'run_actor_mismatch');
    const state=string(body.state,32);if(!closed.has(state))throw new HttpError(400,'invalid_run_state');
    const code=body.error_code===null||body.error_code===undefined?null:['managed_execution_failed','runtime_execution_interrupted','execution_interrupted','model_unavailable','intentional_silence','job_box_unavailable','job_machine_unavailable'].includes(String(body.error_code))?body.error_code:'managed_execution_failed';
    const result={state,text:string(body.text??'',1000000),session:managedIdentity(body.session),error_code:code};
    const reference=await this.derived.record({operation_id:this.channel+'-result:'+row.event_id,source:row.source_reference,parents:[row.input_reference],
      kind:this.resultKind,content:Buffer.from(canonical(result)),producer:this.agent.id,producer_version:this.protocol,configuration:{binding:row.binding},
      provenance:{actor:row.actor,input:row.input_reference}});
    return this.complete(row,result,reference);
  }
  protected async recover(row:any){const result=await this.derived.checkpoint(this.channel+'-result:'+row.event_id);
    if(!result)return false;
    if(result.kind!==this.resultKind||result.producer!==this.agent.id||result.producer_version!==this.protocol||digest(result.content)!==result.content_hash||
      result.provenance.actor!==row.actor||canonical(result.provenance.input)!==canonical(row.input_reference)||canonical(result.provenance.source)!==canonical(row.source_reference))throw new HttpError(409,'run_result_conflict');
    await this.complete(row,JSON.parse(result.content.toString()),{store:'derived',kind:'artifact',id:result.id,input_hash:result.content_hash});return true;
  }
  async observe(input:unknown){const row=await this.scoped(input);let visible=true;
    try{await this.current(row);}catch(error){if(!(error instanceof HttpError)||error.status>=500)throw error;visible=false;}
    if(row.cancel_requested||row.state==='interrupted'||row.state==='running'&&(!row.lease_until||row.lease_until<=new Date()))visible=false;
    let text='';if(visible&&row.result_reference){const result=(await this.derived.pool.query('SELECT content,content_hash FROM derived_artifacts WHERE id=$1',[row.result_reference.id])).rows[0];
      if(!result||result.content_hash!==row.result_reference.input_hash||result.content.length&&digest(result.content)!==result.content_hash)throw new HttpError(409,'run_result_conflict');
      // One that went with a message removed for good reads as none (ADR-0456).
      text=result.content.length?JSON.parse(result.content.toString()).text:'';}
    if(visible)await this.current(row);return {event_id:row.event_id,state:row.state,admitted:true,visible,text,conversation:row.conversation_id,owner_epoch:row.owner_epoch};}
  async active(input:unknown){const body=object(input),scope=this.scope(body.scope),profile=managedIdentity(body.profile),conversation=managedIdentity(body.conversation);
    const row=(await this.control.query("SELECT event_id FROM managed_runs WHERE channel=$4 AND scope=$1 AND logical_profile=$2 AND conversation_id=$3 AND state IN ('captured','running') ORDER BY created_at DESC LIMIT 1",[scope,profile,conversation,this.channel])).rows[0];
    return row?{active:true,...await this.observe({...body,event_id:row.event_id})}:{active:false,event_id:null};}
  async cancel(input:unknown){return this.cancelRow((await this.scoped(input)).event_id);}
  /** Cancel a run inside the caller's transaction: its runtime turn closes with it, so the broker refuses its next call. */
  protected async cancelIn(db:pg.PoolClient,id:string){
    await db.query("UPDATE managed_runs SET cancel_requested=true,state=CASE WHEN state='captured' THEN 'cancelled' ELSE state END,revision=revision+1,updated_at=now() WHERE event_id=$1 AND state IN ('captured','running')",[id]);
    await db.query("UPDATE runtime_turns SET state='closed',closed_at=now() WHERE id=$1 AND state='open'",[id]);
    await closeEvent(db,id,runKeys(this.channel),'run_cancelled');}
  protected async cancelRow(id:string){const db=await this.control.connect();try{await db.query('BEGIN');
    await this.cancelIn(db,id);await db.query('COMMIT');return {cancel_requested:true};
  }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}}
  protected async interrupt(id:string,code:string){const db=await this.control.connect();try{await db.query('BEGIN');
    await db.query("UPDATE managed_runs SET state='interrupted',error_code=$2,lease_until=NULL,revision=revision+1,updated_at=now() WHERE event_id=$1 AND state IN ('captured','running')",[id,code]);
    await db.query("UPDATE runtime_turns SET state='closed',closed_at=now() WHERE id=$1 AND state='open'",[id]);
    await closeEvent(db,id,runKeys(this.channel),'run_interrupted');
    await db.query("UPDATE workflow_receipts SET state='ambiguous',updated_at=now() WHERE step=$2 AND state='started' AND workflow_id IN (SELECT id FROM workflow_registry WHERE family=$3 AND job_id=$1)",[this.workflowJob(id),this.channel,this.family]);
    await db.query('COMMIT');
  }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}}
  protected status(row:any):Observation{return observation(row.state==='captured'?'waiting':row.state==='done'?'completed':row.state==='interrupted'?'ambiguous':row.state,
    row.state==='captured'?'admission':'assistant',row.actor?1:0,Date.now()+1000,row.state==='running'?'receipt_pending':row.state==='captured'?'prerequisite':null);}
  async run(id:string,authority:ExecutionAuthority):Promise<Observation>{
    const db=await this.control.connect();let held=false,locked=false;try{
      held=await enterFamily(db,this.family,authority.owner,authority.epoch);if(!held)return observation('waiting','admission',0,Date.now()+30000,'owner_paused');
      locked=(await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,803367)) AS locked',[id])).rows[0].locked;
      if(!locked)return observation('waiting','admission',0,Date.now()+1000,'receipt_pending');
      let row=await this.row(id);if(!row)return observation('skipped','admission');
      if(row.input_reference&&!row.result_reference&&await this.recover(row))row=await this.row(id);
      if(closed.has(row.state))return this.status(row);
      // The agent no longer runs this channel (the browser one since ADR-0289): close what is left instead of polling it.
      if(!(this.agent.channels as readonly string[]).includes(this.channel)){
        if(row.state==='captured')await this.cancelRow(id);else await this.interrupt(id,'runtime_channel_unavailable');
        return this.status(await this.row(id));
      }
      if(row.state==='captured'&&!row.launch_requested_at&&!row.cancel_requested&&row.owner_epoch===authority.epoch){
        const ready=await this.readiness(row);if(ready.state!=='completed')return observation('waiting',ready.stage,0,ready.next_attempt,'prerequisite');
        try{row=await this.bindPrepared(row,authority.epoch);}catch(error){
          if(!(error instanceof HttpError)||!['profile_not_found','profile_scope_denied','guard_context_changed','audience_context_changed','turn_source_denied','schedule_definition_changed','job_not_permitted','job_not_running'].includes(error.code))throw error;
          await this.cancelRow(id);return this.status(await this.row(id));
        }
      }
      let current=row.owner_epoch===authority.epoch;try{await this.current(row);}catch(error){if(!(error instanceof HttpError))throw error;
        // A run that carries waits out a publication still pending; the next look decides (ADR-0208).
        if(this.carries&&current&&error.code==='guard_transition_pending'&&!row.cancel_requested)return this.status(row);
        current=false;}
      const ref={channel:this.channel,event_id:id,attempt:1},start={owner_epoch:row.owner_epoch??authority.epoch};
      if(!current||row.cancel_requested){
        await this.cancelRow(id);
        try{await this.agent.cancelTurn(ref);}catch{}
        row=await this.row(id);if(row.state==='captured'||row.state==='cancelled')return this.status(row);
      }
      if(row.state==='captured'){
        const ready=await this.readiness(row);if(ready.state!=='completed')return observation('waiting',ready.stage,0,ready.next_attempt,'prerequisite');
      }
      try {
        const native=await this.agent.observeTurn(ref);
        if(current&&!row.cancel_requested&&row.state==='captured'&&['not_found','queued'].includes(String(native.state)))await this.agent.startTurn(ref,start);
        else if(native.state==='not_found'&&row.state==='running'||['ambiguous','failed','cancelled','done'].includes(String(native.state))) {
          await this.interrupt(id,'runtime_receipt_missing');
        }
      }catch{return observation('waiting','assistant',row.actor?1:0,Date.now()+30000,'runtime_unavailable');}
      row=await this.row(id);
      if(row.state==='running'&&row.lease_until<=new Date()){
        await this.interrupt(id,'execution_interrupted');row=await this.row(id);
      }
      return this.status(row);
    }finally{await releaseOperation(db,async()=>{if(locked)await db.query('SELECT pg_advisory_unlock(hashtextextended($1,803367))',[id]);if(held)await leaveFamily(db,this.family);});}
  }
}
