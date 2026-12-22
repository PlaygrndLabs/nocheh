import {blockingPublications} from './publications.js';
import {followUpTurn,ownerAutonomyGrant} from './owner-autonomy.js';
import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {activeAgent} from '../agent/agents.js';
import {canonical,digest} from '../archive.js';
import {HttpError,object,string} from '../http.js';
import {assertActingReader,chatAppOf,conversationScope,groupAccount,isOwnerInChat,ownerChat,readOnlyReader,type AssistantPolicy} from '../assistant-policy.js';
import {chats,isChatApp,type ChatApp,type ChatDirectory} from '../chats.js';
import {chatAddress,chatTarget,doorUnavailable,type ChatTarget} from '../frontdoor/doors.js';
import {freshMembers,members} from '../members.js';
import {telegramDestination} from '../chats-telegram.js';
import {fillLine,labelName,placeLabel,quotedName} from '../chat-labels.js';
import {allowedIn,servedDestination} from '../destinations.js';
import {memberAssistant} from '../spaces.js';
import {approvalLines,fillTemplate,ownerPrompts,scheduleNoticeLines,type ApprovalText} from '../prompts.js';
import {cardName} from '../action-text.js';
import {telegramTarget} from '../frontdoor/telegram.js';
import type {RuntimeCall} from '../runtime.js';
import {evaluate,recordEffect} from '../security/store.js';
import type {Effect} from '../security/contract.js';
import {enterFamily,leaveFamily,releaseOperation,requestWorkflow,type ExecutionAuthority} from '../workflows/store.js';
import {observation,type Observation} from '../workflows/pipeline.js';
import type {StorePools} from './connections.js';
import type {SourceReference} from './archive.js';
import {OperationRepository,type OperationReference} from './operations.js';
import {RuntimeProfileRepository} from './runtime-profiles.js';
import type {SourceAccessRepository} from './access.js';
import {emptied,type DerivedRepository,type DerivativeReference} from './derived.js';
import {carriesForward,type GuardRepository,type GuardBinding} from './guards.js';
import type {PreparedContextRepository} from './prepared-context.js';
import {closedAs,ownerResolutions} from './controlled-action-schema.js';
import type {RuntimeTurnRepository} from './turns.js';
import {chatLabel,currentChats} from './chats.js';
import type {SendClass} from '../send-classes.js';

const protocol='telegram-action-v2';
// Owner-approved memory wording uses the memory input bound; native Telegram
// splitting preserves one action identity and rechecks authority for each chunk.
const trustedTextLimit=12000;
/** A notice as the bot takes it: at most 4000 UTF-16 units, never ending in half a character, with any lone surrogate
 * written as U+FFFD, so a cut name never makes Telegram refuse it. */
const noticeText=(text:string)=>text.slice(0,/[\uD800-\uDBFF]/.test(text.charAt(3999))?3999:4000)
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,'\uFFFD');
/** The chat a chat or topic belongs to. */
const chatOf=(space:string)=>chats().parentOf(space)??space;
/** Whether `destination` is a group, or a topic of one, other than the group `scope` (where it was asked) is or belongs
 * to: a member's post there needs their permission to post to their other groups (step 3). */
const otherGroup=(scope:string,destination:string,directory:ChatDirectory=chats())=>{
  const group=directory.groupOf(destination);return group!==null&&group!==directory.groupOf(scope);
};
/** The classes an action's send may carry (ADR-0256); the schema's CHECK holds the same list. */
/** A scheduled run's answer that says there is nothing to send: Hermes's [SILENT] marker, or Nocheh's [NO_REPLY]. */
export const silentResult=(text:string)=>/^\s*\[(SILENT|NO_REPLY)\]\s*$/i.test(text);
export type ActionSendClass=Extract<SendClass,'approved_post'|'job_report'|'scheduled_run'|'notice'>;
/**
 * Whether Nocheh sends a request's message to its chat (ADR-0254, ADR-0311): a chat it serves, or a member's own private
 * chat for a scheduled result of that same chat while it is still theirs with Personal assistant on, also before Telegram
 * has seen them in a served group. Every other send to such a chat still needs a served group.
 */
export function sendsTo(policy:Pick<AssistantPolicy,'owner_id'>,request:{destination:string;scope:string|null;send_class:string|null},directory:ChatDirectory):boolean {
  return servedDestination(policy,request.destination,directory)!==null||
    request.send_class==='scheduled_run'&&request.destination===request.scope&&memberAssistant(request.destination,directory);
}
type PreparedSystemAction={id:string;source:SourceReference;proposal:DerivativeReference;binding:GuardBinding;
  scope:string|null;space:string;profile:string;destination:string;fingerprint:string;text_hash:string;guard_revision:number|null;send_class:ActionSendClass};
/** A trusted send's identity: its workflow key, source, authorization, destination and exact text. */
const systemActionId=(source:SourceReference,binding:GuardBinding,destination:string,text:string,key:string)=>
  digest(canonical(['nocheh-trusted-telegram-v1',key,source,binding,destination,text]));
