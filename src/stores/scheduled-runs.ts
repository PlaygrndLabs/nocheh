import type {Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {HttpError,object,string} from '../http.js';
import {agentOperation,type Agent} from '../agent/agent.js';
import {observation,type Observation} from '../workflows/pipeline.js';
import type {ExecutionAuthority} from '../workflows/store.js';
import type {SourceAccessRepository} from './access.js';
import {emptied,type DerivedRepository} from './derived.js';
import type {GuardBinding} from './guards.js';
import type {RuntimeTurnRepository} from './turns.js';
import {OperationRepository} from './operations.js';
import {ManagedExecutionRepository,managedEventId,managedIdentity,type ManagedInput} from './managed-execution.js';
import {issueClockGrant,type ScheduleRepository} from './schedules.js';
import {silentResult,type TelegramActionRepository} from './telegram-actions.js';
import {ownerChat} from '../assistant-policy.js';
import {servedDestination} from '../destinations.js';
import {currentChats} from './chats.js';
import {memberAssistant} from '../spaces.js';
import {memberReads} from './member-reads.js';

export class ScheduledRunRepository extends ManagedExecutionRepository {
  protected readonly channel='scheduler' as const;
  protected readonly family='schedules' as const;
  /** A member's own chat whose member has Personal assistant on: their own schedules run there, as them. */
  protected override otherScope(scope:string):boolean{return memberAssistant(scope);}
  /** The member whose own chat this run is in, as storage has it now; null for the owner's chat or a group. A member's chat
   *  that is no longer open, or whose member has Personal assistant off, has no runs. */
  private async member(row:any):Promise<string|null> {
    const owner=ownerChat(this.access.policy());if(!owner||row.scope===owner||!this.otherScope(row.scope))return null;
    const found=await memberReads(this.control,row.scope,owner);
    const on=found?(await this.control.query('SELECT 1 FROM members WHERE id=$1 AND assistant',[found.member])).rowCount:0;
    if(!found||!on)throw new HttpError(403,'run_scope_denied');
    return found.member;
  }
  /** Who the run reads as: the owner's chat or a group as before; a member's own chat as that member, with the reads
   *  storage binds for them (their chat and their joined groups), never the owner's chat or another member's. */
  private async runPrincipal(row:any):Promise<Reader> {
    const principal=this.principal(row),member=await this.member(row);
    return member===null?principal:this.access.bindReads({...principal,member});
  }
  constructor(access:SourceAccessRepository,derived:DerivedRepository,turns:RuntimeTurnRepository,token:string,agent:Agent,
    readonly schedules:ScheduleRepository,readonly actions:TelegramActionRepository,
    /** The owner's card for a result that waits for them (ActionCommandRepository.offer). */
    readonly offer?:(result:Record<string,any>)=>Promise<unknown>){super(access,derived,turns,token,agent);}
  protected async readiness(_row:any){return observation('completed','preparation');}
  private async version(row:any){
    const version=(await this.control.query('SELECT * FROM schedule_versions WHERE id=$1',[row.schedule_version])).rows[0];
    if(!version||version.schedule_id!==digest(canonical([row.logical_profile,row.job_id])))throw new HttpError(409,'schedule_definition_changed');return version;
  }
  protected async sourceAllowed(row:any,binding:GuardBinding){
    await new OperationRepository(this.control).verify(row.source_reference);
    const version=await this.version(row),active=(await this.control.query(`SELECT s.scope,v.execution_version,v.configuration FROM workflow_schedules s
      JOIN schedule_versions v ON v.id=s.version_id WHERE s.id=$1`,[version.schedule_id])).rows[0];
    if(!active||active.scope!==row.scope||active.execution_version!==version.execution_version||active.configuration.removed||row.space_id!==row.scope)
      throw new HttpError(409,'schedule_definition_changed');
    const trigger=await this.derived.checkpoint('scheduled-trigger:'+row.event_id);
    if(!trigger||trigger.kind!=='scheduled_trigger'||trigger.id!==row.trigger_reference?.id||trigger.content_hash!==row.trigger_reference?.input_hash||
      canonical(trigger.operation_reference)!==canonical(row.source_reference)||trigger.content_hash!==row.source_reference.input_hash)
      throw new HttpError(409,'run_input_conflict');
    if(binding.mode==='on')await this.guards.read('derived_artifacts:'+version.prompt_reference.id,binding);
  }
  protected override async contextDetails(row:any){const version=await this.version(row),member=await this.member(row);
    return {logical_profile:row.logical_profile,job_id:row.job_id,job_revision:version.document_hash,definition:version.configuration,
      ...(member!==null?{member}:{})};}
  protected async build(row:any){
    await this.current(row);const principal=await this.runPrincipal(row),version=await this.version(row);
    await this.turns.register(principal,{logical_profile:row.logical_profile,job:row.job_id});
    let text:string;
    if(row.binding.mode==='on')text=string(object((await this.guards.read('derived_artifacts:'+version.prompt_reference.id,row.binding)).value).text,100000);
    else {
      const prompt=await this.derived.checkpoint('schedule-prompt:'+version.id);
      if(!prompt||prompt.id!==version.prompt_reference.id||prompt.content_hash!==version.prompt_reference.input_hash)throw new HttpError(409,'run_input_conflict');
      text=prompt.content.toString();
    }
    const input:ManagedInput={principal,text,transcripts:[],files:[],source_key:'nocheh:operation:'+row.event_id};
    await this.turns.prepared.allow(principal,input);
    const reference=await this.derived.record({operation_id:'scheduler-input:'+row.event_id,source:row.source_reference,
      parents:[version.prompt_reference,row.trigger_reference],kind:'runtime_context',content:Buffer.from(canonical(input)),
      producer:'nocheh',producer_version:this.protocol,configuration:{binding:row.binding,profile:row.logical_profile,job_id:row.job_id},provenance:{binding:row.binding}});
    await this.current(row);return {reference,input};
  }
  /** Runtime delivery check for a scheduled turn credential. The server has
   * already asserted the guard binding, open runtime turn and run lease. */
  async deliveryAllowed(principal:Reader):Promise<boolean>{
    const row=principal.turnEvent?await this.row(principal.turnEvent):null;
    if(!row?.admitted||row.space_id!==principal.space||row.logical_profile!==principal.logical_profile||
      (row.scope===ownerChat(this.access.policy())?null:row.scope)!==principal.scope)return false;
    try{await this.current(row);return true;}catch(error){if(error instanceof HttpError&&error.status<500)return false;throw error;}
  }
  override async cancel(input:unknown){const row=await this.row(managedEventId(object(input).event_id));
    if(!row)throw new HttpError(404,'captured_run_not_found');return this.cancelRow(row.event_id);}
  async recoverExpired(){
    const rows=(await this.control.query("SELECT event_id FROM managed_runs WHERE channel='scheduler' AND state='running' AND (lease_until IS NULL OR lease_until<=now()) ORDER BY event_id LIMIT 100")).rows;
    for(const {event_id:id} of rows){const row=await this.row(id);if(!await this.recover(row))await this.interrupt(id,'execution_interrupted');}
    return {recovered:true,count:rows.length};
  }
  async history(input:unknown){const body=object(input),profile=managedIdentity(body.profile),job=managedIdentity(body.job_id);
    const rows=(await this.control.query("SELECT * FROM managed_runs WHERE channel='scheduler' AND logical_profile=$1 AND job_id=$2 ORDER BY created_at DESC,event_id DESC LIMIT 100",[profile,job])).rows;
    const runs=[],gone=await emptied(this.derived.pool,rows.flatMap(row=>row.result_reference?.id??[]));
    for(const row of rows){const observed=await this.observe({event_id:row.event_id,scope:row.scope,profile});
      let session=null;if(observed.visible&&row.result_reference&&!gone.has(row.result_reference.id)){const receipt=await this.derived.checkpoint('scheduler-result:'+row.event_id);session=receipt?JSON.parse(receipt.content.toString()).session:null;}
      runs.push({event_id:row.event_id,state:row.state,created_at:row.created_at,error_code:row.error_code,text:observed.text,
        native_session:session,payload:{profile:observed.visible?this.turns.profile(this.principal(row),row.binding):null,logical_profile:profile}});
    }return {runs};
  }
  /** One schedule's runs for the Schedules page, newest first: when each began and ended, whether it was timed or Run now,
   *  and how it ended; never what it said (ADR-0266). A schedule is named by its chat and job, as the page lists it. */
  async runLog(scope:string,job:string){
    const chat=string(scope,200),id=managedIdentity(job);
    const rows=(await this.control.query(`SELECT r.event_id,r.created_at,r.updated_at,r.state,r.fire_reason,r.error_code,r.result_reference,
      v.configuration->>'deliver' AS deliver,(SELECT a.state FROM telegram_action_requests a WHERE a.source_reference->>'id'=r.event_id
      ORDER BY a.created_at DESC LIMIT 1) AS send
      FROM managed_runs r LEFT JOIN schedule_versions v ON v.id=r.schedule_version
      WHERE r.channel='scheduler' AND r.scope=$1 AND r.job_id=$2 ORDER BY r.created_at DESC,r.event_id DESC LIMIT 50`,[chat,id])).rows;
    // One whose result went with a message removed for good still shows how it ended (ADR-0456).
    const gone=await emptied(this.derived.pool,rows.flatMap(row=>row.result_reference?.id??[]));
    const runs=[];
    for(const row of rows) {
      let result:string;
      if(['captured','running'].includes(row.state))result='running';
      else if(row.state==='cancelled')result=['missed','overlap'].includes(row.fire_reason)?'skipped':'stopped';
      else if(row.state!=='done')result='failed';
      else {
        // A run with only [SILENT] had nothing new; Run now in the owner's private chat said so in one line.
        const removed=gone.has(row.result_reference?.id),receipt=row.result_reference&&!removed?await this.derived.checkpoint('scheduler-result:'+row.event_id):null;
        const said=receipt?String(JSON.parse(receipt.content.toString()).text??''):'';
        if(!removed&&(!said.trim()||silentResult(said)))result='nothing_new';
        else if(row.send==='done')result='sent';
        else if(row.send==='proposed')result='waiting';
        else if(row.send==='rejected')result='declined';
        else if(['approved','running'].includes(row.send))result='sending';
        else result=row.deliver==='telegram'?'not_sent':'kept';
      }
      runs.push({id:row.event_id.slice(0,12),started_at:row.created_at,finished_at:result==='running'?null:row.updated_at,
        trigger:row.fire_reason==='manual'?'run_now':row.fire_reason==='catch_up'?'catch_up':'timed',result,error_code:row.error_code??null});
    }
    return {runs};
  }
  async delivery(input:unknown){return this.actions.requestScheduled({admin:true,scope:null},managedEventId(object(input).event_id));}
  /** Nocheh delivers a completed run itself, and a result that waits for the owner gets its card here; Hermes no longer
   *  asks for either (ADR-0290). A card that cannot be posted leaves the result in the Inbox. */
  override async run(id:string,authority:ExecutionAuthority):Promise<Observation>{const result=await super.run(id,authority);
    if(result.state==='completed'){const sent=await this.delivery({event_id:id});if(this.offer)await this.offer(sent as Record<string,any>).catch(()=>{});}
    // A run that stopped partway sent nothing; the owner hears it once instead of silence.
    else if(result.state==='ambiguous'||result.state==='failed')await this.actions.scheduleFailed(id);
    return result;}
  async operation(job:string,authority:ExecutionAuthority):Promise<Observation>{
    if(job.startsWith('run:'))return this.run(managedEventId(job.slice(4)),authority);
    const match=/^schedule:([a-f0-9]{64}):([a-f0-9]{64})$/.exec(job);if(!match)return observation('failed','admission');
    const row=(await this.control.query(`SELECT s.*,v.prompt_reference,v.configuration FROM workflow_schedules s
      JOIN schedule_versions v ON v.id=s.version_id WHERE s.id=$1`,[match[1]])).rows[0];
    if(!row||row.cursor!==match[2])return observation('skipped','schedule');
    const binding=await this.guards.state();
    // A schedule in a chat Nocheh no longer serves does not run, as before, and its retries go on so it runs once the group
    // is selected again. The owner is told once per fire that cannot run: the cursor stays while the schedule cannot advance,
    // whatever moves the epoch meanwhile (a reaction does, often), and moves on once it runs (ADR-0254).
    try{await this.profile(row.scope,row.scope,row.logical_profile,binding);}catch(error){
      if(error instanceof HttpError&&(error.status===403||error.status===404)&&!servedDestination(this.access.policy(),row.scope,await currentChats()))
        await this.actions.ownerNotice(digest(canonical(['schedule-not-run-v1',row.id,row.scope,row.cursor])),'schedule_not_run',{chat:row.scope,reason:'reason_not_served'});
      throw error;
    }
    if(binding.mode==='on')await this.guards.prepare(row.prompt_reference,this.schedules.detectorVersion,this.schedules.detect);
    const ownership=await this.schedules.ownership();
    if(ownership.owner!==authority.owner||ownership.epoch!==authority.epoch||!ownership.admission)return observation('waiting','schedule',0,Date.now()+30000,'owner_paused');
    // Hermes may capture one timed fire of this cursor only while this advance runs (ADR-0290). An advance this side
    // gave up on (its call timed out) may still be capturing, so its grant then ends only when it expires.
    const grant=await issueClockGrant(this.control,row.id,row.cursor,authority.epoch);
    const result=await agentOperation(this.agent,'advanceSchedules')({logical_profile:row.logical_profile,job_id:row.job_id,cursor:row.cursor,owner_epoch:authority.epoch});
    await this.control.query('DELETE FROM schedule_grants WHERE id=$1',[grant]).catch(()=>{});
    if(!['waiting','completed','skipped'].includes(String(result.state))||result.state==='waiting'&&(!Number.isSafeInteger(result.next_attempt)||Number(result.next_attempt)<0))
      throw new HttpError(503,'invalid_schedule_observation');
    return observation(result.state as 'waiting'|'completed'|'skipped','schedule',0,result.state==='waiting'?Number(result.next_attempt):Date.now(),result.state==='waiting'?'prerequisite':null);
  }
}
