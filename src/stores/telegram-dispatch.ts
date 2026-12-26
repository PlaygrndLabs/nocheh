import {albumMembers,albumSettleMs} from './albums.js';
import {boundReader,type Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {appAccount,appChat,conversationScope,isOwnerIn,ownerChat,ownerIn,settleChat} from '../assistant-policy.js';
import {chats,chatUpdateSql,isChatApp,isChatMessage,type ChatApp} from '../chats.js';
import {freshMembers,members,type Member} from '../members.js';
import {appBindingOf,chatScopes,telegramTarget} from '../frontdoor/telegram.js';
import {isProxyAccount} from '../chats-telegram-updates.js';
import {HttpError} from '../http.js';
import {NO_CREDIT} from '../security/out-of-credit.js';
import type {RuntimeCall} from '../runtime.js';
import type {Agent,TurnReceipt} from '../agent/agent.js';
import {groupReplies as replySettings,groupTurn,identityCache,type GroupReplies} from '../telegram-addressing.js';
import {taskCommand,type TaskCommands} from './task-commands.js';
import {observation,type Observation} from '../workflows/pipeline.js';
import {chatFamily,enterFamily,leaveFamily,releaseOperation,type ExecutionAuthority} from '../workflows/store.js';
import type {ArchiveRepository,SourceReference} from './archive.js';
import type {SourceRepository} from './retrieval.js';
import type {SourceAccessRepository} from './access.js';
import type {DerivedRepository,DerivativeReference} from './derived.js';
import type {GuardBinding,GuardRepository} from './guards.js';
import type {PreparationRepository} from './preparation.js';
import type {PreparedContextRepository} from './prepared-context.js';
import type {RuntimeTurnRepository} from './turns.js';
import type {ActionCommandRepository} from './action-commands.js';
import type {MemoryAccessRepository} from './memory-access.js';
import {hermesTimings,recordHermesAttempt} from './stage-timings.js';
import {identityPeopleNames,ownerPeopleNames,ownerPublicName,telegramActor} from './entities.js';
import {fillTemplate,memberDailyLimitReply,memberPrivateDailyLimitReply,notAllowedPrivateReply,notAllowedReply,ownerPrompts,privateAnswerFrame,privateAnswerLines,withOwnerName} from '../prompts.js';
import {otherPrivate,readSet,readSetGroups} from '../spaces.js';
import {memberChatClosed,memberReads,recheckMemberGroups} from './member-reads.js';
import {reloadMembers} from './members.js';
import {privateAnswerId,type PrivateAnswer,type PrivateAnswerOutcome,type PrivateAnswerRepository} from './private-answers.js';
import {closedTurnStates as closed,currentTurn,dispatchPayload,terminalTurnStates as terminal,turnFence,turnResultCodes as codes,type TurnInput as Input} from './telegram-turn.js';
import {forwardLine,forwardOrigin,forwardedAccount,peopleForward} from '../forwarded.js';
import {ownerTimeZone} from './task-settings.js';
import type {Tag,TagBy} from '../source-tags.js';
import {closeSubject} from './one-time-keys.js';
import {botState,cancelReply,turnApp,deliveredReceipt,finishPresence,replyOutcome,replyTarget,sendReply,showPresence,stepStatus,unansweredFinish,withdrawReply,type ReplyButton} from './telegram-reply.js';
import {shareFileText} from '../file-text.js';
import {messageWords} from '../rich-message.js';

export const telegramDispatchSchema=`
CREATE TABLE IF NOT EXISTS dispatches (
 event_id text PRIMARY KEY,source_reference jsonb NOT NULL,input_reference jsonb,result_reference jsonb,binding jsonb,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','done','failed','ambiguous','suppressed','cancelled')),
 attempts integer NOT NULL DEFAULT 0,revision integer NOT NULL DEFAULT 1,
 runtime_stage text NOT NULL DEFAULT 'admission',error_code text,next_attempt timestamptz NOT NULL DEFAULT now(),
 reconciliation_checked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS reconciliation_checked_at timestamptz;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS launched_attempt integer;
`;
const protocol='telegram-dispatch-v2';
const conversationOrderWaitMs=120000;
/** Checks during a turn renew its presence; between them it lapses after 30 seconds. A done reply is sent this soon. */
const observeMs=1000;
/** Context changes after which a finished turn's reply is not sent: the binding or audience moved on, so it runs again. */
const renewedCodes=['guard_context_changed','audience_context_changed','guard_transition_pending'];
/** A private answer whose record closed (expired, refused or its groups changed) is withdrawn like a retired source (ADR-0249);
 * so is a member's private turn whose chat closed or that may no longer read a group it was given (step 4). */
const withdrawnCodes=[...renewedCodes,'conversation_not_selected','source_retired','private_answer_closed',memberChatClosed,
  // A sender nobody can name now (they stopped being a member since the turn was built) gets no key: withdrawn (ADR-0305).
  'one_time_key_person_required',
  // Its key was closed (a member paused or removed, or "Stop everything now"): it is not sent and not run again (ADR-0307).
  'one_time_key_closed'];
/**
 * Who sent a group message and when, as one line for the model. Names come
 * from the guarded representation, the time from the captured original, and
 * no numeric Telegram ID is ever included. The owner's own message ends with
 * a separate `[the owner]` tag, from the captured sender ID; the sender of the
 * message a group turn answers, when a member, ends with `[a member]` instead, so
 * the model never doubts someone Nocheh admitted (an earlier fixed "not allowed"
 * reply came before they were added). A name loses its brackets, and the runtime
 * shows a look-alike line in message text as text, so no one else can write it
 * (ADR-0222). `people`, the sender's People name, takes the place of the name
 * the chat app shows (ADR-0341).
 */
export function speakerLine(original:any,representation:any,owner?:string|null,member=false,people?:string|null):string|null {
  const sender=representation?.message?.from??{},date=original?.message?.date,from=original?.message?.from?.id;
  const part=(value:unknown)=>typeof value==='string'?value.replace(/[\[\]\p{Cc}]+/gu,' ').trim():'';
  const name=(part(people)||[part(sender.first_name),part(sender.last_name)].filter(Boolean).join(' ')).slice(0,64).trim()||'Participant';
  const username=typeof sender.username==='string'&&/^[A-Za-z0-9_]{1,32}$/.test(sender.username)?' (@'+sender.username+')':'';
  const sent=Number.isSafeInteger(date)&&date>0?', sent '+new Date(date*1000).toISOString().slice(0,16).replace('T',' ')+' UTC':'';
  const own=!!owner&&from!==undefined&&from!==null&&String(from)===owner?' [the owner]':member?' [a member]':'';
  return '[Group message from '+name+username+sent+']'+own;
}

/** The source tag's limit in a reply line (TAG_LIMIT), the replied-to text the reply block keeps, and a reply line's
 *  limit, which turn_process.py checks again: the tag plus the fixed words and the source id. */
const REPLY_TAG=160,REPLY_TEXT=200,REPLY_LINE=300;
/** One line of a reply's source: its fixed words, by= (whose words they are, as the tag's own by) and the tag, then its
 *  source. No newline, so nothing in a tag can end the line. */
function replyLine(words:string,target:Pick<Tag,'source'|'tag'|'by'>):string|null {
  const tag=Array.from(target.tag.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu,' ').trim()).slice(0,REPLY_TAG).join('').trim();
  const line=`[${words}, by=${target.by}: ${tag}] (source ${target.source})`;
  return /^nocheh:event:[a-f0-9]{64}$/.test(target.source)&&line.length<=REPLY_LINE?line:null;
}
/**
 * The block naming the message a turn's own message replies to (ADR-0261), for turn_process.py to put after the speaker
 * line, or first in the owner's chat: who · where · when with by=, at most REPLY_TEXT characters of the text as this
 * reader's own copy holds it on one line, and its id, which retiring that message withholds from stored history with the
 * turn's tool work (retired_history.py). Null when there is nothing to show.
 */
export function replyBlock(target:(Pick<Tag,'source'|'tag'|'by'>&{text?:string})|undefined):{line:string;text:string;by:TagBy;id:string}|null {
  if(!target||typeof target.text!=='string')return null;
  const line=replyLine('Replying to',target);if(!line)return null;
  const text=Array.from(target.text.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu,' ').trim()).slice(0,REPLY_TEXT).join('').trim()||'[A message without text]';
  return {line,text,by:target.by,id:target.source.slice('nocheh:event:'.length)};
}
/** A recent group message's reply part (ADR-0261): who · where · when of the message it replies to, without its text. */
export const replyPart=(target:Pick<Tag,'source'|'tag'|'by'>|undefined):string|null=>target?replyLine('In reply to',target):null;

/** A @username in plain words, alone or behind a command, where Telegram would mark one: not in an address of any kind. */
const NAMED=/(?:(?<![\w@/.-])|(?<!\S)\/\w{1,64})@(\w{4,32})(?!\w)/g;
/**
 * What in a captured group message can address the bot: a reply to one of its
 * messages or a tap on its name, and the @usernames the message names. The
 * routed message keeps neither, so the runtime receives these facts and
 * compares them, and the message's opening name, with the bot's own identity.
 */