export class TelegramActionRepository {
  constructor(readonly stores:StorePools,readonly access:SourceAccessRepository,readonly derived:DerivedRepository,
    readonly guards:GuardRepository,readonly prepared:PreparedContextRepository,readonly turns:RuntimeTurnRepository,
    readonly call:RuntimeCall,readonly detect:(text:string)=>Promise<unknown>){}
  private async row(id:string) {
    if(!/^[a-f0-9]{64}$/.test(id))throw new HttpError(400,'invalid_action');
    const row=(await this.stores.control.query('SELECT * FROM telegram_action_requests WHERE id=$1',[id])).rows[0];
    if(!row)throw new HttpError(404,'action_not_found');return row;
  }
  private effect(row:any):Effect {return {id:row.id,kind:'telegram.send',scope:row.scope,profile:row.profile,fingerprint:row.fingerprint};}
  private async memoryAuthority(row:any,workflow:unknown,live:GuardBinding=row.binding) {
    if(typeof workflow!=='string'||!workflow.startsWith('memory-access-followup:'))return;
    const id=workflow.slice('memory-access-followup:'.length);
    const grant=(await this.stores.control.query(`SELECT g.* FROM memory_fact_grants g JOIN memory_access_requests r ON r.id=g.request_id
      WHERE g.id=$1 AND g.delivery_action_id=$2 AND r.followup_action_id=$2 AND r.grant_id=g.id
      AND g.state='active' AND r.state='approved' AND (g.expires_at IS NULL OR g.expires_at>now())
      AND g.destination=$3 AND r.destination=$3 AND g.binding=$4 AND r.binding=$4
      AND g.text_hash=$5 AND r.source_reference=$6 AND g.fact_id=r.fact_id AND g.fact_revision=r.fact_revision`,
      [id,row.id,row.destination,row.binding,row.text_hash,row.source_reference])).rows[0];
    if(!grant)throw new HttpError(403,'action_delivery_denied');
    let current=false;
    try {
      const guarded=await this.guards.read('derived_artifacts:'+grant.representation_reference.id,live),raw=String((guarded.value as any).text??'');
      const fact=(await this.stores.derived.query(`SELECT e.active_revision,v.retired,v.evidence FROM entity_claims e
        JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision WHERE e.id=$1`,[grant.fact_id])).rows[0];
      current=!!fact&&!fact.retired&&fact.active_revision===grant.fact_revision&&guarded.revision===grant.guard_revision&&
        (digest(raw)===grant.text_hash||digest(raw.trim())===grant.text_hash);
      // A follow-up staged before private sources were left out never posts a fact that rests on one (ADR-0242).
      if(current&&await this.access.privateEvidence(fact.evidence))current=false;
    } catch(error) {if(!(error instanceof HttpError))throw error;}
    if(!current) {
      await this.stores.control.query(`UPDATE memory_fact_grants SET state='suspended',suspended_reason='followup_authority_changed',
        revision=revision+1,updated_at=now() WHERE id=$1 AND state='active' AND revision=$2`,[id,grant.revision]);
      throw new HttpError(403,'action_delivery_denied');
    }
    // A read or guard check can yield while the grant is consumed or expires.
    if(!(await this.stores.control.query(`SELECT 1 FROM memory_fact_grants WHERE id=$1 AND state='active' AND revision=$2
      AND (expires_at IS NULL OR expires_at>now())`,[id,grant.revision])).rowCount)throw new HttpError(403,'action_delivery_denied');
  }
  /** The approved text, checked against its proposal. While `current`, the send's binding must still carry to the current one:
   *  later epochs that are only reactions or automatic learning do not stop it, as they do not stop a tool action (ADR-0200,
   *  ADR-0320); any other change does. Nothing is rebound: the request keeps its binding, fingerprint and guarded revision. */
  private async text(row:any,current=true):Promise<string> {
    const live=current?await this.guards.assertCarried(row.binding):null;
    const source=(await this.stores.derived.query('SELECT content_hash,provenance FROM derived_artifacts WHERE id=$1',[row.proposal_reference.id])).rows[0];
    if(source?.content_hash!==row.proposal_reference.input_hash)throw new HttpError(409,'action_proposal_changed');
    let value:any;
    if(row.guard_revision===null) {
      value=JSON.parse((await this.stores.derived.query('SELECT input FROM guard_sources WHERE id=$1',['derived_artifacts:'+row.proposal_reference.id])).rows[0]?.input.toString()||'null');
    } else {
      const guarded=(await this.stores.derived.query('SELECT content FROM guard_revisions WHERE source_id=$1 AND revision=$2',
        ['derived_artifacts:'+row.proposal_reference.id,row.guard_revision])).rows[0];value=guarded?.content.length?JSON.parse(guarded.content.toString()):null;
    }
    if(typeof value?.text!=='string'||digest(value.text)!==row.text_hash||digest(canonical({destination:row.destination,text:value.text}))!==row.fingerprint)
      throw new HttpError(409,'action_proposal_changed');
    if(live) {
      const active=await this.guards.read('derived_artifacts:'+row.proposal_reference.id,live);
      if(active.revision!==row.guard_revision||digest(String((active.value as any).text))!==row.text_hash)throw new HttpError(409,'action_proposal_changed');
      await this.memoryAuthority(row,source.provenance?.trusted_workflow,live);
      await this.guards.assertCarried(row.binding);
    }
    return value.text;
  }
  private async fence(db:pg.PoolClient,binding:GuardBinding) {
    const state=(await db.query('SELECT i.generation,g.epoch,g.mode FROM installation i CROSS JOIN guard_state g WHERE i.singleton AND g.singleton FOR SHARE OF i,g')).rows[0];
    // A send stays bound to its own epoch; only later quiet epochs carry it (ADR-0200, ADR-0320).
    if(!state||!await carriesForward(db,binding,{generation:state.generation,epoch:Number(state.epoch),mode:state.mode}))throw new HttpError(409,'action_context_changed');
    if((await db.query(`SELECT 1 FROM guard_publications WHERE ${blockingPublications} LIMIT 1`)).rowCount)throw new HttpError(409,'guard_transition_pending');
  }
  async request(principal:Reader,value:unknown) {
    if(principal.admin||principal.purpose&&principal.purpose!=='assistant')throw new HttpError(403,'external_effect_scope_denied');
    // A private answer, a member in their own private chat and the owner's ask about a member only read and talk; their
    // private chat is not a group they may post in (ADR-0249, step 4).
    assertActingReader(principal);
    const turn=await this.turns.binding(principal),binding=await this.guards.state(),source=await this.prepared.root(principal,binding),input=object(value);
    if(Object.keys(input).some(key=>!['destination','text','ask_first'].includes(key))||input.ask_first!==undefined&&typeof input.ask_first!=='boolean')throw new HttpError(400,'invalid_action');
    let channel:string|undefined,requester:string|null=null;
    if(source.store==='archive') {
      const original=await this.access.archive.verify(source),intake=(await this.stores.control.query('SELECT transport,state FROM source_intakes WHERE event_id=$1',[source.id])).rows[0];
      if(original.origin!=='live'||intake?.transport==='import'||intake?.state==='pending')throw new HttpError(403,'external_effect_requires_live_turn');
      channel=original.channel;
      // Only the owner or a member who talks to Nocheh in a group may post there without the owner.
      if(isChatApp(channel))requester=await this.requester(source.id,original.scope,channel);
    }
    return this.propose(principal,turn,binding,source,input,'approved_post',channel,requester);
  }
  /** Only a trusted completion path can stage delivery from a closed scheduled
   * run. This creates an exact proposal; it never reopens the runtime capability. */
  async requestScheduled(principal:Reader,id:string){
    admin(principal);if(!/^[a-f0-9]{64}$/.test(id))throw new HttpError(400,'invalid_run_identity');
    const row=(await this.stores.control.query("SELECT * FROM managed_runs WHERE event_id=$1 AND channel='scheduler'",[id])).rows[0];
    if(!row||row.state!=='done'||row.cancel_requested||!row.result_reference)return {state:'withheld',reason:'run_not_complete'};
    const version=(await this.stores.control.query(`SELECT v.*,a.execution_version AS active_execution,a.configuration AS active_configuration
      FROM schedule_versions v JOIN workflow_schedules s ON s.id=v.schedule_id JOIN schedule_versions a ON a.id=s.version_id WHERE v.id=$1`,[row.schedule_version])).rows[0];
    // A result held back for its chat is told to the owner once per run (ADR-0254); one kept in Nocheh was never to be sent.
    const telegram=version?.configuration?.deliver==='telegram';
    const untold=(reason:ApprovalText)=>telegram?this.ownerNotice(digest(canonical(['schedule-result-not-sent-v1',id])),'schedule_not_sent',{chat:row.scope,reason}):undefined;
    // Checked before the guard and the profile, which would refuse first and silently: a chat Nocheh no longer serves.
    if(telegram&&!sendsTo(this.access.policy(),{destination:row.scope,scope:row.scope,send_class:'scheduled_run'},await currentChats())){await untold('reason_not_served');return {state:'withheld',reason:'destination_not_served'};}
    try{await this.guards.assertCurrent(row.binding);}catch(error){if(!(error instanceof HttpError)||error.status>=500)throw error;
      await untold('reason_settings_changed');return {state:'withheld',reason:'guard_context_changed'};}
    if(!version||version.execution_version!==version.active_execution||version.active_configuration.removed)return {state:'withheld',reason:'schedule_definition_changed'};
    const selected=await new RuntimeProfileRepository(this.access).resolve(principal,{profile:row.logical_profile});
    if(selected.logical_profile!==row.logical_profile||selected.scope!==row.scope||row.space_id!==row.scope)throw new HttpError(403,'profile_scope_denied');
    await new OperationRepository(this.stores.control).verify(row.source_reference);
    const result=await this.derived.checkpoint('scheduler-result:'+id);
    if(!result||result.id!==row.result_reference.id||result.content_hash!==row.result_reference.input_hash||result.kind!=='scheduled_result'||
      result.producer!=='hermes'||result.producer_version!=='managed-scheduler-v2'||canonical(result.operation_reference)!==canonical(row.source_reference))
      throw new HttpError(409,'run_result_conflict');
    const output=JSON.parse(result.content.toString());if(output.state!=='done')return {state:'withheld',reason:'run_not_complete'};
    const said=string(output.text,1000000),owner=row.scope===ownerChat(this.access.policy());
    // A member's own chat with Personal assistant on: their own schedules, which they approved once by setting them there.
    const member=!owner&&memberAssistant(row.scope);
    // A run with nothing new to say answers only [SILENT] (Hermes's marker) and sends nothing (ADR-0266), except a run
    // started with Run now in the owner's or the member's private chat: they are waiting for it, so it says in one fixed
    // line that there was nothing new.
    const quiet=!said.trim()||silentResult(said),told=quiet&&(owner||member)&&row.fire_reason==='manual';
    if(version.configuration.deliver!=='telegram'||quiet&&!told)return {state:'local'};
    const text=told?await this.quietLine(version.definition_reference):said;
    if(text.length>3500)return {state:'withheld',reason:'result_exceeds_telegram_limit'};
    const audience:Reader={admin:false,scope:owner?null:row.scope,space:row.space_id,
      turnEvent:row.event_id,logical_profile:row.logical_profile,generation:row.binding.generation,guard_epoch:row.binding.epoch,revision:row.binding.epoch};
    // The owner approved their private chat's schedules once (ADR-0266), and a member with Personal assistant on their own
    // chat's: each result goes there with no card. A group's result still waits for the owner's card.
    return this.propose(audience,{scope:row.scope,logical_profile:row.logical_profile},row.binding,row.source_reference,{destination:row.scope,text},'scheduled_run',
      undefined,null,owner?'owner_scheduled_chat':member?'member_scheduled_chat':undefined);
  }
  /** What Run now sends when it found nothing new, naming its schedule as the owner sees it on the Schedules page. */
  private async quietLine(definition:{id?:string}|null):Promise<string> {
    const lines=scheduleNoticeLines((await ownerPrompts(this.stores.control))['schedules.notice_texts']);
    return fillTemplate(lines.quiet,{name:await this.scheduleName(definition)??lines.unnamed});
  }
  /** A schedule's name as the Schedules page shows it, or null. */
  private async scheduleName(definition:{id?:string}|null):Promise<string|null> {
    const row=definition?.id?(await this.stores.derived.query('SELECT content FROM derived_artifacts WHERE id=$1',[definition.id])).rows[0]:null;
    try{return row?cardName(JSON.parse(row.content.toString()).name,80):null;}catch{return null;}
  }
  /** Tells the owner once that a scheduled run stopped before it finished (interrupted or failed), so it sent nothing.
   *  A run that was cancelled or skipped says nothing here. Once the bot took the notice, it also covers the schedule's
   *  earlier failed runs nobody was told about. Never stops its caller (ADR-0266). */
  async scheduleFailed(id:string):Promise<void> {
    try {
      const row=(await this.stores.control.query(`SELECT r.scope,r.job_id,r.state,r.failure_told_at,v.definition_reference FROM managed_runs r
        LEFT JOIN schedule_versions v ON v.id=r.schedule_version WHERE r.event_id=$1 AND r.channel='scheduler'`,[id])).rows[0];
      if(!row||!['interrupted','failed'].includes(row.state)||row.failure_told_at)return;
      const name=await this.scheduleName(row.definition_reference)??scheduleNoticeLines((await ownerPrompts(this.stores.control))['schedules.notice_texts']).unnamed;
      if(!await this.ownerNotice(digest(canonical(['schedule-run-failed-v1',id])),'schedule_failed',{chat:row.scope,title:name}))return;
      await this.stores.control.query(`UPDATE managed_runs SET failure_told_at=now() WHERE channel='scheduler' AND scope=$1 AND job_id=$2
        AND state IN ('interrupted','failed') AND failure_told_at IS NULL AND updated_at<=(SELECT updated_at FROM managed_runs WHERE event_id=$3)`,[row.scope,row.job_id,id]);
    }catch{/* As ownerNotice: shown in System › Health; the run's own end goes on. */}
  }
  /** A failed run's notice that could not go (the bot or the internet was down) goes once they are back: the newest of
   *  each schedule's untold failures from the last day, one notice per schedule. */
  async retryScheduleFailures():Promise<void> {
    const rows=(await this.stores.control.query(`SELECT DISTINCT ON (scope,job_id) event_id FROM managed_runs WHERE channel='scheduler'
      AND state IN ('interrupted','failed') AND failure_told_at IS NULL AND updated_at>now()-interval '1 day'
      ORDER BY scope,job_id,updated_at DESC,event_id DESC LIMIT 20`)).rows;
    for(const row of rows)await this.scheduleFailed(row.event_id);
  }
  /** The person who wrote a live group turn (a raw account id in the app the group lives in), when they may talk to
   *  Nocheh there (the owner or a member who talks there); null for the owner's private chat. */
  private async requester(event:string,scope:string,app:ChatApp):Promise<string|null> {
    const row=(await this.stores.archive.query('SELECT payload FROM events WHERE id=$1',[event])).rows[0];
    const sender=row?conversationScope(this.access.policy(),JSON.parse(row.payload.toString()),scope,app):null;
    return sender&&!sender.owner&&sender.member===undefined?sender.user_id:null;
  }
  /** Groups this person may post to through Nocheh, by their chat ids: the owner every served group, first; a member the
   * group they asked in (`asked`, a group or topic) while they talk there, and, while they may post from there, every other
   * served group they reach with that permission: Telegram's newest row says they are in it (step 3), so a group they
   * were never seen in goes to the owner's card. */
  private allowedGroups(user:string,asked:string|null):string[] {
    const policy=this.access.policy(),directory=chats(),account=groupAccount(asked,user,directory),from=directory.groupOf(asked);
    const posts=from!==null&&members().may(account,from,'post',directory),owner=isOwnerInChat(policy,asked,user,directory);
    return directory.all().filter(chat=>chat.kind==='group'&&directory.served(chat.id)&&(owner||
      (chat.id===from?members().talks(account,chat.id,directory):posts&&allowedIn(chat.id,user,'post',directory)))).map(chat=>chat.id);
  }
  /** Whether the member whose live turn asked for a send (asker_account) may still have it go out (step 3): they still
   *  talk in the group they asked in and, for a post into another group, may still post from there and, when the card
   *  was their own (card_space outside the owner's chat), still reach that group with that permission, as their card
   *  needed. A post to another group the owner's card decides keeps the owner's word. Read fresh, as the last word
   *  before a send. A send the owner asked for, or that no member's turn asked for, has no asker. */
  private async askerCurrent(row:any,directory:ChatDirectory):Promise<boolean> {
    // A send asked through another agent than the one plugged in now never goes out (ADR-0305).
    if(row.agent&&row.agent!==activeAgent)return false;
    if(!row.asker_account)return true;
    const current=await freshMembers();
    if(!current.talks(row.asker_account,row.scope,directory))return false;
    if(!otherGroup(row.scope,row.destination,directory))return true;
    const ownCard=!!row.card_space&&(directory.parentOf(row.card_space)??row.card_space)!==ownerChat(this.access.policy());
    return current.may(row.asker_account,row.scope,'post',directory)&&(!ownCard||current.reaches(row.asker_account,row.destination,'post',directory));
  }
  /** Why a live group request needs no approval, or null: a post in the same
   * group, or the owner's own request for their private chat, which already
   * sees everything. */
  private groupRequest(principal:Reader,turn:{owner?:boolean;job?:string|null},destination:string,requester:string|null) {
    if(!requester||turn.owner||turn.job||!principal.scope||!principal.space||principal.purpose&&principal.purpose!=='assistant')return null;
    const policy=this.access.policy();
    if(isOwnerInChat(policy,principal.scope,requester)&&destination===ownerChat(policy))return 'owner_private_request';
    // With separate topic memory a topic is its own audience; otherwise the whole group is.
    return (policy.topic_memory==='topic'?destination===principal.space:chatOf(destination)===principal.scope)?'same_group_request':null;
  }
  /** A message from one group to another, or from one topic to another when
   * topics keep separate memory, is reviewed by the member who asked when they
   * may post to it (allowedGroups): the approval only lets them see what will be
   * sent. So is their post to the same chat they asked to see first (ADR-0340).
   * The owner reviews everything else, including their own requests. */
  async reviewer(id:string):Promise<{user:string;space:string}|null> {
    const row=(await this.stores.control.query('SELECT source_reference,scope,space_id,destination FROM telegram_action_requests WHERE id=$1',[id])).rows[0];
    const source=row?.source_reference;if(source?.store!=='archive'||!row.space_id)return null;
    // A member reviews their own card in Telegram; elsewhere (until cards come to other apps) the owner reviews it.
    const original=await this.access.archive.verify(source);if(original.origin!=='live'||original.channel!=='telegram')return null;
    const user=await this.requester(source.id,original.scope,'telegram'),target=chatOf(String(row.destination));
    // A pending one crosses groups or separate topics, or the member asked to see it first (ask_first): a post to the same
    // chat is then theirs to confirm here too, as it would go out without a card otherwise (ADR-0340).
    if(!user||isOwnerInChat(this.access.policy(),row.scope,user)||!this.allowedGroups(user,row.scope).includes(target))return null;
    return {user,space:row.space_id};
  }
  /** The groups a live group turn's writer may post to (allowedGroups), with their names, for exact destinations. A group
   *  is named as the owner's directory and its card name it (chatLabel): its title from captured messages, else the owner's
   *  last refresh, else its public @name. For the owner each group also carries its project's name, which tells apart groups
   *  named alike as their cards do; a member never sees project names (ADR-0316). */
  async destinations(principal:Reader) {
    if(principal.admin||!principal.scope||readOnlyReader(principal)!==null||principal.purpose&&principal.purpose!=='assistant')throw new HttpError(403,'group_turn_required');
    const turn=await this.turns.binding(principal);if(turn.owner||turn.job)throw new HttpError(403,'group_turn_required');
    const source=await this.prepared.root(principal,await this.guards.state());
    if(source.store!=='archive')throw new HttpError(403,'external_effect_requires_live_turn');
    const original=await this.access.archive.verify(source);
    const app=original.channel;
    if(original.origin!=='live'||!isChatApp(app))throw new HttpError(403,'external_effect_requires_live_turn');
    const requester=await this.requester(source.id,original.scope,app),groups=requester?this.allowedGroups(requester,principal.scope):[];
    const owner=isOwnerInChat(this.access.policy(),principal.scope,requester);
    const rows=new Map((await this.stores.control.query(`SELECT c.id,c.kind,c.app_type,
        coalesce(c.title,CASE WHEN d.refreshed_state='available' THEN d.refreshed_title END) AS title,
        coalesce(d.username,CASE WHEN d.refreshed_state='available' THEN d.refreshed_username END) AS username,p.name AS project
      FROM chats c LEFT JOIN chat_details d ON d.chat_id=c.id
      LEFT JOIN project_assignments a ON a.space_id=c.id AND a.mode='assigned'
      LEFT JOIN projects p ON p.id=a.project_id AND p.state='active'
      WHERE c.id=ANY($1::text[])`,[groups])).rows.map(row=>[row.id as string,row]));
    const named=(group:string)=>{const row=rows.get(group);return row?chatLabel(row,row.username,null):null;};
    return {groups:groups.map(group=>({destination:group,name:named(group),...owner?{project:rows.get(group)?.project??null}:{},current:group===principal.scope})),
      note:'Use \'current\', or a chat id from this list or from owner_read; a topic has its own chat id. Nocheh posts only in the owner\'s private chat and its topics, the owner\'s selected groups and their topics, and the private chats of the owner\'s members in those groups. A message to this same group is posted without approval; a member confirms their own message to another group from this list on a card, and a message to any other chat is shown to the owner to approve first.'};
  }
  private async propose(principal:Reader,turn:{scope:string;logical_profile:string;owner?:boolean;job?:string|null},binding:GuardBinding,
    source:SourceReference|OperationReference,input:Record<string,unknown>,sendClass:ActionSendClass,channel?:string,requester:string|null=null,
    standing?:'owner_scheduled_chat'|'member_scheduled_chat'){
    // 'current' is the chat or topic of the live turn; anything else must name a chat the directory knows (ADR-0252), and
    // either must be a chat Nocheh serves (ADR-0254). An unknown chat and one not served answer alike, so nothing is learned
    // by asking. A turn with no live Telegram message (a job, a schedule, the web chat) has no 'current': a bad request as
    // before, never a claim that its chat is not served.
    const requested=string(input.destination,200),text=string(input.text,3500),directory=await currentChats();
    if(!text.trim()||requested==='current'&&!isChatApp(channel))throw new HttpError(400,'invalid_action');
    const destination=requested==='current'?principal.space??turn.scope:telegramDestination(requested,directory);
    if(!destination||!sendsTo(this.access.policy(),{destination,scope:principal.scope,send_class:sendClass},directory))throw new HttpError(403,'destination_not_served');
    // The member whose live group turn asked, kept on the request and checked again before it is sent (step 3); never the
    // owner, who is asked about first. Their post into another group needs their permission to post there, refused here
    // before anything is recorded; a post in the same group is part of talking.
    const asker=requester&&principal.scope&&!isOwnerInChat(this.access.policy(),principal.scope,requester)?groupAccount(principal.scope,requester):null;
    if(asker&&otherGroup(principal.scope!,destination,directory)&&!members().may(asker,principal.scope,'post',directory))throw new HttpError(403,'member_post_not_allowed');
    const id=digest(canonical([protocol,source,binding,destination,text]));
    const proposal=await this.derived.record({operation_id:'telegram-proposal:'+id,source,kind:'action_request',content:Buffer.from(text),
      producer:'nocheh',producer_version:protocol,configuration:{destination,binding},provenance:{purpose:'exact_owner_approval'}});
    await this.guards.prepareContext(proposal,protocol,principal,this.prepared,this.detect);
    const representation=await this.guards.read('derived_artifacts:'+proposal.id,binding),preparedText=string((representation.value as any).text,3500);
    if(!preparedText.trim())throw new HttpError(400,'invalid_action');
    // The request names its chat by its Nocheh id, as its space and destination do (ADR-0252): a group first seen after
    // step 2b, or upgraded since, has no archive scope that is its id.
    const chat=principal.scope??chatOf(principal.space??turn.scope);
    const fingerprint=digest(canonical({destination,text:preparedText})),db=await this.stores.control.connect();
    try {
      await db.query('BEGIN');await this.fence(db,binding);
      // The asking key's person and agent are kept (ADR-0305); a send made for another agent never goes out.
      await db.query(`INSERT INTO telegram_action_requests(id,source_reference,proposal_reference,binding,scope,space_id,profile,destination,fingerprint,text_hash,guard_revision,asker_account,send_class,person,agent)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT DO NOTHING`,
        [id,source,proposal,binding,chat,principal.space,turn.logical_profile,destination,fingerprint,digest(preparedText),representation.revision,asker,sendClass,
          principal.person??null,principal.agent??null]);
      const row=(await db.query('SELECT * FROM telegram_action_requests WHERE id=$1',[id])).rows[0];
      if(row.fingerprint!==fingerprint||canonical(row.proposal_reference)!==canonical(proposal))throw new HttpError(409,'action_proposal_changed');
      // The same request asked again once decided, such as a scheduled run's result delivered again, keeps its one decision:
      // judged again it would be logged as waiting for approval although it was already approved or sent.
      if(row.state!=='proposed'){await db.query('COMMIT');return {id,state:row.state,fingerprint,message:'This exact message was already decided; its state is '+row.state+'.'};}
      const effect=this.effect(row);let decision=await evaluate(db,effect);
      // The owner freedom setting lets the owner's own live private request
      // approve itself. Deny rules are evaluated first and still block it.
      // The owner or a member who talks to Nocheh in a group can have it post in that
      // same group: the group's memory is all such a turn can read, so the post
      // reveals nothing a reply there could not. A message built from one
      // group's memory for another group waits for the owner. Deny rules still
      // apply first. The owner's own request from a group for their private
      // chat needs no approval either.
      // A follow-up was not asked by the owner: its private chat gets nothing from it without a card (ADR-0212).
      // The freedom setting covers only what stays on the owner's private side: a message for any group or topic
      // always waits for its card in the private chat, which names that chat and shows the exact text (ADR-0244).
      const owner=ownerChat(this.access.policy()),toOwner=!!owner&&chatOf(destination)===owner;
      const group=source.store==='archive'&&row.state==='proposed'&&decision.outcome==='ask'?this.groupRequest(principal,turn,destination,requester):null;
      // A scheduled result for the owner's own private chat: the owner approved that chat's schedules once (ADR-0266).
      // A member's scheduled result goes only to that same chat of theirs, while it is still theirs with Personal assistant on.
      const toMember=standing==='member_scheduled_chat'&&destination===turn.scope&&memberAssistant(destination);
      // A message the person asked to see first (ask_first) waits for its card whatever would send it now: the freedom
      // setting, the owner's request for their private chat or a post in the same group (ADR-0340).
      const autonomy=input.ask_first===true?null:standing==='owner_scheduled_chat'?(toOwner&&row.state==='proposed'&&decision.outcome==='ask'?standing:null):
        standing==='member_scheduled_chat'?(toMember&&row.state==='proposed'&&decision.outcome==='ask'?standing:null):
        source.store==='archive'&&row.state==='proposed'&&decision.outcome==='ask'?
        (group==='owner_private_request'&&await followUpTurn(db,principal)?null:group)??(toOwner?await ownerAutonomyGrant(db,principal,turn):null):null;
      if(autonomy)decision=await evaluate(db,effect,autonomy);
      await recordEffect(db,effect,'proposed',decision,source);
      if(autonomy&&decision.outcome==='allow') {
        const revision=row.revision+1,hash=digest(canonical({id,fingerprint:row.fingerprint,decision:'approve',source,authority:autonomy}));
        await db.query("UPDATE telegram_action_requests SET state='approved',revision=$2,decision_reference=$3,updated_at=now() WHERE id=$1 AND state='proposed'",[id,revision,source]);
        await db.query(`INSERT INTO telegram_action_decisions(operation_id,request_hash,action_id,decision,revision,source_reference)
          VALUES($1,$2,$3,'approve',$4,$5) ON CONFLICT DO NOTHING`,['owner-autonomy:'+id,hash,id,revision,source]);
        await recordEffect(db,effect,'allowed',decision,source);await requestWorkflow(db,'actions',id);
        await db.query('COMMIT');return {id,state:'approved',fingerprint,message:autonomy==='owner_private_request'?'Approved: this goes to the owner\'s own private chat, so it is being sent there now. Confirm in one short sentence without repeating the message.':
          autonomy==='owner_scheduled_chat'?'Approved: a scheduled result for the owner\'s private chat; sending now.':
          autonomy==='member_scheduled_chat'?'Approved: a member\'s scheduled result for their own private chat; sending now.':
          autonomy!=='same_group_request'?'Approved by your own request under the owner freedom setting; sending now.':
          destination===principal.space?'Approved: you were asked here for a message to this same chat, so it is being posted now. Do not repeat or announce it; return [NO_REPLY] unless something else needs an answer.':
          'Approved: this is for the same group, so it is being posted there now. Confirm in one short sentence without repeating the message.'};
      }
      await recordEffect(db,effect,decision.outcome==='deny'?'blocked':'awaiting_approval',decision,source);
      await db.query('COMMIT');return {id,state:row.state,fingerprint,message:'Owner approval is required for this exact message and destination.'};
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  /** Stage an exact message from a trusted owner-policy workflow. The caller
   * supplies the durable source and audience; the normal guard, security,
   * delivery authorization, workflow, and receipt path still applies. */
  async approvedSystem(principal:Reader,source:SourceReference,binding:GuardBinding,destination:string,text:string,key:string,sendClass:ActionSendClass) {
    const prepared=await this.prepareSystem(principal,source,binding,destination,text,key,sendClass),db=await this.stores.control.connect();
    try {await db.query('BEGIN');const action=await this.stageSystem(db,prepared);await db.query('COMMIT');return action;}
    catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  /** Whether this exact trusted send was ever prepared: the proposal `prepareSystem` records first, before any commit. */
  async systemPrepared(source:SourceReference,binding:GuardBinding,destination:string,text:string,key:string):Promise<boolean> {
    return !!(await this.stores.derived.query('SELECT 1 FROM derived_artifacts WHERE operation_id=$1',['telegram-system-proposal:'+systemActionId(source,binding,destination,text,key)])).rowCount;
  }
  /** Prepare derived bytes before acquiring control locks; preparation can itself publish guard records. Every caller says
   * what kind of message it sends; the class is not part of the action's identity. */
  async prepareSystem(principal:Reader,source:SourceReference,binding:GuardBinding,destination:string,text:string,key:string,sendClass:ActionSendClass):Promise<PreparedSystemAction> {
    if(principal.admin||!principal.space||!principal.logical_profile)throw new HttpError(403,'bound_guard_context_required');
    if(!text.trim()||text.length>trustedTextLimit)throw new HttpError(400,'invalid_action');
    if(!servedDestination(this.access.policy(),destination,await currentChats()))throw new HttpError(403,'destination_not_served');
    await this.guards.assertCurrent(binding);await this.access.archive.verify(source);
    const id=systemActionId(source,binding,destination,text,key);
    const proposal=await this.derived.record({operation_id:'telegram-system-proposal:'+id,source,kind:'action_request',content:Buffer.from(text),
      producer:'nocheh',producer_version:protocol,configuration:{destination,binding,key},provenance:{purpose:'exact_owner_approval',trusted_workflow:key}});
    await this.guards.prepareContext(proposal,protocol,principal,this.prepared,this.detect);
    const representation=await this.guards.read('derived_artifacts:'+proposal.id,binding),preparedText=string((representation.value as any).text,trustedTextLimit);
    if(!preparedText.trim())throw new HttpError(400,'invalid_action');
    // The owner's own audience is stored by the owner's chat, as their requests are.
    return {id,source,proposal,binding,scope:principal.scope??ownerChat(this.access.policy()),space:principal.space,profile:principal.logical_profile,destination,
      fingerprint:digest(canonical({destination,text:preparedText})),text_hash:digest(preparedText),guard_revision:representation.revision,send_class:sendClass};
  }
  /** Trusted callers commit this action and its workflow request with their own control decision. */
  async stageSystem(db:pg.PoolClient,prepared:PreparedSystemAction,options:{resumeUnstarted?:boolean}={}) {
    const {id,source,proposal,binding,scope,space,profile,destination,fingerprint,text_hash,guard_revision,send_class}=prepared;
    await this.fence(db,binding);
    await db.query(`INSERT INTO telegram_action_requests(id,source_reference,proposal_reference,binding,scope,space_id,profile,destination,fingerprint,text_hash,guard_revision,state,authority,send_class)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'approved','exact_owner_approval',$12) ON CONFLICT DO NOTHING`,
        [id,source,proposal,binding,scope,space,profile,destination,fingerprint,text_hash,guard_revision,send_class]);
    let row=(await db.query('SELECT * FROM telegram_action_requests WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(row.fingerprint!==fingerprint||canonical(row.proposal_reference)!==canonical(proposal))throw new HttpError(409,'action_proposal_changed');
    // Exact owner-command recovery may finish an older interrupted handoff.
    // A native attempt or result permanently excludes this resumption path.
    if(options.resumeUnstarted&&row.state==='cancelled'&&row.error_code==='action_delivery_denied'&&
      row.security_decision===null&&row.result_reference===null)row=(await db.query(`UPDATE telegram_action_requests
        SET state='approved',error_code=NULL,next_attempt=now(),revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *`,[id])).rows[0];
    const effect=this.effect(row),decision=await evaluate(db,effect,row.authority,true);
    if(decision.outcome!=='allow')throw new HttpError(403,'action_delivery_denied');
    await recordEffect(db,effect,'allowed',decision,source);await requestWorkflow(db,'actions',id);
    return {id,state:row.state,fingerprint};
  }
  async inspect(principal:Reader,id:string) {
    const row=await this.row(id);
    if(!principal.admin) {
      // Any later turn of the same chat and profile can follow its own requests, as with controlled actions.
      const turn=await this.turns.binding(principal);
      if(principal.space!==row.space_id||turn.logical_profile!==row.profile)throw new HttpError(404,'action_not_found');
    }
    const text=await this.text(row,!principal.admin),result=row.result_reference?(await this.stores.derived.query('SELECT content FROM derived_artifacts WHERE id=$1',[row.result_reference.id])).rows[0]:null;
    if(!principal.admin){await this.prepared.allow(principal,{text});await this.turns.assertAudience(principal);}
    return {id:row.id,event_id:row.source_reference.id,scope:row.scope,profile:row.profile,kind:'telegram_message',arguments:{destination:row.destination,text},
      fingerprint:row.fingerprint,state:row.state,revision:row.revision,error_code:row.error_code,...closedAs(row),created_at:row.created_at,result:result?.content.length?JSON.parse(result.content.toString()):null};
  }
  /** This chat's most recent message requests and their states, for a later turn that no longer holds their IDs. */
  async recent(principal:Reader) {
    const turn=await this.turns.binding(principal);
    // States and destinations only, so a quick look needs no content check; a request's text is read by its ID.
    const rows=(await this.stores.control.query(`SELECT id,destination,state,error_code,resolution,created_at FROM telegram_action_requests
      WHERE space_id=$1 AND profile=$2 ORDER BY created_at DESC,id DESC LIMIT 10`,[principal.space,turn.logical_profile])).rows;
    return rows.map(row=>({id:row.id,destination:row.destination,state:row.state,error_code:row.error_code,resolution:closedAs(row).resolution,created_at:row.created_at.toISOString()}));
  }
  async list(principal:Reader) {
    admin(principal);const rows=(await this.stores.control.query("SELECT id,proposal_reference->>'id' AS record FROM telegram_action_requests ORDER BY created_at DESC,id DESC LIMIT 100")).rows;
    // One whose text went with a message removed for good is not listed (ADR-0456).
    const gone=await emptied(this.stores.derived,rows.map(row=>row.record));
    return Promise.all(rows.filter(row=>!gone.has(row.record)).map(row=>this.inspect(principal,row.id)));
  }
  /** Tells the owner, in their private chat, that a scheduled task's result, a schedule's run or a job's report did not
   * reach its chat, and why, in the owner's editable words (ADR-0254). The id makes the bot send it once. A notice that
   * fails shows in System › Health and never causes another (SPECS.md); the caller goes on either way. */
  async ownerNotice(id:string,key:'schedule_not_sent'|'schedule_not_run'|'schedule_failed'|'job_report_not_sent',values:{chat:string;reason?:ApprovalText;title?:string}):Promise<boolean> {
    try {
      const owner=ownerChat(this.access.policy());if(!owner)return false;
      const line=approvalLines((await ownerPrompts(this.stores.control))['telegram.approval_texts']),directory=await currentChats();
      // One pass: a name that holds {chat} or {reason} stays as written, and the line is never dropped.
      const text=noticeText(fillLine(line[key],{chat:placeLabel(values.chat,line,directory),...(values.reason===undefined?{}:{reason:line[values.reason]}),
        ...(values.title===undefined?{}:{title:quotedName(labelName(values.title)??'')})}));
      const answer=await this.call('telegram.notice',{id,...telegramTarget(owner,directory),text},30000) as {state?:unknown}|undefined;
      // True once the bot took it: sent, or tried and unclear, which is never sent again. False when it could not try.
      return typeof answer?.state==='string'&&answer.state!=='not_started';
    }catch{/* Shown in System › Health by the bot; nothing here waits for it. */return false;}
  }
  /** Trusted native sender rechecks the exact approved payload immediately before sending. */
  async authorizeDelivery(value:unknown) {
    const body=object(value),row=await this.row(string(body.id,64));
    // The door sends to the chat and topic the destination has in its app now, which storage gave it (ADR-0252). A door
    // names its app (Telegram's, written before other apps, does not); only the app run() sent the send to, the
    // destination's home app, may deliver it, so a send authorized for one door is never delivered through another.
    const app=body.app===undefined?'telegram':body.app,directory=await currentChats();
    const target=isChatApp(app)&&chatAddress(row.destination,undefined,directory)?.app===app?chatAddress(row.destination,app,directory):null;
    if(row.state!=='running'||body.destination!==row.destination||typeof body.text!=='string'||
      digest(canonical({destination:body.destination,text:body.text}))!==row.fingerprint||!target||
      String(body.chat_id)!==target.chat_id||(body.topic==null?undefined:String(body.topic))!==(target.topic===undefined?undefined:String(target.topic))||
      // The last word, asked by the bot before each message it sends: a chat Nocheh no longer serves gets nothing, and
      // neither does a send whose member was paused, removed or switched off since they asked (step 3).
      !sendsTo(this.access.policy(),row,directory)||!await this.askerCurrent(row,directory))
      throw new HttpError(403,'action_delivery_denied');
    await this.text(row);
    if((await evaluate(this.stores.control,this.effect(row),row.authority??'exact_owner_approval')).outcome!=='allow')
      throw new HttpError(403,'action_delivery_denied');
    await this.guards.assertCarried(row.binding);return {valid:true};
  }
  async decide(principal:Reader,value:unknown,source?:SourceReference) {
    admin(principal);const body=object(value);
    if(Object.keys(body).some(key=>!['id','fingerprint','decision','operation_id','expected_revision'].includes(key))||
      !['approve','deny'].includes(String(body.decision)))throw new HttpError(400,'invalid_decision');
    const id=string(body.id,64),row=await this.row(id);
    if(body.fingerprint!==row.fingerprint)throw new HttpError(409,'action_changed');
    if(source)await this.access.archive.verify(source);
    const request={id,fingerprint:row.fingerprint,decision:body.decision,source:source??null},hash=digest(canonical(request));
    const operation=body.operation_id===undefined?'telegram-decision:'+hash:string(body.operation_id,200),db=await this.stores.control.connect();
    try {
      await db.query('BEGIN');
      const current=(await db.query('SELECT * FROM telegram_action_requests WHERE id=$1 FOR UPDATE',[id])).rows[0];
      const prior=(await db.query('SELECT * FROM telegram_action_decisions WHERE operation_id=$1',[operation])).rows[0];
      if(prior) {
        if(prior.request_hash!==hash)throw new HttpError(409,'action_decision_conflict');
        await db.query('COMMIT');return {id,state:current.state,revision:current.revision,...(current.state==='cancelled'?{error_code:current.error_code as string|null}:{})};
      }
      if(body.expected_revision!==undefined&&body.expected_revision!==current.revision)throw new HttpError(409,'action_revision_changed');
      if(current.state!=='proposed')throw new HttpError(409,'action_already_started_or_closed');
      if(body.decision==='approve') {
        // A send that can never go out now is closed, its approval kept, so the press, /approve and the card say why instead of
        // buttons that fail on every press (ADR-0254). An unserved chat is asked first: the settings change that deselects a
        // group also moves the epoch. A pending publication passes, so it stays an error.
        const directory=await currentChats();
        let closed:string|null=!sendsTo(this.access.policy(),current,directory)?'destination_not_served':
          // A send a member asked for, approved after they were paused, removed or switched off, is closed the same way (step 3).
          !await this.askerCurrent(current,directory)?'member_changed':null;
        if(!closed)try{await this.fence(db,current.binding);await this.text(current);}catch(error){
          if(!(error instanceof HttpError)||!['action_context_changed','guard_context_changed','action_proposal_changed','action_delivery_denied'].includes(error.code))throw error;
          closed=error.code==='guard_context_changed'?'action_context_changed':error.code;
        }
        if(closed) {
          const revision=current.revision+1;
          await db.query("UPDATE telegram_action_requests SET state='cancelled',error_code=$4,revision=$2,decision_reference=$3,updated_at=now() WHERE id=$1",[id,revision,source??null,closed]);
          await db.query("INSERT INTO telegram_action_decisions(operation_id,request_hash,action_id,decision,revision,source_reference) VALUES($1,$2,$3,'approve',$4,$5)",[operation,hash,id,revision,source??null]);
          // The reason rides along for the dashboard; the press and /approve read it from the row.
          await db.query('COMMIT');return {id,state:'cancelled',revision,error_code:closed};
        }
      }
      const state=body.decision==='approve'?'approved':'rejected',revision=current.revision+1;
      await db.query('UPDATE telegram_action_requests SET state=$2,revision=$3,decision_reference=$4,updated_at=now() WHERE id=$1',[id,state,revision,source??null]);
      await db.query('INSERT INTO telegram_action_decisions(operation_id,request_hash,action_id,decision,revision,source_reference) VALUES($1,$2,$3,$4,$5,$6)',[operation,hash,id,body.decision,revision,source??null]);
      if(state==='approved')await requestWorkflow(db,'actions',id);
      await db.query('COMMIT');return {id,state,revision};
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  /** The owner's word on an unclear send, after looking in the chat: it arrived, it did not, or dismiss it. The state
   *  stays as observed, its checks stop, and it is never sent again (ADR-0218). */
  async resolve(principal:Reader,value:unknown) {
    admin(principal);const body=object(value);
    if(Object.keys(body).some(key=>!['id','fingerprint','outcome','operation_id','expected_revision'].includes(key))||
      !ownerResolutions.includes(body.outcome as any))throw new HttpError(400,'invalid_decision');
    const id=string(body.id,64),row=await this.row(id);
    if(body.fingerprint!==row.fingerprint)throw new HttpError(409,'action_changed');
    const request={id,fingerprint:row.fingerprint,decision:body.outcome},hash=digest(canonical(request));
    const operation=body.operation_id===undefined?'telegram-resolution:'+hash:string(body.operation_id,200),db=await this.stores.control.connect();
    try {
      await db.query('BEGIN');
      // The lock a check of this send holds, so a check in flight finishes before the owner's word is saved.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,803363))',[id]);
      const current=(await db.query('SELECT * FROM telegram_action_requests WHERE id=$1 FOR UPDATE',[id])).rows[0];
      const prior=(await db.query('SELECT * FROM telegram_action_decisions WHERE operation_id=$1',[operation])).rows[0];
      if(prior) {
        if(prior.request_hash!==hash)throw new HttpError(409,'action_decision_conflict');
        await db.query('COMMIT');return {id,state:current.state,resolution:current.resolution,revision:current.revision};
      }
      if(body.expected_revision!==undefined&&body.expected_revision!==current.revision)throw new HttpError(409,'action_changed');
      if(current.state!=='ambiguous'||current.resolution)throw new HttpError(409,'action_already_started_or_closed');
      const revision=current.revision+1;
      await db.query('UPDATE telegram_action_requests SET resolution=$2,resolved_at=now(),revision=$3,updated_at=now() WHERE id=$1',[id,body.outcome,revision]);
      await db.query('INSERT INTO telegram_action_decisions(operation_id,request_hash,action_id,decision,revision) VALUES($1,$2,$3,$4,$5)',[operation,hash,id,body.outcome,revision]);
      await db.query('COMMIT');return {id,state:current.state,resolution:body.outcome,revision};
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  async run(id:string,authority:ExecutionAuthority):Promise<Observation> {
    const db=await this.stores.control.connect();let held=false,locked=false;
    try {
      held=await enterFamily(db,'actions',authority.owner,authority.epoch);if(!held)return observation('waiting','admission',0,Date.now()+30000,'owner_paused');
      locked=(await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,803363)) AS held',[id])).rows[0].held;
      if(!locked)return observation('waiting','action',0,Date.now()+2000,'receipt_pending');
      let row=await this.row(id);
      if(['done','rejected','cancelled'].includes(row.state))return observation(row.state==='done'?'completed':row.state==='rejected'?'denied':'cancelled','action');
      // The owner closed an unclear send: nothing is checked or sent any more (ADR-0218).
      const closed=row.state==='ambiguous'&&!!row.resolution;
      if(row.state==='proposed')return observation('waiting','action',0,Date.now()+30000,'approval_required');
      if(!closed&&row.next_attempt>new Date())return observation('waiting','action',0,row.next_attempt.getTime(),'receipt_pending');
      const observe=['running','ambiguous'].includes(row.state),effect=this.effect(row);
      let decision=row.security_decision,text:string|undefined;
      const finish=async(state:'done'|'denied'|'ambiguous',result:unknown,code?:string)=>{
        await db.query('BEGIN');
        try {
          // A check that finds the same unclear outcome changes nothing, so its revision stays and an open review stays usable.
          await db.query(`UPDATE telegram_action_requests SET state=$2,result_reference=$3,error_code=$4,next_attempt=now()+interval '60 seconds',
            revision=revision+CASE WHEN state IS DISTINCT FROM $2 OR result_reference IS DISTINCT FROM $3::jsonb OR error_code IS DISTINCT FROM $4 THEN 1 ELSE 0 END,updated_at=now() WHERE id=$1`,
            [id,state==='denied'?'rejected':state,result,state==='done'?null:code??(state==='denied'?'action_delivery_denied':'delivery_unconfirmed')]);
          if(decision)await recordEffect(db,effect,state==='done'?'completed':state==='denied'?'blocked':'ambiguous',decision,row.source_reference);
          await db.query('COMMIT');
        }catch(error){await db.query('ROLLBACK');throw error;}
        return observation(state==='done'?'completed':state==='denied'?'denied':'waiting',state==='ambiguous'?'reconcile':'action',1,Date.now()+60000,state==='ambiguous'?'receipt_pending':null);
      };
      // A send the bot refused because Nocheh no longer serves its chat, or its member may no longer have it sent, keeps that
      // reason, so its card says so.
      const refused=async(state:string)=>{
        if(state!=='denied')return undefined;
        const directory=await currentChats();
        return !sendsTo(this.access.policy(),row,directory)?'destination_not_served':!await this.askerCurrent(row,directory)?'member_changed':undefined;
      };
      const durable=await this.derived.checkpoint('telegram-action-result:'+id+':done')??await this.derived.checkpoint('telegram-action-result:'+id+':denied');
      if(durable) {
        const state=JSON.parse(durable.content.toString()).state;
        if(digest(durable.content)!==durable.content_hash||!['done','denied'].includes(state)||durable.content.toString()!==canonical({state}))throw new HttpError(409,'action_result_conflict');
        return await finish(state,{store:'derived',kind:'artifact',id:durable.id,input_hash:durable.content_hash},await refused(state));
      }
      // A receipt saved before the owner's word still settles it, above; otherwise the word stands.
      if(closed)return observation(row.resolution==='ran'?'completed':'skipped','action');
      if(!observe) {
        try{text=await this.text(row);}catch(error){
          if(error instanceof HttpError&&error.code==='action_delivery_denied') {
            await db.query("UPDATE telegram_action_requests SET state='cancelled',error_code='action_delivery_denied',revision=revision+1,updated_at=now() WHERE id=$1 AND state='approved'",[id]);
            // The request keeps its own reason; the workflow observation uses a reason the boundary allows.
            return observation('cancelled','action',0,Date.now(),'superseded');
          }
          if(error instanceof HttpError&&error.code==='guard_context_changed') {
            await db.query("UPDATE telegram_action_requests SET state='cancelled',error_code='action_context_changed',revision=revision+1,updated_at=now() WHERE id=$1 AND state='approved'",[id]);
            return observation('cancelled','action',0,Date.now(),'superseded');
          }throw error;
        }
        // A chat Nocheh stopped serving after the approval, or one the directory no longer knows, gets nothing: the send is
        // closed with its reason instead of waiting for a chat that never comes back (ADR-0254).
        const directory=await currentChats();
        if(!sendsTo(this.access.policy(),row,directory)) {
          await db.query("UPDATE telegram_action_requests SET state='cancelled',error_code='destination_not_served',revision=revision+1,updated_at=now() WHERE id=$1 AND state='approved'",[id]);
          return observation('cancelled','action',0,Date.now(),'superseded');
        }
        // A send a member asked for, whom the owner paused, removed or switched off since, even one they approved
        // themselves or the owner approved before that, is closed with its reason (step 3).
        if(!await this.askerCurrent(row,directory)) {
          await db.query("UPDATE telegram_action_requests SET state='cancelled',error_code='member_changed',revision=revision+1,updated_at=now() WHERE id=$1 AND state='approved'",[id]);
          return observation('cancelled','action',0,Date.now(),'superseded');
        }
        await db.query('BEGIN');
        try {
          await this.fence(db,row.binding);decision=await evaluate(db,effect,row.authority??'exact_owner_approval',true);
          if(decision.outcome!=='allow') {
            // A rule refused it at the start: its own reason, so the approved card does not read like the owner's Reject.
            await recordEffect(db,effect,'blocked',decision,row.source_reference);await db.query("UPDATE telegram_action_requests SET state='rejected',error_code='security_start_denied',security_decision=$2,revision=revision+1,updated_at=now() WHERE id=$1",[id,decision]);
            await db.query('COMMIT');return observation('denied','action');
          }
          const claimed=await db.query("UPDATE telegram_action_requests SET state='running',security_decision=$2,revision=revision+1,updated_at=now() WHERE id=$1 AND state='approved' AND revision=$3 RETURNING id",[id,decision,row.revision]);
          if(!claimed.rowCount)throw new HttpError(409,'action_changed');
          await recordEffect(db,effect,'allowed',decision,row.source_reference);await recordEffect(db,effect,'started',decision,row.source_reference);await db.query('COMMIT');
        }catch(error){await db.query('ROLLBACK');throw error;}
      }
      let response:Record<string,unknown>;
      // The door of the destination's home app is given its chat and topic there now, so a send follows a group Telegram
      // upgraded, and a member's chat that lives in WhatsApp is sent to there (ADR-0331 point 4). A destination the
      // directory no longer knows is refused before anything is sent. A check of a running send asks the door it went to.
      let target:ChatTarget|null=null;
      if(!observe)try{target=chatTarget(row.destination);}catch(error){if(!(error instanceof HttpError))throw error;}
      const home=chatAppOf(row.destination)??'telegram';
      try {response=observe?await this.call('action.execute',{app:home,id,observe_only:true},10000):
        target?await this.call('action.execute',{...target,id,destination:row.destination,text:text!,send_class:row.send_class??'approved_post'},60000):{state:'not_started'};}
      catch(error) {
        // No door for the destination's app, or one that cannot send there: nothing was sent, and trying again changes
        // nothing until the doors do. The send closes with its reason and the owner is told, instead of waiting forever.
        if(!observe&&doorUnavailable(error)) {
          await db.query(`UPDATE telegram_action_requests SET state='cancelled',error_code='destination_app_unavailable',revision=revision+1,updated_at=now()
            WHERE id=$1 AND state='running'`,[id]);
          if(decision)await recordEffect(db,effect,'failed',decision,row.source_reference);
          if(row.send_class==='scheduled_run')await this.ownerNotice(digest(canonical(['schedule-result-app-unavailable-v1',id])),'schedule_not_sent',
            {chat:row.destination,reason:'reason_app_unavailable'});
          return observation('cancelled','action',0,Date.now(),'superseded');
        }
        response={state:'ambiguous'};
      }
      if(!observe&&response.state==='not_started') {
        // The runtime refused before recording any send intent: nothing was
        // attempted. Return to the approved queue; authority is rechecked.
        await db.query(`UPDATE telegram_action_requests SET state='approved',error_code='telegram_unavailable',next_attempt=now()+interval '30 seconds',
          revision=revision+1,updated_at=now() WHERE id=$1 AND state='running'`,[id]);
        if(decision)await recordEffect(db,effect,'failed',decision,row.source_reference);
        return observation('waiting','action',1,Date.now()+30000,'runtime_unavailable');
      }
      const state=response.state==='done'?'done':response.state==='denied'?'denied':'ambiguous',result=await this.derived.record({operation_id:'telegram-action-result:'+id+':'+(state==='ambiguous'?'uncertain':state),
        source:row.source_reference,parents:[row.proposal_reference],kind:'action_result',content:Buffer.from(canonical({state})),
        producer:'hermes',producer_version:protocol,configuration:{id},provenance:{binding:row.binding,native_receipt:id}});
      return await finish(state,result,await refused(state));
    }finally{await releaseOperation(db,async()=>{if(locked)await db.query('SELECT pg_advisory_unlock(hashtextextended($1,803363))',[id]);if(held)await leaveFamily(db,'actions');});}
  }
}