export function groupAddressing(original:any,botId:string):{direct:boolean;handles:string[]}|null {
  const message=original?.message;
  if(!message||!['group','supergroup'].includes(message.chat?.type))return null;
  const reply=message.reply_to_message;
  // Every forum-topic message replies to the topic's opening service message.
  let direct=!!reply&&!reply.forum_topic_created&&String(reply.from?.id)===botId;
  const handles=new Set<string>();
  for(const [text,entities] of [[message.text,message.entities],[message.caption,message.caption_entities]]) {
    if(typeof text!=='string'||!Array.isArray(entities))continue;
    for(const entity of entities) {
      if(entity?.type==='text_mention'&&String(entity.user?.id)===botId)direct=true;
      if(!['mention','bot_command'].includes(entity?.type)||!Number.isSafeInteger(entity.offset)||!Number.isSafeInteger(entity.length))continue;
      // Entity offsets count UTF-16 units, as JavaScript strings do. `/start@name` addresses `name`.
      const span=text.slice(entity.offset,entity.offset+entity.length),at=span.indexOf('@');
      if(at>=0&&at<span.length-1)handles.add(span.slice(at+1).toLowerCase());
    }
  }
  // A rich message brings no entities, so the @usernames are read from its words (ADR-0515).
  if(message.rich_message)for(const [,name] of (messageWords(message)??'').matchAll(NAMED))handles.add(name!.toLowerCase());
  return {direct,handles:[...handles].sort().slice(0,20)};
}

/** The record a `/start <id>` in the owner's private chat opens, from the captured original text, or null (ADR-0249).
 * Only that exact form opens one; a plain /start, or one with anything else, is an ordinary message. */
export function privateStart(original:any):string|null {
  const text=original?.message?.text;
  return typeof text==='string'?/^\/start ([a-f0-9]{32})$/.exec(text)?.[1]??null:null;
}

/** A group's or topic's name for a private answer's first line: no brackets or control characters, so it cannot end
 * that line or start another that looks like Nocheh's own, and never a numeric Telegram ID. */
const placeName=(value:unknown)=>typeof value==='string'?value.replace(/[\[\]\p{Cc}\p{Cf}]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,64).trim():'';

/** A recent group message as a turn's frame shows it (turn_process.recent_group). */
type RecentItem={id:string;speaker:string;text:string;forwarded?:string;reply?:string};

/** The owner's command reply, which Nocheh's bot sends without an agent turn. */
function controlReply(input:Input):TurnReceipt|null {
  const text=input.body.control_reply;
  return typeof text==='string'&&text?{state:'done',reply:{text,session_id:'owner-control'}}:null;
}

export class TelegramDispatchRepository {
  constructor(readonly archive:ArchiveRepository,readonly access:SourceAccessRepository,readonly sources:SourceRepository,
    readonly derived:DerivedRepository,readonly guards:GuardRepository,readonly preparation:PreparationRepository,
    readonly prepared:PreparedContextRepository,readonly turns:RuntimeTurnRepository,readonly actions:ActionCommandRepository,
    readonly memoryAccess:MemoryAccessRepository,readonly call:RuntimeCall,readonly agent:Agent,readonly token:string,readonly detect:(text:string)=>Promise<unknown>,
    readonly groupReplies:GroupReplies=replySettings(process.env),readonly answers?:PrivateAnswerRepository,readonly taskCommands?:TaskCommands){}
  private get control(){return this.access.stores.control;}
  /** The bot's own username and display name in each app, which address it in groups there. */
  private readonly identities=new Map<ChatApp,ReturnType<typeof identityCache>>();
  private identity(app:ChatApp) {
    let cached=this.identities.get(app);
    if(!cached)this.identities.set(app,cached=identityCache(()=>this.call('telegram.identity',{app},5000)));
    return cached();
  }
  /** Native cancellation is best effort; the durable receipt remains authoritative. */
  async cancelRetired(ids:string[]):Promise<void> {
    if(!ids.length)return;
    const rows=(await this.control.query("SELECT event_id,attempts FROM dispatches WHERE event_id=ANY($1::text[]) AND state='running' AND attempts>0",[ids])).rows;
    const apps=new Map((await this.archive.pool.query('SELECT id,channel FROM events WHERE id=ANY($1::text[])',[rows.map(row=>row.event_id)])).rows
      .map(row=>[row.id as string,row.channel as string]));
    for(const row of rows) {
      const app=apps.get(row.event_id);if(!isChatApp(app))continue;
      try{await this.agent.cancelTurn({channel:app,event_id:row.event_id,attempt:row.attempts});}
      catch{/* The running workflow retries observation and cancellation under the revoked guard epoch. */}
      await cancelReply(this.call,app,row.event_id,row.attempts);
    }
  }
  private observation(row:any):Observation {
    const states:Record<string,Observation['state']>={pending:'waiting',running:'running',done:'completed',failed:'retryable_failed',ambiguous:'ambiguous',suppressed:'skipped',cancelled:'cancelled'};
    return observation(states[row.state]!,row.runtime_stage,row.attempts,row.next_attempt.getTime(),row.state==='running'?'receipt_pending':row.state==='failed'?
      // No model provider is chosen yet: the reply waits and retries after Settings › Models is applied.
      (row.error_code==='provider_not_configured'?'provider_not_configured':'runtime_unavailable'):row.state==='pending'?'prerequisite':null);
  }
  private async row(id:string) {return (await this.control.query('SELECT * FROM dispatches WHERE event_id=$1',[id])).rows[0];}
  private async storeResult(row:any,response:Record<string,unknown>) {
    const state=String(response.state);
    if(!closed.has(state))throw new HttpError(409,'invalid_dispatch_receipt');
    const result={state,...(codes.has(String(response.error_code))?{error_code:String(response.error_code)}:{})};
    // Why a reply did not go out, without message content: the code plus bounded Python identifiers.
    if(['failed','ambiguous'].includes(state)) {
      const bounded=(value:unknown)=>typeof value==='string'&&/^[A-Za-z_]{1,64}$/.test(value)?value:undefined;
      console.warn(JSON.stringify({event:'telegram_dispatch_failed',state,attempt:row.attempts,code:result.error_code??(response.error_code===undefined?null:'unknown'),
        type:bounded(response.error_type),stage:bounded(response.error_stage)}));
    }
    const output=await this.derived.record({operation_id:`telegram-dispatch-result:${row.event_id}:${row.attempts}`,
      source:row.source_reference,parents:[row.input_reference],kind:'runtime_result',content:Buffer.from(canonical(result)),
      producer:this.agent.id,producer_version:protocol,configuration:{attempt:row.attempts},provenance:{binding:row.binding}});
    // Timings are diagnostics outside the durable result; a malformed set is dropped whole.
    const timings=hermesTimings(response);if(timings)await recordHermesAttempt(this.control,row.event_id,row.attempts,timings);
    return this.finish(row,result,output);
  }
  private async finish(row:any,result:{state:string;error_code?:string},reference:DerivativeReference) {
    await this.control.query(`UPDATE dispatches SET state=$2,result_reference=$3,error_code=$4,runtime_stage=$5,
      next_attempt=CASE WHEN $2='failed' THEN now()+least(300,5*power(2,least(attempts,6)))*interval '1 second' ELSE next_attempt END,
      revision=revision+1,updated_at=now() WHERE event_id=$1`,[row.event_id,result.state,reference,result.error_code??null,result.state==='done'?'delivery':'assistant']);
    // The reply went out, its delivery check, presence and final reaction done, or the attempt ended without it: its
    // one-time key closes, every copy at once (ADR-0305). A retry gets a key of its own.
    await closeSubject(this.control,'turn',row.event_id,result.state==='done'?'delivered':'not_delivered');
    if(row.input_reference&&['done','cancelled','suppressed'].includes(result.state))try {const input=await this.input(row.input_reference);
      if(result.state!=='done')await this.unanswered(input);
      // A private answer that went out is recorded once, with the send of its /start; nothing else is suggested from it.
      else if(input.principal.answer!==undefined)await this.answers?.answered(input.principal.answer,String(input.body.source_key));
      // Never from a member's private chat or an ask about a member: nothing there is learned or suggested (step 4).
      else if(input.principal.scope!==null&&boundReader(input.principal)===null&&!otherPrivate(input.principal.scope))
        await this.memoryAccess.suggest(input.principal,String(input.body.text??''));
    } catch {/* Suggestions and the answer's record are best effort and never affect the delivered reply; an unrecorded answer expires. */}
    return this.observation(await this.row(row.event_id));
  }
  /**
   * A turn that ended for good without its reply (ADR-0249). A private answer's claimed record closes, so a later tap
   * or /start says why rather than "already answered"; when the record itself closed (its hour passed, or its project or
   * groups changed), the private chat gets that short notice instead of the answer, once. A group reply that never went
   * out takes its untapped button's record with it.
   */
  private async unanswered(input:Input):Promise<void> {
    const principal=input.principal,event=principal.turnEvent,policy=this.access.policy();
    if(!this.answers||!event)return;
    if(principal.answer===undefined){if(principal.scope!==null)await this.answers.unshown(event);return;}
    // Whether the record still lets this answer read what it was given, checked before it is closed below.
    let open:boolean;
    try{const {reads:_given,...bare}=principal;open=canonical((await this.access.bindReads(bare)).reads??null)===canonical(principal.reads??null);}
    catch(error){if(!(error instanceof HttpError)||error.code!=='private_answer_closed')throw error;open=false;}
    const row=await this.answers.undelivered(principal.answer,event,open?'not_delivered':'changed');
    const owner=ownerChat(policy);
    if(open||!row||!(row.state==='expired'||row.state==='refused'&&row.refusal_code==='changed')||!policy.enabled||!owner)return;
    const texts=privateAnswerLines((await ownerPrompts(this.control))['telegram.private_answer_texts']);
    // The notice's id is the record's, so the bot sends it at most once however often this runs.
    await this.call('telegram.notice',{id:digest('private-answer-closed:'+row.id),...telegramTarget(owner),
      text:row.state==='expired'?texts.expired:texts.changed},30000);
  }
  private async receive(row:any,result:Record<string,unknown>,delay=observeMs) {
    if(closed.has(String(result.state)))return this.storeResult(row,result);
    await this.control.query(`UPDATE dispatches SET state='running',runtime_stage=$2,error_code='awaiting_dispatch_receipt',
      next_attempt=now()+$3*interval '1 millisecond',revision=revision+1,updated_at=now() WHERE event_id=$1`,
      [row.event_id,['admission','assistant','delivery'].includes(String(result.stage))?result.stage:row.runtime_stage,delay]);
    return this.observation(await this.row(row.event_id));
  }
  /**
   * Whether the agent holds this attempt, as its receipt says: once it does, a later message in the chat may start
   * (heldByEarlier). An attempt the agent lost, as in a restart, has to start again first.
   */
  private async launched(row:any,receipt:TurnReceipt):Promise<void> {
    const held=!['not_found','queued'].includes(String(receipt.state));
    await this.control.query(`UPDATE dispatches SET launched_attempt=CASE WHEN $3 THEN $2 END WHERE event_id=$1 AND attempts=$2
      AND launched_attempt IS DISTINCT FROM CASE WHEN $3 THEN $2 END`,[row.event_id,row.attempts,held]);
  }
  /** A pass for the turn under the current binding, after the turn's own binding and source are checked: the one-time key
   * of this attempt (ADR-0305), the same at every check of it. */
  private async credential(input:Input,attempt:number):Promise<string> {
    if(this.token.length<24)throw new HttpError(503,'service_credential_required');
    const event=input.principal.turnEvent!;
    const credential=await this.prepared.audience.turn(this.token,input.principal,event,Date.now()+600000,
      {kind:'turn',subject:event,attempt,person:this.person(input)});
    await currentTurn(this,input);
    return credential;
  }
  /**
   * Whose one-time key the turn's pass is (ADR-0305): the member of their own private chat; the owner for the owner's
   * chat, an answer and an ask; in a group, whoever sent the message, the owner or a member while they are one. Null
   * when nobody can be named, which gives no pass.
   */
  private person(input:Input):string|null {
    const principal=input.principal;
    if(principal.member!==undefined)return principal.member;
    if(principal.scope===null||boundReader(principal)!==null)return 'owner';
    const from=(input.body.payload as {message?:{from?:{id?:unknown}}}|undefined)?.message?.from?.id,policy=this.access.policy(),app=turnApp(input);
    if(typeof from!=='number'&&typeof from!=='string')return null;
    if(isOwnerIn(policy,app,String(from)))return 'owner';
    return members().memberOf(appAccount(app,String(from)))?.id??null;
  }
  /**
   * The agent closed the turn. A done turn's reply goes out through Nocheh's bot (ADR-0235), after any earlier reply in
   * the same chat, and only while the turn's context still holds; otherwise the reply is withdrawn or runs again.
   * Every other end clears the working reaction, or marks it 👎 when the turn failed and will be retried.
   */
  private async settle(row:any,input:Input,receipt:TurnReceipt):Promise<Observation> {
    const attempt=row.attempts as number,state=String(receipt.state);
    let credential:string|null=null,withdrawn:string|null=null;
    try{credential=await this.credential(input,attempt);}catch(error){
      if(!(error instanceof HttpError)||!withdrawnCodes.includes(error.code))throw error;
      withdrawn=error.code;
    }
    // A turn whose key was closed ends here, however it ended: it is not sent and not run again under a new key (ADR-0307).
    if(withdrawn==='one_time_key_closed'&&state!=='done')return await this.storeResult(row,{state:'cancelled'});
    if(state!=='done') {
      // Without a current pass the bot cannot be asked; an unrenewed presence lapses on its own.
      if(credential)await finishPresence(this.call,replyTarget(input,attempt,credential),unansweredFinish(state));
      // The agent never sends anything, so a turn it lost to a restart runs again under a new attempt.
      return await this.storeResult(row,state==='ambiguous'?{...receipt,state:'failed',error_code:'assistant_runtime_unavailable'}:receipt);
    }
    // The reply was written for a context that changed: it runs again under the new one, or not at all.
    if(!credential) {
      // An earlier check may have handed the reply to the bot, so the bot's receipt decides: a sent reply is never sent
      // again under a new attempt, nor recorded as withdrawn.
      const sent=await withdrawReply(this.call,turnApp(input),row.event_id,attempt);
      if(!sent||sent.state==='running')return await this.receive(row,{state:'running',stage:'delivery'});
      if(replyOutcome(sent))return await this.storeResult(row,deliveredReceipt(receipt,sent));
      return await this.storeResult(row,renewedCodes.includes(withdrawn!)?{...receipt,state:'failed',error_code:'space_policy_changed'}:{state:'cancelled'});
    }
    const target=replyTarget(input,attempt,credential);
    if(!receipt.reply)throw new HttpError(502,'agent_invalid_response');
    if(await this.earlierReply(row,input,receipt))return await this.receive(row,{state:'running',stage:'delivery'});
    const button=await this.privateButton(input,receipt)??await this.commandButton(input);
    // Worked out here, never kept in the turn's input, so a turn already in flight keeps its input. A fixed reply (a command's
    // answer or the /start refusal) is Nocheh's own card and is not learned.
    const sendClass=input.body.control_reply!=null?'card':input.principal.answer!==undefined?'private_answer':'reply';
    const sent=await sendReply(this.call,target,String(input.body.source_key),receipt.reply,{notify:false,presence:input.body.control_reply==null,sendClass,...(button?{button}:{})});
    if(!sent||!closed.has(String(sent.state)))return await this.receive(row,{state:'running',stage:'delivery'});
    return await this.storeResult(row,deliveredReceipt(receipt,sent));
  }
  /**
   * The Answer privately button under the owner's own answer in a group or topic whose project has another group Nocheh
   * serves (ADR-0249). Never under a fixed reply, an empty reply, a private answer or anyone else's question; a follow-up,
   * a job's report and a scheduled run are not message turns and never get one. Its record is offered once per question,
   * so a retried reply carries the same button; when it cannot be offered, the reply goes without it.
   */
  private async privateButton(input:Input,receipt:TurnReceipt):Promise<ReplyButton|null> {
    const policy=this.access.policy(),space=input.principal.space,event=input.principal.turnEvent;
    const sender=String((input.body.payload as {message?:{from?:{id?:unknown}}})?.message?.from?.id??'');
    // A reply that is only archive citations renders to nothing, and the bot sends no message to carry a button.
    const visible=receipt.reply?.text?.replace(/\s*【nocheh:event:[a-f0-9]{64}】/g,'').trim();
    // Answer privately opens through a Telegram link to the owner's private chat: Telegram groups only for now.
    if(!this.answers||input.body.control_reply!=null||input.principal.scope===null||input.principal.answer!==undefined||!space||!event||
      turnApp(input)!=='telegram'||!policy.owner_id||sender!==policy.owner_id||!visible||this.token.length<24)return null;
    try {
      const place=await this.answers.offerable(space);if(!place)return null;
      const row=await this.answers.offer({id:privateAnswerId(this.token,event),question_event:event,from_chat_id:space,project_id:place.project_id,asker_account_id:sender});
      const label=privateAnswerLines((await ownerPrompts(this.control))['telegram.private_answer_texts']).button;
      return {text:Array.from(label).slice(0,40).join(''),data:'np'+row.id};
    }catch(error){if(error instanceof HttpError)return null;throw error;}
  }
  /** The button under a group's `/list` or `/todo` fixed reply (ADR-0453): only on Telegram, for a live message. */
  private async commandButton(input:Input):Promise<ReplyButton|null> {
    const space=input.principal.space;
    if(!this.taskCommands||input.body.control_reply==null||turnApp(input)!=='telegram'||input.principal.scope===null||!space)return null;
    return this.taskCommands.button({message:(input.body.payload as {message?:unknown})?.message,space,identity:()=>this.identity('telegram')});
  }
  /**
   * The agent runs one chat's turns in order, but each is observed on its own, so a quick turn can finish just after a
   * slow one and be seen first. Its reply waits, at most two minutes after its turn ended, while an earlier turn in the
   * same chat is still running.
   */
  private async earlierReply(row:any,input:Input,receipt:TurnReceipt):Promise<boolean> {
    const ended=Number((receipt.window as {finished?:unknown}|undefined)?.finished);
    if(!Number.isSafeInteger(ended)||Date.now()-ended>conversationOrderWaitMs)return false;
    const running=(await this.control.query(`SELECT event_id FROM dispatches WHERE state='running' AND attempts>0 AND event_id<>$1
      AND updated_at>now()-interval '10 minutes' LIMIT 50`,[row.event_id])).rows.map(other=>other.event_id as string);
    if(!running.length)return false;
    // The app's update order, as turns start in it (heldByEarlier); local capture order can differ. Each app numbers its
    // own updates, so a private chat's doors in other apps are not ordered against this one.
    const own=(await this.archive.pool.query(`SELECT scope,channel,convert_from(payload,'UTF8')::jsonb->>'update_id' AS update_id FROM events WHERE id=$1`,[row.event_id])).rows[0];
    if(!own||!/^\d{1,19}$/.test(String(own.update_id)))return false;
    return (await this.archive.pool.query(`SELECT 1 FROM (SELECT convert_from(payload,'UTF8')::jsonb->>'update_id' AS update_id FROM events
      WHERE id=ANY($1::text[]) AND scope=ANY($2::text[]) AND channel=$4) earlier WHERE update_id ~ '^[0-9]{1,19}$' AND update_id::numeric<$3::numeric LIMIT 1`,
      [running,this.scopes(input.principal.space,own.scope),own.update_id,own.channel])).rowCount!>0;
  }
  private async input(reference:DerivativeReference):Promise<Input> {
    const row=(await this.derived.pool.query('SELECT content,content_hash FROM derived_artifacts WHERE id=$1',[reference.id])).rows[0];
    if(!row||row.content_hash!==reference.input_hash||digest(row.content)!==row.content_hash)throw new HttpError(409,'dispatch_input_conflict');
    return JSON.parse(row.content.toString());
  }
  /**
   * Conversation messages start in Telegram update order. Updates from one
   * poll can be captured in any order, so local capture order is not used.
   * Native execution serializes started turns in each chat; only an earlier update that has
   * not started can reorder replies, for example when its preparation finishes
   * later. Started means the agent took this attempt (launched_attempt): a turn marked
   * running whose start failed, or that the agent lost in a restart, has not started.
   * The bound keeps a slow prerequisite such as transcription from holding later messages.
   */
  private async heldByEarlier(source:SourceReference,space:string):Promise<boolean> {
    const current=(await this.control.query('SELECT created_at FROM dispatches WHERE event_id=$1',[source.id])).rows[0];
    if(!current||Date.now()-current.created_at.getTime()>conversationOrderWaitMs)return false;
    const own=(await this.archive.pool.query(`SELECT scope,channel,convert_from(payload,'UTF8')::jsonb->>'update_id' AS update_id FROM events WHERE id=$1`,[source.id])).rows[0];
    if(!own||!/^\d{1,19}$/.test(String(own.update_id)))return false;
    const earlier=(await this.archive.pool.query(`SELECT id FROM (SELECT id,convert_from(payload,'UTF8')::jsonb->>'update_id' AS update_id FROM events
      WHERE scope=ANY($1::text[]) AND id<>$2 AND ${chatUpdateSql('events')} AND channel=$4 AND origin='live' AND received_at>now()-interval '10 minutes') recent
      WHERE update_id ~ '^[0-9]{1,19}$' AND update_id::numeric<$3::numeric ORDER BY update_id::numeric DESC LIMIT 20`,
      [this.scopes(space,own.scope),source.id,own.update_id,own.channel])).rows.map(row=>row.id as string);
    if(!earlier.length)return false;
    const started=new Set((await this.control.query(`SELECT event_id FROM dispatches WHERE event_id=ANY($1::text[])
      AND (state NOT IN ('pending','failed','running') OR state='running' AND launched_attempt=attempts)`,[earlier])).rows.map(row=>row.event_id as string));
    const live=new Set((await this.control.query(`SELECT event_id FROM source_intakes WHERE event_id=ANY($1::text[])
      AND transport='capture' AND state='ready'`,[earlier])).rows.map(row=>row.event_id as string));
    for(const id of earlier)
      if(live.has(id)&&!started.has(id)&&await this.access.space((await this.archive.captured(id)).reference)===space)return true;
    return false;
  }
  /**
   * Earlier voice notes in this conversation that are archived but still wait
   * for transcription. A later message may start before them (see above), so
   * its turn is told they exist rather than answering as if none arrived.
   */
  private async untranscribedEarlier(source:SourceReference,space:string):Promise<number> {
    const own=(await this.archive.pool.query(`SELECT scope,channel,convert_from(payload,'UTF8')::jsonb->>'update_id' AS update_id FROM events WHERE id=$1`,[source.id])).rows[0];
    if(!own||!/^\d{1,19}$/.test(String(own.update_id)))return 0;
    const earlier=(await this.archive.pool.query(`SELECT id FROM (SELECT e.id,convert_from(e.payload,'UTF8')::jsonb->>'update_id' AS update_id FROM events e
      WHERE e.scope=ANY($1::text[]) AND e.id<>$2 AND ${chatUpdateSql('e')} AND e.channel=$4 AND e.origin='live' AND e.received_at>now()-interval '1 day'
      AND EXISTS(SELECT 1 FROM artifacts a WHERE a.event_id=e.id AND a.kind IN ('voice','audio','video_note'))) recent
      WHERE update_id ~ '^[0-9]{1,19}$' AND update_id::numeric<$3::numeric ORDER BY update_id::numeric DESC LIMIT 20`,
      [this.scopes(space,own.scope),source.id,own.update_id,own.channel])).rows.map(row=>row.id as string);
    if(!earlier.length)return 0;
    const started=new Set((await this.control.query(`SELECT event_id FROM dispatches WHERE event_id=ANY($1::text[])
      AND state NOT IN ('pending','failed')`,[earlier])).rows.map(row=>row.event_id as string));
    const retired=await this.access.retirements?.retiredEvents(earlier);
    let count=0;
    for(const id of earlier) {
      if(started.has(id)||retired?.has(id))continue;
      const status=await this.preparation.status(id);
      if(['attachments','transcription'].includes(status.stage)&&status.state!=='failed'&&await this.access.space((await this.archive.captured(id)).reference)===space)count++;
    }
    return count;
  }
  /**
   * Group messages since this chat's last turn that did not address Nocheh. They
   * never reach Hermes on their own, so a reply would not know what was just said.
   * Each is the guarded copy this conversation may read, labeled with its speaker,
   * and cites its source so retiring it withholds that message's text, and the tool
   * work and notes of the turn that carried it, from Hermes' stored history. One that
   * replies to a message names it in its own `reply` part: who · where · when, never
   * its text, looked up for all of them at once (SourceRepository.repliedTo).
   */
  private async recentGroup(source:SourceReference,space:string,principal:Reader):Promise<RecentItem[]> {
    const own=(await this.archive.pool.query('SELECT scope,received_at,channel FROM events WHERE id=$1',[source.id])).rows[0];
    if(!own)return [];
    // Under every id the chat has had, so a group Telegram upgraded keeps the lines from before (ADR-0252).
    const rows=(await this.archive.pool.query(`SELECT id,payload FROM events WHERE scope=ANY($1::text[]) AND id<>$2 AND ${chatUpdateSql('events')} AND origin='live'
      AND received_at<=$3 AND received_at>$3::timestamptz-interval '24 hours' AND convert_from(payload,'UTF8')::jsonb ? 'message'
      ORDER BY received_at DESC,id DESC LIMIT 100`,[this.scopes(space,own.scope),source.id,own.received_at])).rows;
    if(!rows.length)return [];
    const states=new Map((await this.control.query('SELECT event_id,state,error_code FROM dispatches WHERE event_id=ANY($1::text[])',
      [rows.map(row=>row.id)])).rows.map(row=>[row.event_id as string,row]));
    const read:{id:string;original:any;payload:any;text:string}[]=[];
    for(const row of rows) {
      // Members who may not talk to Nocheh are still part of the conversation. Album parts went with
      // their album's turn; any other outcome is the last turn, already in Hermes' history.
      const state=states.get(row.id);
      if(!state||state.state==='suppressed'&&state.error_code==='album_member')continue;
      if(state.state!=='suppressed'||!['not_addressed','not_allowed','conversation_not_selected','member_daily_limit'].includes(state.error_code))break;
      try {
        if(await this.access.space((await this.archive.captured(row.id)).reference)!==space)continue;
        // A message edited since reads as it is now (ADR-0451).
        const guarded=await this.sources.read(principal,await this.sources.now(principal,row.id)),text=typeof guarded.event.text==='string'&&guarded.event.text?guarded.event.text.slice(0,1000):'[A message without text]';
        read.push({id:row.id,original:JSON.parse(row.payload.toString()),payload:guarded.event.payload,text});
      } catch {continue;}
      if(read.length===20)break;
    }
    // Each speaker and each person a forward came from by their People name (ADR-0341).
    const app=isChatApp(own.channel)?own.channel:'telegram',named=await this.peopleNamed(principal,app,read);
    const recent:RecentItem[]=[],originals=new Map<string,unknown>();
    for(const item of read) {
      const speaker=speakerLine(item.original,item.payload,ownerIn(this.access.policy(),own.channel),false,named.senders.get(item.id));
      // A forward among them says where it came from too, as the message a turn answers does (ADR-0250).
      const forwarded=forwardLine(peopleForward(forwardOrigin(item.original?.message,item.payload?.message),named.forwards.get(item.id)),false);
      if(speaker){recent.push({id:item.id,speaker,text:item.text,...(forwarded?{forwarded}:{})});originals.set(item.id,item.original);}
    }
    const replies=await this.sources.repliedTo(principal,recent.map(item=>({id:item.id,payload:originals.get(item.id)})));
    for(const item of recent){const reply=replyPart(replies.get(item.id));if(reply)item.reply=reply;}
    return recent.reverse();
  }
  /**
   * The People name of each of these messages' senders and of the person each forward came from, as everyone but the
   * owner reads them (ADR-0274, ADR-0328, ADR-0341): the owner's People name for the owner (ownerPublicName), else the
   * name the owner chose (ownerPeopleNames for a sender, identityPeopleNames for a forward's Telegram account). Each name
   * passes the secret check as this reader's text does. Someone with neither keeps the name the chat app shows.
   */
  private async peopleNamed(principal:Reader,app:ChatApp,messages:readonly {id:string;original:any}[]):Promise<{senders:Map<string,string>;forwards:Map<string,string>}> {
    const senders=new Map<string,string>(),forwards=new Map<string,string>();
    if(!messages.length)return {senders,forwards};
    const policy=this.access.policy(),owner=ownerIn(policy,app);
    const own=(account:string|null)=>account!==null&&owner!==null&&account===owner;
    const sender=(message:{original:any})=>{const id=message.original?.message?.from?.id;return typeof id==='number'||typeof id==='string'?String(id):null;};
    // A forward's origin is a Telegram account; another app's message names none.
    const origins=new Map(messages.map(message=>[message.id,app==='telegram'?forwardedAccount(message.original?.message):null]));
    const chosen=await ownerPeopleNames({archive:this.archive.pool,control:this.control},messages.filter(message=>!own(sender(message))).map(message=>message.id));
    const accounts=[...new Set([...origins.values()].filter((id):id is string=>id!==null&&!own(id)))];
    const forwarded=await identityPeopleNames(this.control,accounts.map(telegramActor));
    const ownerName=messages.some(message=>own(sender(message))||own(origins.get(message.id)??null))?await ownerPublicName(this.control,policy.owner_id):null;
    for(const message of messages) {
      const name=own(sender(message))?ownerName:chosen.get(message.id);
      if(name)senders.set(message.id,name);
      const origin=origins.get(message.id)??null,from=origin===null?null:own(origin)?ownerName:forwarded.get(telegramActor(origin).id);
      if(from)forwards.set(message.id,from);
    }
    const names=[...new Set([...senders.values(),...forwards.values()])];
    if(!names.length)return {senders,forwards};
    const checked=await this.prepared.prepare(principal,names,this.detect) as string[];
    const guarded=new Map(names.map((name,index)=>[name,String(checked[index]??'')]));
    for(const map of [senders,forwards])for(const [id,name] of map)map.set(id,guarded.get(name)!);
    return {senders,forwards};
  }
  /**
   * The message a turn's own message replies to, as its reply block (replyBlock), from the reply relation the message's
   * read already returned and the reader's own access check (SourceRepository.repliedTo); null when it replies to
   * nothing this reader may read, or only to its forum topic's opening. A member's private turn asks as that member,
   * bound to their own chat (memberPrincipal), so it never quotes the owner's chat or another private chat; no reader
   * but the dashboard reads Nocheh's answer to an ask about a member (ADR-0262).
   */
  private async replyOf(principal:Reader,id:string,payload:unknown,read:{relationships:{targets:{kind:string;references:SourceReference[]}[]}}) {
    const targets=read.relationships.targets.filter(target=>target.kind==='reply_to').flatMap(target=>target.references);
    return replyBlock((await this.sources.repliedTo(principal,[{id,payload,targets}],{text:true})).get(id));
  }
  /**
   * Telegram sends an album as one message per photo or file. It is answered
   * once: its first part in update order runs one turn with every part's text
   * and files, and the other parts close without a reply of their own.
   */
  private async album(id:string):Promise<{state:'wait'}|{state:'member'}|{state:'leader';others:string[]}|null> {
    const members=await albumMembers(this.archive.pool,id);
    if(!members.length)return null;
    if(members.some(member=>member.age_ms<albumSettleMs))return {state:'wait'};
    if(members.length<2)return null;
    if(members[0]!.id!==id)return {state:'member'};
    return {state:'leader',others:members.slice(1).map(member=>member.id)};
  }
  /** Album parts that can join the turn: ready, not retired, and in the same conversation. `next` is when to look again
   *  while a part holds the album's reply. */
  private async albumParts(source:SourceReference,space:string,others:string[]):Promise<{parts:string[];next:number|null}> {
    const retired=await this.access.retirements?.retiredEvents(others),parts:string[]=[];let next:number|null=null;
    const created=(await this.control.query('SELECT created_at FROM dispatches WHERE event_id=$1',[source.id])).rows[0]?.created_at;
    const patient=!!created&&Date.now()-created.getTime()<conversationOrderWaitMs;
    for(const id of others) {
      if(retired?.has(id)||await this.access.space((await this.archive.captured(id)).reference)!==space)continue;
      const status=await this.preparation.status(id);
      if(status.state==='completed')parts.push(id);
      // A slow part holds the album's reply for a bounded time, then the reply goes without it. One that waits for the
      // provider account's credit holds it for as long as that takes (ADR-0485).
      else if(status.state!=='failed'&&(patient||status.waiting_reason===NO_CREDIT))next=Math.max(next??0,Date.now()+1000,patient?0:status.next_attempt);
    }
    return {parts,next};
  }
  /** Someone who may not use Nocheh in an active group, a stranger or a member who is
   * paused or switched off there, gets the owner's fixed reply, without a model, when
   * they address it, at most once a UTC day per group (the bot keys it by `once`, step 3);
   * anyone but the owner who writes privately gets the owner's private fixed reply, at
   * most once a day. Anyone else stays quiet, also in a group that is off or that Nocheh
   * is leaving: the chat directory says which groups are active (ADR-0253). */
  private async refuse(id:string,bot:unknown,chat:string,payload:any,app:ChatApp) {
    const policy=this.access.policy(),message=payload?.message,sender=message?.from,personal=message?.chat?.type==='private';
    if(!policy.enabled||!message||!sender?.id||sender.is_bot===true||isOwnerIn(policy,app,String(sender.id)))return;
    // A message in a channel's or group's own name, or from a proxy account, is nobody's: no reply (step 3).
    if(message.sender_chat!=null||isProxyAccount(String(sender.id)))return;
    const directory=chats(),group=personal?null:appChat(app,chat,directory);
    if(personal?String(sender.id)!==chat:!['group','supergroup'].includes(message.chat?.type)||directory.kind(group)!=='group'||!directory.served(group))return;
    const texts=await ownerPrompts(this.control),common={app,event_id:id,chat_id:chat,message_id:String(message.message_id),user_id:String(sender.id)};
    if(personal) {
      try{await this.call('telegram.refusal',{...common,private:true,reply:texts['telegram.not_allowed_private']??notAllowedPrivateReply},15000);}
      catch{/* Best effort: the message stays archived either way. */}
      return;
    }
    // Only a message that addresses Nocheh gets the reply, whatever the group's reply setting. The bot is the one that
    // took the message in, as build() reads it: in every app its envelope names it, so a reply to it counts there too.
    const botId=typeof bot==='string'||typeof bot==='number'?String(bot):'',text=messageWords(message);
    try {
      // A reply to the group's pinned task list is about the list, not a word to Nocheh: by itself it gets no fixed
      // reply (ADR-0403). One that also names Nocheh still does.
      let facts=groupAddressing(payload,botId);
      const replied=Number(message.reply_to_message?.message_id);
      if(facts?.direct&&Number.isSafeInteger(replied)&&replied>0&&
        (await this.control.query('SELECT 1 FROM task_status_messages WHERE group_id=$1 AND message_id=$2',[group,replied])).rows.length)facts={...facts,direct:false};
      if(!groupTurn(this.groupReplies,facts,text,await this.identity(app),true))return;
      // The owner by their People name, or "the owner" without one (ADR-0318).
      await this.groupRefusal(common,message,'not_allowed',withOwnerName(texts['telegram.not_allowed']??notAllowedReply,await ownerPublicName(this.control,policy.owner_id).catch(()=>null)));
    } catch {/* Best effort: the message stays archived either way. */}
  }
  /** The bot's fixed reply in a group, in the message's topic, sent at most once a UTC day per person, group and kind
   *  (`once`): not allowed there, or over the member daily message cap. */
  private async groupRefusal(common:{app:ChatApp;event_id:string;chat_id:string;message_id:string;user_id:string},message:any,once:'not_allowed'|'daily_limit',reply:string) {
    await this.call('telegram.refusal',{...common,once,
      ...(message.is_topic_message===true&&Number.isSafeInteger(message.message_thread_id)?{topic:String(message.message_thread_id)}:{}),reply},15000);
  }
  /**
   * Counts a member's addressed turn against the daily message cap (member_turns, step 3) and says whether it goes over:
   * every member's turns in a UTC day across all groups, at most members().dailyMessages. The event's row is written once,
   * so a retry counts once; rows older than yesterday go as a new one is written. A member removed since this process
   * loaded the directory has no row to count against, and is refused once it reloads.
   */
  private async overDailyCap(member:string,event:string):Promise<boolean> {
    const today="(now() AT TIME ZONE 'UTC')::date";
    await this.control.query(`DELETE FROM member_turns WHERE member_id=$1 AND day<${today}-1`,[member]);
    await this.control.query(`INSERT INTO member_turns(member_id,event_id,day) SELECT id,$2,${today} FROM members WHERE id=$1 ON CONFLICT DO NOTHING`,[member,event]);
    const count=Number((await this.control.query(`SELECT count(*) FROM member_turns WHERE member_id=$1 AND day=${today}`,[member])).rows[0].count);
    return count>members().dailyMessages;
  }
  /**
   * What a turn's message and its album parts hold for the model: their text in order (an album's caption usually sits
   * on one part), voice transcripts, files with their extracted text, and the derivatives these came from. Without
   * `originals`, as in a private answer, a photo is never sent as an image: the turn gets text only (ADR-0249).
   */
  private async contents(album:[string,Awaited<ReturnType<SourceRepository['read']>>][],binding:GuardBinding,originals:boolean) {
    const transcripts:string[]=[],files:any[]=[],parents:DerivativeReference[]=[];let tooLarge=0;
    const events:string[]=[];
    for(const [id,part] of album) {
      for(const result of part.derived) {
        const row=(await this.derived.pool.query('SELECT content_hash FROM derived_artifacts WHERE id=$1',[result.id])).rows[0];
        parents.push({store:'derived',kind:'artifact',id:result.id,input_hash:row.content_hash});
        if(result.kind==='transcript')transcripts.push(Buffer.from(result.content_base64,'base64').toString());
      }
      const manifests=(await this.archive.pool.query('SELECT id,file_hash FROM artifacts WHERE event_id=$1 ORDER BY id',[id])).rows;
      const large=await this.preparation.attachments.tooLarge(id);tooLarge+=large.size;
      for(const file of part.artifacts) {
        if(large.has(file.id))continue;
        const hash=manifests.find(m=>m.id===file.id)?.file_hash;if(!hash)throw new HttpError(409,'source_file_pending');
        const extracted=part.derived.find(d=>d.artifact_id===file.id&&d.kind==='extracted_text');
        files.push({id:file.id,name:typeof file.metadata?.file_name==='string'?file.metadata.file_name:'Attachment',sha256:hash,
          kind:originals&&binding.mode==='off'&&file.kind==='photo'?'image':'file',text:extracted?Buffer.from(extracted.content_base64,'base64').toString():null});
        events.push(id);
      }
    }
    // Files' texts share one budget in the turn; the agent reads the rest of a long one by page (ADR-0420).
    const texts=shareFileText(files.map(file=>file.text),(index,from)=>`Read on with mcp__nocheh__archive_read id=nocheh:event:${events[index]} from=${from}, or find a passage with find=<words>.`);
    for(const [index,file] of files.entries())file.text=texts[index];
    const text=album.map(([,part])=>part.event.text).filter((value):value is string=>typeof value==='string'&&value.length>0).join('\n\n')||null;
    return {transcripts,files,parents,tooLarge,text};
  }
  /** An archived Telegram message as a model may see it: the guarded copy while the secret guard is on, else the
   * captured original, as the archive's own reads give it (ADR-0222). Null when it has none yet. */
  private async representation(id:string,binding:GuardBinding):Promise<any> {
    let payload:any;
    if(binding.mode==='on')payload=((await this.guards.read('events:'+id,binding)).value as {payload?:unknown})?.payload;
    else payload=JSON.parse((await this.archive.pool.query('SELECT payload FROM events WHERE id=$1',[id])).rows[0].payload.toString());
    return payload?.message??payload?.edited_message??payload??null;
  }
  /** The chat a chat or topic belongs to (a topic's parent), asked of the directory. */
  private chatOf(space:string):string {return chats().parentOf(space)??space;}
  /** The archive scopes that hold a chat's originals: every id it has had in each app, and `own`, the scope at hand. */
  private scopes(space:string|undefined,own:string):string[] {return chatScopes(space?this.chatOf(space):null,own);}
  /** A group's name, from the guarded copy of its latest archived message that the answer may read, else a fixed name;
   * never its numeric ID or a name its secret check would hide. */
  private async groupName(chat:string,principal:Reader,binding:GuardBinding):Promise<string> {
    const scopes=chatScopes(chat);if(!scopes.length)return 'a Telegram group';
    const rows=(await this.archive.pool.query(`SELECT id FROM events WHERE scope=ANY($1::text[]) AND ${chatUpdateSql('events',true)}
      ORDER BY received_at DESC,id DESC LIMIT 20`,[scopes])).rows;
    for(const row of rows) {
      try {
        if(!await this.access.canRead(principal,(await this.archive.captured(row.id)).reference,binding))continue;
        const message=await this.representation(row.id,binding);
        if(scopes.includes(String(message?.chat?.id))&&placeName(message.chat.title))return '“'+placeName(message.chat.title)+'”';
      }catch(error){if(error instanceof HttpError)continue;throw error;}
    }
    return 'a Telegram group';
  }
  /** A private answer's first line: where the question was asked and every group it may read, the asking one first.
   * Group and topic names come from guarded copies, as in the speaker line. `group` is where it was asked, as that line
   * names it, which the answer's runtime profile keeps so the owner's notes can tell answers apart. */
  private async answerFrame(row:PrivateAnswer,principal:Reader,binding:GuardBinding):Promise<{frame:string;group:string}> {
    const home=this.chatOf(row.from_chat_id);
    let topic:string|null=null;
    if(row.from_chat_id!==home) {
      let name='';
      try{name=placeName((await this.representation(row.question_event,binding))?.reply_to_message?.forum_topic_created?.name);}
      catch(error){if(!(error instanceof HttpError))throw error;}
      topic=name||'a topic';
    }
    const names=new Map<string,string>();
    for(const group of [home,...readSetGroups(principal.reads!).filter(group=>group!==home)])names.set(group,await this.groupName(group,principal,binding));
    const template=(await ownerPrompts(this.control))['telegram.private_answer']??privateAnswerFrame,group=(names.get(home)!+(topic?' › '+topic:'')).slice(0,300);
    return {frame:fillTemplate(template,{group,groups:[...names.values()].join(', ')}).slice(0,4000),group};
  }
  /**
   * A /start <id> in the owner's private chat (ADR-0249). The record is claimed for this very message: only by the asker,
   * only in the asker's own private chat, once, and only while its project still holds the asking group. The turn then
   * runs under the answer's pass, which reads the groups frozen at the tap: the question's own text, transcripts and
   * extracted file text (never an original file), the question's speaker line and the asking group's recent messages,
   * after a first line that says where it was asked and what it may read. A /start that cannot be answered returns the
   * owner's fixed reply for it instead, and no model runs.
   */
  private async answer(source:SourceReference,original:{source_key:string;scope:string;channel:ChatApp},payload:any,chat:string,space:string,id:string,attempt:number):
    Promise<string|{reference:DerivativeReference;input:Input}> {
    const texts=privateAnswerLines((await ownerPrompts(this.control))['telegram.private_answer_texts']);
    if(!this.answers)return texts.changed;
    let claimed:PrivateAnswerOutcome;
    try{claimed=await this.answers.claim(id,{account_id:String(payload?.message?.from?.id??''),start_event:source.id,reply_chat_id:chat});}
    catch(error){if(error instanceof HttpError&&error.status===400)return texts.not_yours;throw error;}
    if(!claimed.ok)return texts[claimed.code];
    const row=claimed.answer,binding=await this.guards.state();
    // Claimed but not answerable after all: the record closes for this /start, so a later one is not told it was used.
    const close=async()=>(await this.answers!.undelivered(row.id,source.id,'changed'))?.state==='expired'?texts.expired:texts.changed;
    let principal:Reader;
    try {
      principal=await this.access.bindReads({admin:false,scope:chat,space,turnEvent:source.id,answer:row.id,
        generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch});
    }catch(error){if(error instanceof HttpError&&error.code==='private_answer_closed')return await close();throw error;}
    await this.turns.binding(principal);
    const selected=await this.sources.read(principal,source.id);
    // The question itself, read as the answer may read it: retired since, or outside its groups now, it is not answered.
    // A guard or binding change meanwhile (409) is not a refusal: the turn is built again.
    let question:typeof selected;
    try{question=await this.sources.read(principal,row.question_event);}
    catch(error){if(error instanceof HttpError&&[403,404].includes(error.status))return await close();throw error;}
    const asked=(await this.archive.captured(row.question_event)).reference,members=await albumMembers(this.archive.pool,row.question_event);
    const others=members.length>1&&members[0]!.id===row.question_event?members.slice(1).map(member=>member.id):[];
    const album:[string,typeof selected][]=[[row.question_event,question]];
    for(const part of others.length?(await this.albumParts(asked,row.from_chat_id,others)).parts:[])album.push([part,await this.sources.read(principal,part)]);
    const {transcripts,files,parents,tooLarge,text}=await this.contents(album,binding,false);
    const questionPayload=JSON.parse((await this.archive.pool.query('SELECT payload FROM events WHERE id=$1',[row.question_event])).rows[0].payload.toString());
    // The asker and anyone the question forwards read by their People names (ADR-0341).
    const named=await this.peopleNamed(principal,'telegram',[{id:row.question_event,original:questionPayload}]);
    const speaker=speakerLine(questionPayload,question.event.payload,ownerIn(this.access.policy(),'telegram'),false,named.senders.get(row.question_event)),recent=await this.recentGroup(asked,row.from_chat_id,principal);
    const forwarded=forwardLine(peopleForward(forwardOrigin(questionPayload?.message,question.event.payload?.message),named.forwards.get(row.question_event)),false);
    const reply=await this.replyOf(principal,row.question_event,questionPayload,question);
    const privateAnswer={...await this.answerFrame(row,principal,binding),question_event:row.question_event};
    const app=appBindingOf(space,original.channel);
    const body={channel:original.channel,event_id:source.id,source_key:original.source_key,scope:original.scope,chat,space,...(app?{app}:{}),
      payload:dispatchPayload(payload,selected.event.payload,text),text,transcripts,files,attempt,control_reply:null,guard_mode:binding.mode,
      private_answer:privateAnswer,...(tooLarge?{files_too_large:tooLarge}:{}),...(speaker?{speaker}:{}),...(forwarded?{forwarded}:{}),...(reply?{reply}:{}),...(recent.length?{recent_group:recent}:{})};
    const input={binding,principal,body};
    await this.prepared.allow(principal,{text,transcripts,files,speaker,forwarded,reply,recent_group:recent,private_answer:privateAnswer});await currentTurn(this,input);
    const reference=await this.derived.record({operation_id:'telegram-dispatch-input:'+digest(canonical(input)),source,
      ...(parents.length?{parents}:{}),kind:'runtime_context',content:Buffer.from(canonical(input)),producer:'nocheh',producer_version:protocol,
      configuration:{binding},provenance:{purpose:'assistant',guard_revision:selected.guarded_revision}});
    return {reference,input};
  }
  private async build(source:SourceReference,attempt:number,others:string[]=[]):Promise<{reference:DerivativeReference;input:Input}|Observation|'not_addressed'|'member_daily_limit'> {
    const original=(await this.archive.pool.query('SELECT source_key,payload,scope,channel,bot_id,origin FROM events WHERE id=$1',[source.id])).rows[0];
    // The app the message came in through: the turn answers there, through the same door (ADR-0252).
    const app=original.channel as ChatApp;
    if(!isChatApp(app))return observation('skipped','admission');
    // A refusal is final, so a chat this process has not loaded yet (recorded a moment ago) is looked up again first.
    await settleChat({channel:app,scope:String(original.scope)});
    const payload=JSON.parse(original.payload.toString());
    let scope=conversationScope(this.access.policy(),payload,original.scope,app);
    // So is a member this process has not loaded yet (added or switched on a moment ago, step 3).
    if(!scope){await freshMembers();scope=conversationScope(this.access.policy(),payload,original.scope,app);}
    if(!scope) {
      await this.refuse(source.id,original.bot_id,original.scope,payload,app);
      // Someone's own message that Nocheh may not answer them, as opposed to an
      // edit, a reaction, a bot, or the owner writing in a chat they didn't select.
      const sender=payload?.message?.from,refused=!!sender?.id&&sender.is_bot!==true&&!isOwnerIn(this.access.policy(),app,String(sender.id));
      return observation('skipped','admission',0,Date.now(),refused?'not_allowed':null);
    }
    // The Nocheh chat the update came from, and the chat or topic it was said in (ADR-0252): asked of the directory, never
    // read out of an id. Until the directory knows both, and the topic is the chat's own, the turn waits for it.
    const chat=appChat(app,String(original.scope)),space=await this.access.space(source);
    if(!space||!chat||space!==chat&&chats().parentOf(space)!==chat)return observation('waiting','admission',0,Date.now()+30000,'prerequisite');
    // A member's turn is in their private chat itself, never in one of its topics (a member pass is for the chat only).
    if(scope.member!==undefined&&(space!==chat||chat!==scope.chat_id))return observation('skipped','admission',0,Date.now(),null);
    const ready=await this.preparation.status(source.id);if(ready.state!=='completed')return ['retryable_failed','failed'].includes(ready.state)?ready:
      observation('waiting',ready.stage,0,ready.next_attempt,ready.waiting_reason);
    if(await this.heldByEarlier(source,space))return observation('waiting','admission',0,Date.now()+2000,'prerequisite');
    const {parts,next}=others.length?await this.albumParts(source,space,others):{parts:[],next:null};
    if(next)return observation('waiting','admission',0,next,'prerequisite');
    // A /start <id> in the owner's private chat opens a private answer: its whole turn is built under that answer's own
    // pass, never as the owner (ADR-0249). One that cannot be answered gets a fixed reply in the owner's own turn.
    const start=scope.owner&&app==='telegram'?privateStart(payload):null;let refusal:string|null=null;
    if(start) {
      const answer=await this.answer(source,original,payload,chat,space,start,attempt);
      if(typeof answer!=='string')return answer;
      refusal=answer;
    }
    const binding=await this.guards.state();
    let principal:Reader={admin:false,scope:scope.owner?null:chat,space,turnEvent:source.id,
      generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
    // A member in their own private chat (step 4): every message there addresses Nocheh and counts against the daily cap,
    // and the turn reads only as that member's chat, bound on the server; a chat that closed meanwhile gets the fixed reply.
    if(scope.member!==undefined) {
      if(await this.overDailyCap(scope.member,source.id)) {
        const texts=await ownerPrompts(this.control);
        try{await this.call('telegram.refusal',{app,event_id:source.id,chat_id:original.scope,message_id:String(payload.message.message_id),user_id:scope.user_id,
          private:true,once:'daily_limit',reply:texts['telegram.member_private_daily_limit']??memberPrivateDailyLimitReply},15000);}
        catch{/* Best effort: the message stays archived either way. */}
        return 'member_daily_limit';
      }
      const bound=await this.memberPrincipal(principal,scope.member);
      if(!bound) {
        await this.refuse(source.id,original.bot_id,original.scope,payload,app);
        return observation('skipped','admission',0,Date.now(),'not_allowed');
      }
      principal=bound;
    }
    // A group turn reads its project's other groups while that project shares its group chats (ADR-0267).
    else if(!scope.owner)principal=await this.access.bindReads(principal);
    await this.turns.binding(principal);
    const selected=await this.sources.read(principal,source.id);
    const album:[string,typeof selected][]=[[source.id,selected]];
    for(const id of parts)album.push([id,await this.sources.read(principal,id)]);
    const {transcripts,files,parents,tooLarge,text}=await this.contents(album,binding,true);
    // The bot's own id in the app, as the front door captured the message under it.
    const botId=String(original.bot_id??'');
    let addressing=groupAddressing(payload,botId);
    for(const id of parts) {
      // Any part of an album that addresses the bot addresses the album.
      const other=groupAddressing(JSON.parse((await this.archive.pool.query('SELECT payload FROM events WHERE id=$1',[id])).rows[0].payload.toString()),botId);
      if(addressing&&other)addressing={direct:addressing.direct||other.direct,handles:[...new Set([...addressing.handles,...other.handles])].sort().slice(0,20)};
    }
    // A group message nobody addressed to the bot stays archived without a turn; the next turn sees it as recent.
    let groupMember:Member|null=null,fixed:string|null=null;
    if(!scope.owner&&scope.member===undefined) {
      const identity=await this.identity(app).catch(()=>null);
      // /status, /track, /list and /todo in a project's group (ADR-0399, ADR-0453) get a fixed reply, whoever the message addresses, and count
      // against no daily cap: no agent runs. One in an album, or sent to another bot, is an ordinary message.
      const command=this.taskCommands&&app==='telegram'&&original.origin==='live'&&!parts.length?taskCommand(payload.message,identity?.username):null;
      if(command==='unknown_bot')return observation('waiting','admission',0,Date.now()+10000,'prerequisite');
      if(command) {
        fixed=await this.taskCommands!.reply({event:source.id,message:payload.message,space,command});
        if(fixed===null)return 'not_addressed';
      }
      else {
        // Until the bot knows its own name and @username, a mention of either cannot be recognized; skipping the message
        // for good on that guess would lose it, so the decision waits for the bot.
        if(!groupTurn(this.groupReplies,addressing,text,identity))return identity?'not_addressed':observation('waiting','admission',0,Date.now()+10000,'prerequisite');
        // A member's addressed turn counts against their daily message cap; the owner's never does (step 3). Over it, they get
        // the owner's fixed reply, at most once a UTC day per group, and no turn.
        groupMember=isOwnerIn(this.access.policy(),app,scope.user_id)?null:members().memberOf(appAccount(app,scope.user_id));
        if(groupMember&&await this.overDailyCap(groupMember.id,source.id)) {
          const message=payload.message,texts=await ownerPrompts(this.control);
          try{await this.groupRefusal({app,event_id:source.id,chat_id:original.scope,message_id:String(message.message_id),user_id:scope.user_id},message,'daily_limit',
            texts['telegram.member_daily_limit']??memberDailyLimitReply);}catch{/* Best effort: the message stays archived either way. */}
          return 'member_daily_limit';
        }
      }
    }
    // Command authority comes from the original owner DM, never a guarded edit.
    const reply=refusal??fixed??await this.actions.controlReply(source),control=reply===null?null:await this.prepared.prepare(principal,reply,this.detect);
    const untranscribed=await this.untranscribedEarlier(source,space);
    const personal=scope.owner||scope.member!==undefined;
    // Everyone but the owner reads the sender and anyone a forward came from by their People names; the owner's own chat
    // keeps the names Telegram shows (ADR-0341).
    const named=scope.owner?null:await this.peopleNamed(principal,app,[{id:source.id,original:payload}]);
    const speaker=personal?null:speakerLine(payload,selected.event.payload,ownerIn(this.access.policy(),app),!!groupMember,named?.senders.get(source.id)),recent=personal?[]:await this.recentGroup(source,space,principal);
    // Where a forwarded message came from, in Nocheh's own words, before its text (ADR-0250).
    const forwarded=forwardLine(peopleForward(forwardOrigin(payload?.message,selected.event.payload?.message),named?.forwards.get(source.id)),scope.owner);
    // A command's fixed reply runs no model, so it needs no reply block.
    const replied=control===null?await this.replyOf(principal,source.id,payload,selected):null;
    const door=appBindingOf(space,app);
    // The chat's day turns in this time zone: its Hermes session is one per day (ADR-0288), whichever app it came through.
    const dayZone=await this.dayZone(scope.member);
    const body={channel:app,event_id:source.id,source_key:original.source_key,scope:original.scope,chat,space,...(door?{app:door}:{}),
      payload:dispatchPayload(payload,selected.event.payload,text),text,transcripts,files,attempt,control_reply:control,guard_mode:binding.mode,day_zone:dayZone,
      ...(untranscribed?{untranscribed_voice:untranscribed}:{}),...(tooLarge?{files_too_large:tooLarge}:{}),...(addressing?{group_addressing:addressing}:{}),...(speaker?{speaker}:{}),...(forwarded?{forwarded}:{}),...(replied?{reply:replied}:{}),...(recent.length?{recent_group:recent}:{}),...(parts.length?{album_events:parts}:{})};
    const input={binding,principal,body};await this.prepared.allow(principal,{text,transcripts,files,control_reply:control,speaker,forwarded,reply:replied,recent_group:recent});await currentTurn(this,input);
    const reference=await this.derived.record({operation_id:'telegram-dispatch-input:'+digest(canonical(input)),source,
      ...(parents.length?{parents}:{}),kind:'runtime_context',content:Buffer.from(canonical(input)),producer:'nocheh',producer_version:protocol,
      configuration:{binding},provenance:{purpose:'assistant',guard_revision:selected.guarded_revision}});
    return {reference,input};
  }
  /** A member's own time zone in their private chat, else the owner's, which groups and the owner's chat use (ADR-0288). */
  private async dayZone(member:string|undefined):Promise<string> {
    if(member!==undefined) {
      const row=(await this.control.query('SELECT time_zone FROM members WHERE id=$1',[member])).rows[0];
      if(typeof row?.time_zone==='string'&&row.time_zone)return row.time_zone;
    }
    return ownerTimeZone(this.control);
  }
  /**
   * A member's private turn's reader (step 4): the groups they joined are asked of Telegram again first where their 'in'
   * is older than six hours or stale (at most ten, oldest first; the ones they read past the cap are left out of this
   * turn), then storage binds the reader to the member's own chat (bindReads). The groups left out are written on the
   * turn's member_turns row first, so every read bound to this turn later (its tools too) leaves them out the same way.
   * Null when the chat is not, or no longer, that member's open private chat.
   */
  private async memberPrincipal(principal:Reader,member:string):Promise<Reader|null> {
    const chat=principal.scope!,reads=await memberReads(this.control,chat);
    if(!reads||reads.member!==member)return null;
    const {past,moved}=await recheckMemberGroups(this.control,this.call,reads);
    if(moved)await reloadMembers();
    await this.control.query('UPDATE member_turns SET left_out=$3::text[] WHERE member_id=$1 AND event_id=$2',[member,principal.turnEvent,past]);
    let bound:Reader;
    try{bound=await this.access.bindReads({...principal,member});}
    catch(error){if(error instanceof HttpError&&error.code===memberChatClosed)return null;throw error;}
    if(bound.member!==member||bound.memberChat!==chat||!bound.reads||bound.reads.home!==chat)return null;
    return bound;
  }
  async run(id:string,authority:ExecutionAuthority):Promise<Observation> {
    if(!/^[a-f0-9]{64}$/.test(id))return observation('failed','admission');
    const db=await this.control.connect();let held=false,locked=false;
    try {
      held=await enterFamily(db,chatFamily,authority.owner,authority.epoch);if(!held)return observation('waiting','admission',0,Date.now()+30000,'owner_paused');
      locked=(await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,803364)) AS held',[id])).rows[0].held;
      if(!locked)return observation('waiting','assistant',0,Date.now()+2000,'receipt_pending');
      const captured=await this.archive.captured(id),intake=(await db.query('SELECT transport,state FROM source_intakes WHERE event_id=$1',[id])).rows[0];
      if(captured.origin!=='live'||!isChatMessage(captured)||intake?.transport!=='capture'||intake?.state!=='ready')
        return observation('skipped','admission');
      // A turn's channel is the app its message came in through.
      const app=captured.channel as ChatApp;
      await db.query('INSERT INTO dispatches(event_id,source_reference) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,captured.reference]);
      let row=await this.row(id);if(terminal.has(row.state))return this.observation(row);
      if(await this.access.retirements?.isRetired(captured.reference)&&row.state!=='running') {
        await db.query("UPDATE dispatches SET state='cancelled',error_code='source_retired',revision=revision+1,updated_at=now() WHERE event_id=$1 AND state IN ('pending','failed')",[id]);
        return this.observation(await this.row(id));
      }
      if(row.state==='running'&&row.attempts) {
        const saved=await this.derived.checkpoint(`telegram-dispatch-result:${id}:${row.attempts}`);
        if(saved) {
          const value=JSON.parse(saved.content.toString());if(digest(saved.content)!==saved.content_hash||!closed.has(value.state))throw new HttpError(409,'dispatch_result_conflict');
          return await this.finish(row,value,{store:'derived',kind:'artifact',id:saved.id,input_hash:saved.content_hash});
        }
      }
      if(row.next_attempt>new Date())return this.observation(row);
      let input:Input,credential:string|undefined;
      if(row.state==='running') {
        input=await this.input(row.input_reference);
        // A fixed owner reply needs no agent: it is the turn's answer as it stands.
        const fixed=controlReply(input);if(fixed)return await this.settle(row,input,fixed);
        let observed:TurnReceipt;
        try{observed=await this.agent.observeTurn({channel:app,event_id:id,attempt:row.attempts});}
        catch{return await this.receive(row,{state:'running'});}
        await this.launched(row,observed);
        if(closed.has(String(observed.state)))return await this.settle(row,input,observed);
        try{credential=await this.credential(input,row.attempts);}catch(error){
          if(!(error instanceof HttpError)||!withdrawnCodes.includes(error.code))throw error;
          // Only a retirement or a deselected chat withdraws the reply. A newer epoch alone means
          // it is rebuilt under that epoch: a turn that never started runs again, and a running
          // turn's reply is not sent when it ends, so it runs again (see settle).
          const renewed=renewedCodes.includes(error.code);
          if(renewed&&observed.state==='not_found') {
            await this.control.query(`UPDATE dispatches SET state='failed',error_code=$2,next_attempt=now()+interval '2 seconds',
              revision=revision+1,updated_at=now() WHERE event_id=$1 AND state='running'`,[id,error.code]);
            await closeSubject(this.control,'turn',id,'not_delivered');
            return this.observation(await this.row(id));
          }
          if(renewed)return await this.receive(row,observed);
          if(observed.state==='not_found')return await this.storeResult(row,{state:'cancelled'});
          try{const cancelled=await this.agent.cancelTurn({channel:app,event_id:id,attempt:row.attempts});
            return await this.receive(row,error.code==='one_time_key_closed'&&['failed','ambiguous'].includes(String(cancelled.state))?{state:'cancelled'}:cancelled);}
          catch{return await this.receive(row,{state:'running'});}
        }
        if(!['not_found','queued'].includes(String(observed.state))) {
          // A private chat sees the agent's latest step with a Stop button; a press stops the turn, which then ends unanswered (ADR-0343).
          if(await showPresence(this.call,replyTarget(input,row.attempts,credential),await stepStatus(this.control,observed,input))==='stop_asked') {
            let stopped:TurnReceipt;
            try{stopped=await this.agent.cancelTurn({channel:app,event_id:id,attempt:row.attempts});}
            catch{return await this.receive(row,{state:'running'});}
            return closed.has(String(stopped.state))?await this.settle(row,input,stopped):await this.receive(row,stopped);
          }
          return await this.receive(row,observed);
        }
        // Only explicit absence or a never-started native request may launch the
        // same identity, after current binding checks. Running work is observed.
        // Its start failed or the agent lost it: an earlier message in the chat that is not with the agent goes first.
        const space=input.principal.space;
        if(space&&await this.heldByEarlier(captured.reference,space))return await this.receive(row,{state:'running'},2000);
      } else {
        if(!this.access.policy().enabled)return observation('waiting','admission',0,Date.now()+60000,'owner_paused');
        // An Approve or Reject press decides its action here; it is never a turn.
        if(await this.actions.callback(captured.reference)) {
          await db.query(`UPDATE dispatches SET state='suppressed',error_code='approval_button',revision=revision+1,updated_at=now()
            WHERE event_id=$1 AND state IN ('pending','failed')`,[id]);
          return this.observation(await this.row(id));
        }
        const album=await this.album(id);
        if(album?.state==='wait')return observation('waiting','admission',0,Date.now()+1000,'prerequisite');
        if(album?.state==='member') {
          await db.query(`UPDATE dispatches SET state='suppressed',error_code='album_member',revision=revision+1,updated_at=now()
            WHERE event_id=$1 AND state IN ('pending','failed')`,[id]);
          return this.observation(await this.row(id));
        }
        const attempt=row.attempts+1,built=await this.build(captured.reference,attempt,album?.state==='leader'?album.others:[]);
        if(built==='not_addressed'||built==='member_daily_limit'||'state' in built) {
          if(built==='not_addressed'||built==='member_daily_limit') {
            await db.query(`UPDATE dispatches SET state='suppressed',error_code=$2,revision=revision+1,updated_at=now()
              WHERE event_id=$1 AND state IN ('pending','failed')`,[id,built]);
            return this.observation(await this.row(id));
          }
          if(built.state==='skipped')await db.query("UPDATE dispatches SET state='suppressed',error_code=$2,updated_at=now() WHERE event_id=$1",
            [id,built.waiting_reason==='not_allowed'?'not_allowed':'conversation_not_selected']);
          // Speech without usable text is a terminal preparation outcome. The
          // original stays archived; no reply is sent as if it were transcribed.
          if(built.state==='failed'&&built.stage==='transcription') {
            await db.query(`UPDATE dispatches SET state='suppressed',error_code='invalid_transcription_response',revision=revision+1,updated_at=now()
              WHERE event_id=$1 AND state IN ('pending','failed')`,[id]);
            return this.observation(await this.row(id));
          }
          return built;
        }
        input=built.input;
        await db.query('BEGIN');
        try {
          await turnFence(db,input.binding);
          await db.query(`UPDATE dispatches SET state='running',attempts=$4,input_reference=$2,result_reference=NULL,binding=$3,error_code=NULL,
            revision=revision+1,updated_at=now() WHERE event_id=$1 AND state IN ('pending','failed')`,[id,built.reference,input.binding,attempt]);
          await db.query('COMMIT');row=await this.row(id);
        }catch(error){await db.query('ROLLBACK');throw error;}
      }
      const fixed=controlReply(input);if(fixed)return await this.settle(row,input,fixed);
      credential??=await this.credential(input,row.attempts);
      // The same ref starts once the bot can send its reply; until then it waits, as it did while Hermes held the bot. An
      // app with no door here, or a door that cannot answer turns, never will: the turn ends unanswered, without a model call.
      const bot=await botState(this.call,app);
      if(bot==='missing')return await this.storeResult(row,{state:'suppressed',error_code:'front_door_unavailable'});
      if(bot!=='ready')return await this.receive(row,{state:'running'},10000);
      // Typing and 👀 show while the agent works; Nocheh renews them at each check.
      await showPresence(this.call,replyTarget(input,row.attempts,credential));
      let result:TurnReceipt;
      try{result=await this.agent.startTurn({channel:app,event_id:id,attempt:row.attempts},{...input.body,archive_credential:credential});}
      catch{return await this.receive(row,{state:'running'});}
      await this.launched(row,result);
      if(closed.has(String(result.state)))return await this.settle(row,input,result);
      return await this.receive(row,result);
    } finally {await releaseOperation(db,async()=>{if(locked)await db.query('SELECT pg_advisory_unlock(hashtextextended($1,803364))',[id]);if(held)await leaveFamily(db,chatFamily);});}
  }
}

