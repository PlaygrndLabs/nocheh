import {canonical,digest} from '../archive.js';
import {conversationScope,isOwnerIn,ownerChat,telegramAccount} from '../assistant-policy.js';
import {memberAssistant} from '../spaces.js';
import {chatShortId,chats,isChatApp,isChatMessage,type ChatApp,type ChatDirectory} from '../chats.js';
import {telegramLink,telegramUsername} from '../chats-telegram.js';
import {fillLine,labelName,nameKey,quotedName} from '../chat-labels.js';
import {allowedAccounts} from '../destinations.js';
import {telegramAddress,telegramChat,telegramScopes} from '../frontdoor/telegram.js';
import {HttpError} from '../http.js';
import type {RuntimeCall} from '../runtime.js';
import {approvalAction,approvalCard,approvalLines,approvalTask,backgroundMemberTexts,chatAddLines,fillTemplate,labeledLines,ownerPrompts,privateAnswerLines,problemButtons,scheduleNoticeLines,type ApprovalText} from '../prompts.js';
import {cardName,controls,cut,entityLimit,exactJson,fields,heading,linked,operationCard,operationText,visible,type Link,type OperationText} from '../action-text.js';
import {retryFailedWorkflows} from './workflow-owner.js';
import {forwardOrigin,forwardedCommand} from '../forwarded.js';
import {documentRule} from '../link-check.js';
import {sheetsRule} from '../action-arguments.js';
import {followUpLeft} from './action-continuations.js';
import {evaluate} from '../security/store.js';
import type {Effect} from '../security/contract.js';
import type {SourceReference} from './archive.js';
import type {SourceAccessRepository} from './access.js';
import type {TelegramActionRepository} from './telegram-actions.js';
import type {ControlledActionRepository} from './controlled-actions.js';
import {closedStates,filesLine,type BackgroundJobRepository} from './background-jobs.js';
import {memberPause,memberResume} from './member-job-spend.js';
import type {TaskRepository} from './tasks.js';
import type {PrivateAnswerRepository} from './private-answers.js';
import {currentChats} from './chats.js';
import {chatAddButton,type ChatAddChoice,type ChatAdds} from './chat-adds.js';
import {scheduleButton,type ScheduleChoice,type ScheduleNotices} from './schedule-notices.js';
import {updateButton,type TaskUpdateCards} from './task-update-cards.js';
import type {ActionBecause} from './action-because.js';
import {placeholdersIn} from '../vault.js';

type ActionKind='telegram'|'controlled'|'background'|'list'|'task';
/** One card of a job's waiting changes, as frozen when it was sent. */
type ListCard={id:string;fingerprint:string;members:[string,string][];long?:number};
// Telegram allows 64 bytes of button data: a marker, the choice (approve, deny, stop a job, or approve and
// allow here for a session or always, ADR-0214), and prefixes of the action ID and of the fingerprint of its exact content.
const buttonData=/^n([adscw])([a-f0-9]{40})([a-f0-9]{16})$/;
/** An operation's buttons: a web read can be allowed here for a session or always, its site or, on a shared site, its
 * document; an exact command always; another server's tool always, for short input; a Google Sheet change here for a
 * session or always, for the person who asked (ADR-0332); the rest, and a job's operations, are approved one by one
 * (ADR-0214, ADR-0263). */
const ruleButtons:Record<string,[ApprovalText,string][]>={
  browser:[['allow_once','a'],['allow_here','c'],['allow_always','w'],['reject','d']],
  document:[['allow_once','a'],['allow_here','c'],['allow_document','w'],['reject','d']],
  shell:[['allow_once','a'],['allow_command','w'],['reject','d']],
  mcp:[['allow_once','a'],['allow_tool','w'],['reject','d']],
  sheet:[['allow_once','a'],['allow_sheet_here','c'],['allow_sheet','w'],['reject','d']]};
/** What a rule of each kind lets Nocheh do on its own, said above the buttons. */
const ruleWarnings:Record<string,ApprovalText>={browser:'site_note',document:'document_note',mcp:'tool_note',sheet:'sheet_note'};
const ruleKind=(row:{match_key:string|null;kind:string})=>row.kind==='browser'&&documentRule(row.match_key)?'document':
  row.kind==='mcp'&&sheetsRule(row.match_key)?'sheet':row.kind;
/** The rule buttons an operation's card may offer: none for a job's operation, a follow-up's, or one without a rule key (ADR-0214). */
const ruleChoices=(row:{job_id:string|null;match_key:string|null;kind:string})=>!row.job_id&&row.match_key?ruleButtons[ruleKind(row)]??null:null;
/** The Retry failed button under a problem notice in the owner's private chat. */
export const retryButton='nr';
/** The Answer privately button under the owner's answer in a group: `np` and its record's id (ADR-0249). */
const answerButton=/^np([a-f0-9]{32})$/;
const reviewLimit=2200;
// Telegram's message limit in UTF-16 units, less room for the outcome a decided card adds.
const cardLimit=4096,outcomeRoom=300;
/** A name someone else chose, as a card shows it: one line, its hidden characters written out (ADR-0250). */
const clean=(value:unknown,length=64)=>cardName(value,length);
type Mark=(label:string,url:string|null)=>string;
/** Why an operation failed or did not run, from fixed codes only: no tool or service text reaches a card. */
const reasons:Record<string,ApprovalText>={notion_not_connected:'reason_sign_in',notion_reconnect_needed:'reason_sign_in',notion_unavailable:'reason_unreachable',
  notion_not_enabled:'reason_turned_off',tool_disabled_by_owner:'reason_turned_off',tool_reported_error:'reason_refused',owner_cancelled:'reason_cancelled',job_stopped:'reason_stopped',
  guard_context_changed:'reason_changed',guard_transition_pending:'reason_changed',action_proposal_changed:'reason_changed',security_start_denied:'reason_changed',
  permission_no_longer_valid:'reason_changed',execution_lease_expired:'reason_changed',notion_owner_private_only:'reason_changed',notion_job_not_approved:'reason_changed',
  tool_sandbox_missing:'reason_sandbox',
  remote_unauthorized:'reason_refused',remote_response_rejected:'reason_refused',
  destination_not_served:'reason_not_served',action_context_changed:'reason_changed',action_delivery_denied:'reason_changed',
  member_changed:'reason_member_changed',destination_app_unavailable:'reason_app_unavailable',
  unknown_secret:'reason_unknown_secret',secret_needs_owner_approval:'reason_secret_approval',secret_other_chat:'reason_secret_other_chat',
  secret_not_allowed_here:'reason_secret_not_here'};
/** A fixed code's reason in the owner's words; an unknown code shows no text of its own. */
const why=(line:Record<ApprovalText,string>,code:string|null|undefined)=>line[code&&Object.hasOwn(reasons,code)?reasons[code]!:'reason_other'];
/** An approval that fails because what the operation used changed since it was asked. */
const outdated=new Set(['guard_context_changed','action_proposal_changed']);
/** A send's approval that fails for the same reason, or because its guard context moved on since it was asked. */
const outdatedSend=new Set([...outdated,'action_context_changed']);
/** An approved send that ended without being sent says why (ADR-0254): Nocheh stopped serving its chat, or what it used
 *  changed. A send the owner rejected has no code, and one the owner cancelled says so as before. Null for anything else. */
const notSent=(line:Record<ApprovalText,string>,state:string,code:string|null|undefined)=>
  code&&code!=='owner_cancelled'&&['cancelled','rejected'].includes(state)?fillTemplate(line.not_sent,{reason:why(line,code)}):null;
/** Failures where the executor stopped before it sent anything. */
const unsent=new Set(['tool_disabled_by_owner','tool_policy_unavailable','tool_sandbox_missing','notion_not_connected','notion_reconnect_needed','notion_unavailable',
  'public_https_required','private_destination_denied']);
/** Card edits for one action, across every repository in this process, in the order they were asked for. */
const editing=new Map<string,Promise<void>>();
/** The card a button was pressed on, as Telegram names it. A card whose send lost its answer has no saved message
 *  id, yet still reached the chat; the press names it, so its decision can still be shown (the gateway checks it). */
type Seen={chat:string;message:string}|undefined;
/** What a card says of a group: its name, public username, topic flag, latest message and Telegram id now. */
type ChatFacts={title:string|null;username:string|null;forum:boolean|null;message:string|null;external:string|null};
/** A person as a send card names them (labelName), and their public username, for a link to them. */
type Person={name:string|null;username:string|null};
/** What one send card reads once (ADR-0254): every served group's facts, the served groups each member reaches (step 3),
 *  the people it may name, the name keys a name must not share, each with whose it is, each named served group's key,
 *  and, once a group needs them, the projects of the served groups. */
type SendNames={allowed:ReadonlyMap<string,readonly string[]>;facts:Map<string,ChatFacts>;people:Map<string,Person>;keys:[string,string][];
  groups:Map<string,string>;projects?:Promise<Map<string,string>>};
/** The chat a chat or topic belongs to, asked of the chat directory (ADR-0252). */
const chatOf=(space:string)=>chats().parentOf(space)??space;
/** A topic's key in its app (Telegram's thread id), or null for a chat. */
const topicKey=(space:string)=>chats().get(space)?.topic_key??null;
const seenIn=(seen:Seen,space:string)=>seen&&seen.chat===chatOf(space)?{message_id:seen.message}:{};

/** One change on a list card: its number and what it does in bold, what the asker says it does, then its exact arguments. */
const entryText=(number:number,operation:OperationText)=>heading(`${number}. ⚙️ ${operation.title}`)+(operation.summary?'\n📝 '+operation.summary:'')+(operation.body?'\n'+operation.body:'');
/** A list card: how many changes and from which job, which card of how many, then each change exactly. */
function listText(line:Record<ApprovalText,string>,title:string,count:number,index:number,parts:number,long:number,items:string[]):string {
  const fill=(text:string,values:Record<string,string>)=>fillTemplate(text.replace(controls,''),values);
  return [fill(line.list,{count:String(count),title}),parts>1?fill(line.list_part,{part:String(index+1),parts:String(parts)}):null,
    line.list_note.replace(controls,''),...items.flatMap(item=>['',item]),...(long?['',fill(line.list_long,{count:String(long)})]:[])]
    .filter((value):value is string=>value!==null).join('\n');
}

/** A change as one entry of a list card with `room` left, or null when it would not fit one. */
const listEntry=(text:OperationText|null,room:number)=>{
  const shown=text?linked(entryText(999,text)):null;
  return shown&&shown.text.length+2<=room&&shown.links.length<=entityLimit?shown:null;
};
/** How an operation reads on a card, in the owner's words for its kind and with what the asker says it does,
 * or null when it is too long to review in Telegram. */
const operation=(action:{kind:string;arguments:Record<string,any>;summary?:string|null},line:Record<ApprovalText,string>)=>
  canonical(action.arguments).length>reviewLimit?null:operationText(action.kind,action.arguments,line,action.summary??null);
/** A change as a list card with `room` left shows it: with its summary while that fits, otherwise as it reads
 * without one, so a summary never sends a change to the Inbox. The same every time, so a decided card keeps its text. */
const listed=(action:{kind:string;arguments:Record<string,any>;summary?:string|null},line:Record<ApprovalText,string>,room:number)=>{
  const shown=operation(action,line);
  return shown?.summary&&!listEntry(shown,room)?operation({...action,summary:null},line):shown;
};

/** Administrative commands use original owner-DM evidence, never editable text.
 * Approve and Reject buttons on an exact pending action go to the owner's
 * private chat, where only the owner's press decides it. A message from one
 * group to another that its requester reviews gets its card in the group where
 * it was asked, where that person or the owner decides it. */
export class ActionCommandRepository {
  constructor(readonly access:SourceAccessRepository,readonly telegram:TelegramActionRepository,readonly tools:ControlledActionRepository,
    readonly call?:RuntimeCall,readonly jobs?:BackgroundJobRepository,readonly tasks?:TaskRepository,readonly answers?:PrivateAnswerRepository,
    readonly adds?:ChatAdds,readonly schedules?:ScheduleNotices,readonly because?:ActionBecause,readonly updates?:TaskUpdateCards){}
  /** Whose words asked for an action, quoted, for its card in the owner's private chat (ADR-0294); null for a run Nocheh
   *  started itself, such as a schedule's or a job's, whose card names it as where it was asked. */
  private async askedLine(kind:'telegram'|'controlled',id:string,line:Record<ApprovalText,string>):Promise<string|null> {
    try {
      const asked=this.because?(await this.because.describe(kind,id)).asked:null;
      const words=asked?.kind==='said'?labelName(asked.words,120):null;
      if(asked?.kind!=='said'||!words)return null;
      const name=asked.who==='member'?labelName(asked.name):null;
      return fillLine(asked.who==='owner'?line.asked_you:line.asked_member,{words:quotedName(words),name:name?quotedName(name):line.unnamed_member});
    }catch{return null;}
  }
  private async approval(input:Record<string,unknown>,timeout=15000) {
    if(!this.call)return null;
    try{return await this.call('telegram.approval',input,timeout);}catch{return null;}
  }
  /** A card, or its decision, for a chat or topic: sent where that chat is in Telegram now, so it follows a group Telegram
   *  upgraded; a chat the directory does not know gets nothing (ADR-0252). */
  private async post(space:string|null|undefined,input:Record<string,unknown>,timeout=15000) {
    const target=telegramAddress(space);
    return target?this.approval({...input,...target},timeout):null;
  }
  /** Where a live request was asked: its chat and its chat or topic (chat ids), its message and who sent it. The message
   *  is kept only while the chat is still where it was asked in Telegram, as a link or reply to it works only there.
   *  Null for background work, or a chat the directory does not know. */
  private async asked(source:any):Promise<{chat:string;space:string;message?:string;from?:string}|null> {
    if(source?.store!=='archive')return null;
    const original=await this.access.archive.verify(source);
    if(original.origin!=='live'||original.channel!=='telegram')return null;
    const row=(await this.access.stores.archive.query('SELECT payload FROM events WHERE id=$1',[source.id])).rows[0];
    let message:any=null;try{const payload=JSON.parse(row.payload.toString());message=payload.message??payload.edited_message;}catch{}
    const id=String(message?.message_id??''),topic=message?.is_topic_message===true?String(message.message_thread_id??''):'',from=String(message?.from?.id??'');
    const chat=telegramChat(String(original.scope));if(!chat)return null;
    const space=/^[1-9][0-9]{0,15}$/.test(topic)?telegramChat(String(original.scope),topic)??chat:chat,here=telegramAddress(chat)?.chat_id===String(original.scope);
    return {chat,space,...(here&&/^[1-9][0-9]{0,15}$/.test(id)?{message:id}:{}),...(/^[1-9][0-9]{0,15}$/.test(from)?{from}:{})};
  }
  /** A request asked in a chat app other than Telegram (a WhatsApp chat): whether the owner asked it. Cards and their
   *  buttons stay Telegram's (ADR-0331 point 7), so such a request's card is in the owner's private Telegram chat, never
   *  in the chat that asked, and the agent there must not say the buttons are in that chat. Null for anything else. */
  private async askedElsewhere(source:any):Promise<{owner:boolean}|null> {
    if(source?.store!=='archive')return null;
    const original=await this.access.archive.verify(source);
    if(original.origin!=='live'||original.channel==='telegram'||!isChatApp(original.channel)||!isChatMessage(original))return null;
    const row=(await this.access.stores.archive.query('SELECT payload FROM events WHERE id=$1',[source.id])).rows[0];
    let from='';try{const payload=JSON.parse(row.payload.toString()),message=payload.message??payload.edited_message;from=String(message?.from?.id??'');}catch{}
    return {owner:isOwnerIn(this.access.policy(),original.channel,from)};
  }
  /** The owner's card templates and texts from Settings › Instructions, or the defaults. */
  private async texts() {
    const prompts=await ownerPrompts(this.access.stores.control);
    return {card:prompts['telegram.approval_card']??approvalCard,action:prompts['telegram.approval_action']??approvalAction,
      task:prompts['telegram.approval_task']??approvalTask,line:approvalLines(prompts['telegram.approval_texts'])};
  }
  /** A group's name, public username, topic flag and latest message, from its captured messages under every Telegram id it
   *  has had, else the owner's last refresh, else its chat row and details; and its Telegram id now, for links (ADR-0252). */
  private async chat(chat:string):Promise<ChatFacts> {
    const external=telegramAddress(chat)?.chat_id??null,scopes=telegramScopes(chat);
    const facts:ChatFacts={title:null,username:null,forum:null,message:null,external};
    const rows=scopes.length?(await this.access.stores.archive.query(`SELECT payload FROM events WHERE scope=ANY($1::text[]) AND channel='telegram'
      AND kind IN ('telegram_update','telegram_delivered_message') ORDER BY received_at DESC LIMIT 50`,[scopes])).rows:[];
    for(const row of rows) {
      let message:any;try{const payload=JSON.parse(row.payload.toString());message=payload.message??payload.edited_message??payload;}catch{continue;}
      if(!scopes.includes(String(message?.chat?.id)))continue;
      facts.title??=clean(message.chat.title);facts.username??=clean(message.chat.username,32);
      if(typeof message.chat.is_forum==='boolean')facts.forum??=message.chat.is_forum;
      // A message links only into the chat it is in now.
      if(String(message.chat.id)===external&&/^[1-9][0-9]{0,15}$/.test(String(message.message_id)))facts.message??=String(message.message_id);
    }
    // Then the owner's last refresh, as before step 2b, then the chat row.
    const row=(await this.access.stores.control.query(`SELECT c.title,c.is_forum,d.username,
        CASE WHEN d.refreshed_state='available' THEN d.refreshed_title END AS refreshed_title,
        CASE WHEN d.refreshed_state='available' THEN d.refreshed_username END AS refreshed_username
      FROM chats c LEFT JOIN chat_details d ON d.chat_id=c.id WHERE c.id=$1`,[chat])).rows[0];
    facts.title??=clean(row?.refreshed_title)??clean(row?.title);facts.username??=clean(row?.refreshed_username,32)??clean(row?.username,32);
    if(typeof row?.is_forum==='boolean')facts.forum??=row.is_forum;
    return facts;
  }
  /** A topic's name from its creation or latest edit, else its topic row's: the name the owner gave it, or the one Telegram
   *  last showed. `topic` is its key. */
  private async topicName(chat:string,topic:string):Promise<string|null> {
    const scopes=telegramScopes(chat);
    const named=(await this.access.stores.archive.query(`SELECT name FROM (
        SELECT received_at,m ? 'forum_topic_edited' AS edited,coalesce(m#>>'{forum_topic_edited,name}',m#>>'{forum_topic_created,name}',
          CASE WHEN m#>>'{reply_to_message,message_id}'=$2 THEN m#>>'{reply_to_message,forum_topic_created,name}' END) AS name
        FROM (SELECT received_at,coalesce(p->'message',p->'edited_message',p) AS m FROM (
          SELECT received_at,convert_from(payload,'UTF8')::jsonb AS p FROM events WHERE scope=ANY($1::text[]) AND channel='telegram'
            AND kind IN ('telegram_update','telegram_delivered_message') AND pg_input_is_valid(convert_from(payload,'UTF8'),'jsonb')) e) messages
        WHERE m->>'message_thread_id'=$2) topics WHERE name IS NOT NULL ORDER BY edited DESC,received_at DESC LIMIT 1`,[scopes,topic])).rows[0]?.name;
    if(clean(named))return clean(named);
    const row=(await this.access.stores.control.query(`SELECT title FROM chats WHERE kind='topic' AND parent_id=$1 AND topic_key=$2`,[chat,topic])).rows[0];
    return clean(row?.title);
  }
  /** A chat's or topic's name (`space`, a chat id), linked to a message in it, and to its topic and the topic's name when
   *  there is one; a group Nocheh does not serve now says so after it (ADR-0254). */
  private async where(space:string,line:Record<ApprovalText,string>,mark:Mark,at:{message?:string|undefined;showTopic?:boolean}={}) {
    const chat=chatOf(space),key=chat!==space?topicKey(space):null;
    if(chat===ownerChat(this.access.policy()))return line.private_chat;
    const facts=await this.chat(chat),name=facts.title?`“${facts.title}”`:line.unnamed_group;
    // Decided by kind: the owner's chat is served, and a person's chat is never named here as a group.
    const off=chats().kind(chat)==='group'&&!chats().served(chat)?' '+line.not_served:'';
    const group=mark(name,telegramLink(facts.external,facts.username,at.message?[key,at.message]:[facts.message??key]));
    if(!at.showTopic)return group+off;
    const topic=key?await this.topicName(chat,key)??line.unnamed_topic:facts.forum?line.general_topic:null;
    if(!topic)return group+off;
    const label=mark(topic,key?telegramLink(facts.external,facts.username,[key]):null);
    return group+' '+(line.topic.includes('{topic}')?line.topic.replace('{topic}',()=>label):line.topic)+off;
  }
  /** People as a send card names them, by account: their private chat's title, else the name, else the @username Telegram
   *  last gave them, each as a label shows it; and their public username, for a link to them. */
  private async people(accounts:readonly string[],directory:ChatDirectory):Promise<Map<string,Person>> {
    const rows=accounts.length?(await this.access.stores.control.query(`SELECT a.id,a.display_name,a.username,d.username AS chat_username FROM chat_accounts a
      LEFT JOIN chats c ON c.account_id=a.id AND c.kind='private' LEFT JOIN chat_details d ON d.chat_id=c.id WHERE a.id=ANY($1::text[])`,[accounts])).rows:[];
    const found=new Map(rows.map(row=>[row.id as string,row]));
    const titles=new Map(directory.all().filter(chat=>chat.kind==='private'&&chat.account_id).map(chat=>[chat.account_id!,chat.title]));
    return new Map(accounts.map(id=>{
      const row=found.get(id),username=telegramUsername(row?.username)??telegramUsername(row?.chat_username);
      return [id,{name:labelName(titles.get(id))??labelName(row?.display_name)??(username?labelName('@'+username):null),username}];
    }));
  }
  /** What a send card reads once: the facts of every served group, the members who reach them and `account` (the
   *  person a send goes to), and the name keys of every served group, such member and the owner's chat. */
  private async sendNames(directory:ChatDirectory,account:string|null):Promise<SendNames> {
    const allowed=allowedAccounts(directory),keys:[string,string][]=[],named=new Map<string,string>();
    const groups=directory.all().filter(chat=>chat.kind==='group'&&directory.served(chat.id)).map(chat=>chat.id);
    const facts=new Map(await Promise.all(groups.map(async group=>[group,await this.chat(group)] as const)));
    const people=await this.people([...new Set([...allowed.keys(),...account?[account]:[]])],directory);
    for(const [group,found] of facts){const name=labelName(found.title);if(name!==null){keys.push(['group:'+group,nameKey(name)]);named.set(group,nameKey(name));}}
    for(const [id,person] of people)if(person.name!==null&&allowed.has(id))keys.push(['person:'+id,nameKey(person.name)]);
    const owner=labelName(directory.get(directory.ownerChat()??'')?.title);if(owner!==null)keys.push(['owner',nameKey(owner)]);
    return {allowed,facts,people,keys,groups:named};
  }
  /** The name of the project each of `groups` is assigned to, as a label shows it, by group; one with none is left out. */
  private async projectNames(groups:readonly string[]):Promise<Map<string,string>> {
    const rows=groups.length?(await this.access.stores.control.query(`SELECT a.space_id,p.name FROM project_assignments a JOIN projects p ON p.id=a.project_id
      WHERE a.space_id=ANY($1::text[]) AND a.mode='assigned'`,[groups])).rows:[];
    return new Map(rows.flatMap(row=>{const name=labelName(row.name);return name===null?[]:[[String(row.space_id),name] as const];}));
  }
  /**
   * A send's chat on its card (ADR-0254): the kind of chat in the owner's fixed words, and only a name someone chose, in
   * the quotes and isolates code adds, linked to its chat or bold. A member's private chat says which served group they
   * are a member in. A name that reads like another served group's, a member's or the owner's chat's gets
   * its chat's short id, the one the dashboard's chat list shows; a group on a card in the owner's private chat gets its
   * project instead, when that project tells it apart from every served group that reads alike. `compact` names a person
   * without their groups, for a card that is too long otherwise; a name that reads like another's keeps
   * its short id even so. A group or topic Nocheh does not serve now says so after it.
   */
  private async sendPlace(space:string,line:Record<ApprovalText,string>,mark:Mark,at:{ownerCard:boolean;compact:boolean},
    cache:{names?:Promise<SendNames>}):Promise<string> {
    const directory=await currentChats(),chat=directory.parentOf(space)??space,row=directory.get(chat);
    if(chat===ownerChat(this.access.policy())||directory.isOwner(chat))return line.private_chat;
    if(!row)return line.unknown_chat;
    const known=await (cache.names??=this.sendNames(directory,row.kind==='private'?row.account_id:null));
    const named=(label:string,url:string|null)=>url?mark(label,url):heading(label);
    const twin=(self:string,name:string)=>known.keys.some(([id,key])=>id!==self&&key===nameKey(name));
    const short=(label:string,id:string)=>fillLine(line.name_id,{name:label,id:chatShortId(id)});
    const facts=async(id:string)=>{let found=known.facts.get(id);if(!found){found=await this.chat(id);known.facts.set(id,found);}return found;};
    // A group, linked to its latest message or to `key`, its topic. One with no name always shows its short id.
    const group=async(id:string,key:string|null)=>{
      const found=await facts(id),name=labelName(found.title),url=telegramLink(found.external,found.username,[found.message??key]);
      if(name===null)return short(mark(line.unnamed_group,url),id);
      const label=named(quotedName(name),url);
      if(!twin('group:'+id,name))return fillLine(line.group_chat,{name:label});
      // A project's name stays in the owner's private chat: never on a card in a group. It tells this group apart only when
      // no other served group that reads alike is in a project of the same name; a person or the owner's chat reads apart by
      // its words. The served groups' projects are read once per card.
      const projects=at.ownerCard?await (known.projects??=this.projectNames([...new Set([...known.groups.keys(),id])])):null;
      const project=projects?.get(id)??null,alike=nameKey(name);
      const apart=project!==null&&[...known.groups].every(([other,otherKey])=>{
        const theirs=other===id||otherKey!==alike?undefined:projects!.get(other);return theirs===undefined||nameKey(theirs)!==nameKey(project);});
      return fillLine(line.group_chat,{name:apart?fillLine(line.name_project,{name:label,project:quotedName(project)}):short(label,id)});
    };
    if(row.kind==='private') {
      const account=row.account_id,person=account?known.people.get(account):undefined,name=person?person.name:labelName(row.title);
      const url=person?.username?telegramLink(null,person.username,[]):null;
      let label=name===null?fillLine(line.unnamed_person,{id:chatShortId(chat)}):named(quotedName(name),url);
      // The short id comes first, so a card too long for the groups still says which of two alike people it goes to.
      if(name!==null&&twin('person:'+account,name))label=short(label,chat);
      if(at.compact)return fillLine(line.person_chat_other,{name:label});
      // A settle after the owner paused or removed the member, or switched their groups off, names no group.
      const groups=account?known.allowed.get(account)??[]:[];
      if(!groups.length)return fillLine(line.person_chat_other,{name:label});
      const first=await group(groups[0]!,null);
      return groups.length===1?fillLine(line.person_chat,{name:label,group:first}):
        fillLine(line.person_chat_more,{name:label,group:first,count:String(groups.length-1)});
    }
    const key=chat!==space?directory.get(space)?.topic_key??null:null,found=await facts(chat);
    let label=await group(chat,key);
    const topicUrl=key?telegramLink(found.external,found.username,[key]):null,topicName=key?labelName(await this.topicName(chat,key)):null;
    const topic=key?topicName!==null?fillLine(line.topic_name,{name:named(quotedName(topicName),topicUrl)}):mark(line.unnamed_topic,topicUrl):
      found.forum?line.general_topic:null;
    // The owner's own wording of the topic line is kept, as on every card.
    if(topic!==null)label+=' '+(line.topic.includes('{topic}')?line.topic.replace('{topic}',()=>topic):line.topic);
    return directory.served(chat)?label:label+' '+line.not_served;
  }
  /** Where an action's card goes: the requester's own chat or topic, or the owner's private chat. */
  private async place(kind:ActionKind,id:string):Promise<{space:string;reviewer?:string}|null> {
    const reviewer=kind==='telegram'?await this.telegram.reviewer(id):null,owner=ownerChat(this.access.policy());
    if(!reviewer)return owner?{space:owner}:null;
    return {space:reviewer.space,reviewer:reviewer.user};
  }
  /** Where an action's card is: a send's chat or topic as offer() kept it (`posted`), so its decision settles there after its
   *  reviewer may no longer review it or its destination is no longer served (ADR-0254); otherwise where it would go now.
   *  `reviewed` says it is not the owner's private chat, so the card names no project and no "Asked in" line. */
  private async cardPlace(kind:ActionKind,id:string,posted?:string|null):Promise<{space:string;reviewed:boolean}|null> {
    if(posted)return {space:posted,reviewed:chatOf(posted)!==ownerChat(this.access.policy())};
    const place=await this.place(kind,id);return place&&{space:place.space,reviewed:!!place.reviewer};
  }
  /** The chat or topic a send's card was posted in, or null. */
  private async posted(id:string):Promise<string|null> {
    return (await this.access.stores.control.query('SELECT card_space FROM telegram_action_requests WHERE id=$1',[id])).rows[0]?.card_space??null;
  }
  /** A background job's run or a scheduled task that asked for an operation, by the job's name; a scheduled task with the
   *  chat it runs for, when `chat` names it. */
  private async work(source:any,line:Record<ApprovalText,string>,chat?:()=>Promise<string>):Promise<string|null> {
    const kind=(await this.access.stores.control.query('SELECT kind FROM content_operations WHERE id=$1',[source.id])).rows[0]?.kind;
    if(kind==='scheduled_trigger')return chat?fillTemplate(line.from_schedule_in,{chat:await chat()}):line.from_schedule;
    const title=kind==='background_run'&&this.jobs?clean(await this.jobs.runJob(source.id)):null;
    return title?fillTemplate(line.from_job,{title}):null;
  }
  /** The exact content to decide on, or null when it is too long to review in Telegram. `rules` says whether the card
   *  may offer its operation's chat rule buttons. A `decided` message's card has no buttons, so one that grew too long
   *  since it was sent is still given, and cut where it is posted. */
  private async card(kind:ActionKind,id:string,source:any,reviewed=false,decided=false):Promise<{text:string;links:Link[];fingerprint:string;state:string;code:string|null;started:boolean;resolution:string|null;line:Record<ApprovalText,string>;rules:boolean}|null> {
    const admin={admin:true,scope:null},texts=await this.texts(),urls:string[]=[];
    const line=Object.fromEntries(Object.entries(texts.line).map(([key,value])=>[key,value.replace(controls,'')])) as Record<ApprovalText,string>;
    const mark:Mark=(label,url)=>url?`\u0001${urls.push(url)-1}\u0002${label}\u0003`:label;
    // A chat rule covers everyone allowed where it was asked, so a card that offers one names that chat and its topic, and says
    // so above its buttons; not in the owner's private chat, where only the owner asks (ADR-0225).
    const row=kind==='controlled'?await this.tools.row(id):null,ruled=!!row&&!!ruleChoices(row);
    const space=String(row?.space_id??''),owner=ownerChat(this.access.policy()),shared=ruled&&chatOf(space)!==owner;
    // The card under a request in its own chat does not say where it was asked. One that offers a rule always names the chat
    // and topic it would cover, even for a request with no Telegram message to point to, such as a dashboard run for a group.
    const asked=reviewed?null:await this.asked(source);
    const origin=(asked&&asked.chat!==owner?await this.where(asked.space,line,mark,{message:asked.message,showTopic:shared}):
      source?.store==='control'?await this.work(source,line,shared?()=>this.where(space,line,mark,{showTopic:true}):undefined):null)??
      (shared?await this.where(space,line,mark,{showTopic:true}):null);
    // The words that asked, on a card in the owner's private chat for a request made elsewhere, so not the reply to them
    // (ADR-0294); they give way first on a long card.
    let quote=reviewed||!origin||kind!=='telegram'&&kind!=='controlled'?null:await this.askedLine(kind,id,line);
    if(kind==='telegram') {
      const action=await this.telegram.inspect(admin,id),before=urls.length,cache={};
      // The message shows its hidden characters written out, so the owner approves what will be sent (ADR-0254).
      const text=visible(String(action.arguments.text).replace(controls,''),true);
      const render=async(compact:boolean)=>{
        // Each try starts after the origin's links, so a shorter try leaves none of the longer one's behind.
        urls.length=before;
        const destination=await this.sendPlace(String(action.arguments.destination),line,mark,{ownerCard:!reviewed,compact},cache);
        return linked(fillTemplate(texts.card.replace(controls,''),{destination,origin,text,asked:quote}),urls);
      };
      // A card too long with a person's full line names the person without the groups they are allowed in (keeping the short id when their name reads like another's); one still too long waits in the Inbox.
      let card=await render(false);
      if(card.text.length>cardLimit-outcomeRoom&&quote){quote=null;card=await render(false);}
      if(card.text.length>cardLimit-outcomeRoom)card=await render(true);
      if(card.text.length>cardLimit-outcomeRoom&&!decided)return null;
      return {...card,fingerprint:action.fingerprint,state:action.state,code:action.error_code??null,started:true,resolution:action.resolution,line,rules:false};
    }
    const action=await this.tools.inspect(admin,id);
    const shown=operation(action,line);if(!shown)return null;
    // Room is kept for the line that says how it ended, and for the note above a chat rule's buttons. A summary never keeps
    // a card from Telegram: one that does not fit with it goes without it, before the note does.
    const warning=ruled&&ruleWarnings[ruleKind(row!)]?line[ruleWarnings[ruleKind(row!)]!]:'';
    // A sheet's rule covers only the person who asked, which its own note says, so it never gets the note for everyone (ADR-0332).
    const sheet=action.kind==='mcp'&&(action.arguments as {connection?:unknown}|undefined)?.connection==='sheets';
    const room=cardLimit-outcomeRoom,note=[warning,shared&&!(ruled&&ruleKind(row!)==='sheet')?line.rule_note:''].filter(Boolean).map(text=>'\n\n'+text).join('');
    let card=linked(operationCard(texts.action,shown,origin,quote),urls);
    if(card.text.length+note.length>room&&quote){quote=null;card=linked(operationCard(texts.action,shown,origin),urls);}
    if(card.text.length+note.length>room&&shown.summary) {
      const bare=operation({...action,summary:null},line);if(!bare)return null;
      const plain=linked(operationCard(texts.action,bare,origin,quote),urls);
      // The summary gives way to the note only when that makes room for it; a card the note cannot fit either way keeps its summary.
      if(card.text.length>room||plain.text.length+note.length<=room)card=plain;
    }
    if(card.text.length>room)return null;
    // A card the note does not fit offers no chat rule, so a rule is never offered without saying whom it covers.
    // The note goes last, so no entity before it moves.
    const noted=!!note&&card.text.length+note.length<=room;
    if(noted)card={...card,text:card.text+note};
    // A command "Do what I ask" left to its card says why, last and only where it fits: it never costs the summary or
    // a rule's note (ADR-0293).
    const outside=Array.isArray(row?.outside_reads)&&row.outside_reads.length?'\n\n'+(sheet?line.sheet_outside_note:line.outside_note):'';
    if(outside&&card.text.length+outside.length<=room)card={...card,text:card.text+outside};
    // One that names a saved secret says so (ADR-0519); its input shows only the placeholder.
    const secret=placeholdersIn(action.arguments).length?'\n\n'+line.secret_note:'';
    if(secret&&card.text.length+secret.length<=room)card={...card,text:card.text+secret};
    const code=action.error_code??(typeof action.result?.result?.error==='string'?action.result.result.error:null);
    // The executor runs only after its start is recorded, so an operation never started did not run.
    const started=!!(await this.tools.row(id)).started_at;
    return {...card,fingerprint:action.fingerprint,state:action.state,code,started,resolution:action.resolution,line,rules:ruled&&(!note||noted)};
  }
  private outcome(kind:ActionKind,state:string,line:Record<ApprovalText,string>,code:string|null=null,started=true,resolution:string|null=null) {
    if(state==='proposed')return null;
    // An unclear outcome the owner closed with their word (ADR-0218); a dismissed one stays unsure.
    if(state==='ambiguous'&&(resolution==='ran'||resolution==='not_run'))
      return kind==='telegram'?resolution==='ran'?line.marked_sent:line.marked_not_sent:resolution==='ran'?line.marked_ran:line.marked_not_run;
    const unsentSend=kind==='telegram'?notSent(line,state,code):null;if(unsentSend)return unsentSend;
    if(kind==='controlled') {
      const reason=why(line,code);
      if(state==='rejected'&&code||['failed','ambiguous'].includes(state)&&(!started||unsent.has(code??'')))return fillTemplate(line.not_run,{reason});
      if(state==='failed')return fillTemplate(line.failed_action,{reason});
      // A page read that started and got no answer closed itself.
      if(state==='ambiguous')return resolution==='read_closed'?line.read_closed:line.unsure;
    }
    if(state==='rejected')return kind==='telegram'?line.rejected:line.rejected_action;
    if(state==='cancelled')return line.cancelled;
    if(state==='done')return kind==='telegram'?line.sent:line.done;
    if(['failed','ambiguous'].includes(state))return line.failed;
    return kind==='telegram'?line.sending:line.approved;
  }
  /** Offer buttons on a new pending action to whoever reviews it; best
   * effort, the owner's Inbox always remains. */
  async offer<T extends Record<string,any>>(kind:ActionKind,result:T):Promise<T> {
    if(kind==='task')return this.offerTask(result);
    const policy=this.access.policy(),owner=ownerChat(policy);
    if(result?.state!=='proposed'||typeof result.id!=='string'||!this.call||!owner)return result;
    if(kind==='background')return this.offerJob(result);
    try {
      const table=kind==='telegram'?'telegram_action_requests':'controlled_actions',control=this.access.stores.control;
      const row=(await control.query(`SELECT * FROM ${table} WHERE id=$1`,[result.id])).rows[0];if(!row)return result;
      // Only an action that waits for the owner gets buttons: a deny rule
      // blocks it anyway, and a standing permission runs it without a decision.
      const effect:Effect=kind==='telegram'?{id:row.id,kind:'telegram.send',scope:row.scope,profile:row.profile,fingerprint:row.fingerprint}:this.tools.effect(row);
      if((await evaluate(control,effect)).outcome!=='ask'||kind==='controlled'&&(await this.tools.grants(row)).length)return result;
      // A running job's operations wait for its end, when the owner approves them on one card (ADR-0204).
      const job=kind==='controlled'&&row.job_id?(await control.query("SELECT * FROM background_jobs WHERE id=$1 AND state IN ('approved','running') AND changes IS NULL",[row.job_id])).rows[0]:null;
      if(job) {
        const {line}=await this.texts(),{room}=await this.listRoom(job,line);
        return {...result,message:!listEntry(listed(await this.tools.inspect({admin:true,scope:null},row.id),line,room),room)?
          'Kept with this job\'s other changes. It is too long for a Telegram card, so the owner reviews it in the dashboard Inbox when the job ends. Do not wait for it. Say in your report what you asked for.':
          'Kept with this job\'s other changes. When the job ends, the owner approves them together on one card. Do not wait for it. Say in your report what you asked for.'};
      }
      const place=await this.place(kind,result.id),card=place?await this.card(kind,result.id,row.source_reference,!!place.reviewer):null;
      if(place&&!card)return {...result,message:'This request is too long for a Telegram card. The owner can review and approve it in the dashboard Inbox.'};
      if(!place||!card||card.state!=='proposed')return result;
      // In the chat and topic where it was asked, the card answers the request itself.
      const asked=await this.asked(row.source_reference);
      const here=asked&&asked.space===place.space?asked.message??null:null;
      const choices:[ApprovalText,string][]=(kind==='controlled'&&card.rules&&ruleChoices(row))||[['approve','a'],['reject','d']];
      // A send's card keeps its chat before it is posted, so a post whose answer is lost still settles where it went; the
      // first one stays, as the gateway keeps only a card's first post.
      if(kind==='telegram')await control.query('UPDATE telegram_action_requests SET card_space=$2 WHERE id=$1 AND card_space IS NULL',[result.id,place.space]);
      const sent=await this.post(place.space,{kind:'card',...(here?{reply_to:here}:{}),id:result.id,
        text:card.text,links:card.links,buttons:choices.map(([label,choice])=>[card.line[label].slice(0,40),'n'+choice+result.id.slice(0,40)+card.fingerprint.slice(0,16)])});
      if(sent?.state!=='done')return result;
      // Only an operation answers later in the chat that asked, at most three times per asking message (ADR-0212); a message is simply sent.
      const follows=kind==='controlled'&&!!asked&&await followUpLeft(control,row.event_id),elsewhere=asked?null:await this.askedElsewhere(row.source_reference);
      return {...result,message:here?
        'A card with Approve and Reject buttons for this exact request was posted here as the reply to it. It names where the message goes and shows it exactly, so it is the whole answer: do not repeat or announce it; return [NO_REPLY] unless something else needs an answer.':
        place.reviewer?
        'This exact message for the other group was posted here with Approve and Reject buttons for the person who asked; nothing is sent until they press Approve. Say only, briefly, that they can check and approve it; do not repeat the draft.':
        // The owner asking in a group is told where their card is, not that someone else was asked.
        asked&&asked.chat!==owner&&asked.from===policy.owner_id?follows?
        'The person who asked is the owner, so the decision is theirs: Approve and Reject buttons for this exact request were sent to them in their private chat with you. In this chat answer them as "you", briefly: their card is waiting in their private chat, and the answer will follow here. Do not say it waits for the owner or anyone else; do not show the draft or details.':
        'The person who asked is the owner, so the decision is theirs: Approve and Reject buttons for this exact request were sent to them in their private chat with you. In this chat answer them as "you", briefly: their card is waiting in their private chat. Do not say it waits for the owner or anyone else; do not show the draft or details.':
        asked&&asked.chat!==owner?follows?
        'The owner was asked privately, with Approve and Reject buttons, to approve this exact request. In this chat say only, briefly, that you asked the owner and that the answer will follow here; do not show the draft or details.':
        'The owner was asked privately, with Approve and Reject buttons, to approve this exact request. In this chat say only, briefly, that you asked the owner; do not show the draft or details.':
        // Asked in another app's chat: the card went to the owner's private Telegram chat, not to the chat that asked.
        elsewhere?elsewhere.owner?
        'The person who asked is the owner, so the decision is theirs: Approve and Reject buttons for this exact request were sent to them in their private Telegram chat with you, not in this chat. Answer them as "you", briefly: their card is waiting in Telegram. Do not show the draft or details.':
        'The owner was asked privately, in their Telegram chat, with Approve and Reject buttons, to approve this exact request. In this chat say only, briefly, that you asked the owner; do not show the draft or details.':
        // A job's run or a scheduled task runs on without a chat to wait in.
        row.source_reference?.store==='control'?
        'The owner was sent Approve and Reject buttons for this exact request in their private chat. It runs only if they approve, maybe after you finish. Do not wait for it. Say in your answer what you asked for.':
        'Approve and Reject buttons for this exact request were sent to you in this chat. It waits for your decision; it can also be reviewed in the dashboard Inbox.'+
        (follows?' Once it has run, its answer follows here as a reply.':'')};
    }catch(error){if(error instanceof HttpError)return result;throw error;}
  }
  /**
   * A task card: what changes in which project's list, every group and topic of that project by name, since each of
   * them sees the whole list whatever group a task is labelled with, and that chats added later see it too; what stays
   * private, then exactly what those chats will see, with each task that moves in under it. Null when it does not fit
   * one Telegram card (ADR-0243, ADR-0276).
   */
  private async taskCard(id:string) {
    const texts=await this.texts(),urls:string[]=[],owner={admin:true,scope:null};
    const line=Object.fromEntries(Object.entries(texts.line).map(([key,value])=>[key,value.replace(controls,'')])) as Record<ApprovalText,string>;
    const mark:Mark=(label,url)=>url?`\u0001${urls.push(url)-1}\u0002${label}\u0003`:label;
    // A group or topic among the task's fields is named in plain words, as every field's value is.
    const space=async(chat:string)=>{const group=chatOf(chat),topic=group!==chat?topicKey(chat):null,facts=await this.chat(group),name=facts.title??line.unnamed_group;
      return topic?`${name} › ${await this.topicName(group,topic)??line.unnamed_topic}`:name;};
    const request=await this.tasks!.request(owner,id,space);
    const places=[];for(const chat of request.chats)places.push(await this.where(chat,line,mark,{showTopic:true}));
    const project=`“${(request.project??'').replace(controls,'')}”`,slot='\u0001\u0003';
    // A task's group is only its label, so chats added to the project later see it too (ADR-0276).
    const filled=fillTemplate(texts.task.replace(controls,''),{change:fillTemplate(line[`task_${request.change}`],{project,count:String(request.subtasks)}),
      chats:(places.length?places.join(', '):line.task_no_chats)+'. '+line.task_later,private:request.private?line[`task_private_${request.private}`]:null,fields:slot});
    const card=linked(filled.replaceAll(slot,()=>fields(request.fields)),urls);
    if(card.text.length>cardLimit-outcomeRoom||card.links.length>entityLimit)return null;
    return {...card,line,state:request.state,fingerprint:request.fingerprint,source:request.source_reference,change:request.change};
  }
  /** Approve and Reject buttons on a held task change, in the owner's private chat; there, the reply to the request. */
  private async offerTask<T extends Record<string,any>>(result:T):Promise<T> {
    const owner=ownerChat(this.access.policy()),id=result?.request_id;
    if(result?.state!=='proposed'||typeof id!=='string'||!this.tasks)return result;
    try {
      const card=await this.taskCard(id);
      if(!card){await this.tasks.refuse({admin:true,scope:null},id);return {...result,state:'refused',error:'task_card_too_long',
        note:'Nothing changed: this change is too long to show exactly on a Telegram card. Tell the owner they can make it in the dashboard\'s Tasks page.'};}
      const unsent={...result,message:'The card for this change could not be posted, so nothing changed. If no card shows up, the owner can make it in the dashboard\'s Tasks page.'};
      if(card.state!=='proposed')return result;
      if(!owner||!this.call)return unsent;
      const asked=await this.asked(card.source),here=asked&&asked.chat===owner?asked.message??null:null;
      const sent=await this.post(owner,{kind:'card',...(here?{reply_to:here}:{}),id,text:card.text,links:card.links,
        buttons:[[card.line.approve.slice(0,40),'na'+id.slice(0,40)+card.fingerprint.slice(0,16)],[card.line.reject.slice(0,40),'nd'+id.slice(0,40)+card.fingerprint.slice(0,16)]]});
      if(sent?.state!=='done')return unsent;
      return {...result,message:here?
        'A card with Approve and Reject buttons for this exact change was posted here as the reply to it. It names the project\'s list, every chat that sees that list and what stays private, and shows the change exactly, so it is the whole answer: do not repeat or announce it; return [NO_REPLY] unless something else needs an answer. Nothing changes until the owner approves.':
        'Approve and Reject buttons for this exact change were sent to the owner\'s private Telegram chat, on a card that names the chats that will see it. Nothing changes until the owner approves; say so briefly.'};
    }catch(error){if(error instanceof HttpError)return result;throw error;}
  }
  /** A decided task card keeps its text and says how it ended. */
  private async settleTask(id:string,seen?:Seen) {
    const owner=ownerChat(this.access.policy());if(!owner||!this.tasks)return;
    const card=await this.taskCard(id);if(!card)return;
    const outcome=card.state==='done'?(card.change==='scan'?card.line.task_scan_started:card.line.task_done):card.state==='rejected'?card.line.task_rejected:card.state==='changed'?card.line.task_changed:null;
    if(outcome)await this.post(owner,{kind:'settle',id,text:`${card.text}\n\n${outcome}`,links:card.links,...seenIn(seen,owner)});
  }
  /** Where a job's card goes: the chat and topic where it was asked, or the owner's private chat when the owner approves a
   * member's job or any machine job; there it answers the request when it was asked there. */
  private async jobPlace(row:any):Promise<{space:string;here:string|null}> {
    const owner=ownerChat(this.access.policy())!;
    if(row.approver==='owner'){const asked=row.requester?null:await this.asked(row.source_reference);return {space:owner,here:asked&&asked.chat===owner?asked.message??null:null};}
    // A chat in an app with no cards yet (a WhatsApp group, ADR-0331 point 7) cannot hold one: the owner, who may always
    // decide, gets it in their private chat instead of it being lost.
    if(!telegramAddress(String(row.space_id)))return {space:owner,here:null};
    const space=String(row.space_id),asked=await this.asked(row.source_reference);
    return {space,here:asked&&asked.space===space?asked.message??null:null};
  }
  /** Where a job was asked, for its card in another chat: a member's or a machine job's card in the owner's private chat
   *  says which group and topic, in plain text, as an operation's card does. Null when the card is in that chat. */
  private async jobOrigin(id:string):Promise<string|null> {
    // The job's chat or topic is a chat id: its group comes from the chat directory, never from the id (ADR-0252).
    const row=await this.jobs!.row(id),space=String(row.space_id),chat=chatOf(space);
    if(chat===ownerChat(this.access.policy())||chatOf((await this.jobPlace(row)).space)===chat)return null;
    const {line}=await this.texts(),asked=await this.asked(row.source_reference);
    const words=Object.fromEntries(Object.entries(line).map(([key,value])=>[key,value.replace(controls,'')])) as Record<ApprovalText,string>;
    return this.where(space,words,label=>label,{message:asked?.message,showTopic:true});
  }
  /** Approve and Reject buttons on a proposed background job, for whoever approves it. */
  private async offerJob<T extends Record<string,any>>(result:T):Promise<T> {
    if(!this.jobs)return result;
    try {
      const card=await this.jobs.card(result.id,await this.jobOrigin(result.id)),{line}=await this.texts();
      if(card.state!=='proposed')return result;
      const place=await this.jobPlace(card.row);
      const sent=await this.post(place.space,{kind:'card',...(place.here?{reply_to:place.here}:{}),id:result.id,
        text:card.text,links:[],buttons:[[line.approve.slice(0,40),'na'+result.id.slice(0,40)+card.fingerprint.slice(0,16)],[line.reject.slice(0,40),'nd'+result.id.slice(0,40)+card.fingerprint.slice(0,16)]]});
      if(sent?.state!=='done')return result;
      // A Remove that withdrew the job while its card was being posted settled a card that did not exist yet.
      if((await this.jobs.card(result.id)).state!=='proposed')await this.settle('background',result.id);
      const asked=card.row.approver==='owner'&&!card.row.requester?await this.asked(card.row.source_reference):null;
      // Asked in another app's chat: the card is in the owner's private Telegram chat, whoever approves it.
      const elsewhere=place.space===ownerChat(this.access.policy())&&!await this.asked(card.row.source_reference)?await this.askedElsewhere(card.row.source_reference):null;
      if(elsewhere)return {...result,message:elsewhere.owner?
        'The person who asked is the owner, so the decision is theirs: a card with Approve and Reject buttons for this job was sent to them in their private Telegram chat with you, not in this chat. Answer them as "you", briefly: their card is waiting in Telegram. Do not show the plan, the machine or details.':
        'The owner was asked privately, in their Telegram chat, with Approve and Reject buttons, to approve this job. Say so briefly with the estimate; nothing runs until the owner approves.'};
      return {...result,message:card.row.approver==='owner'&&card.row.requester?
        'The owner was asked privately, with Approve and Reject buttons, to approve this job, because its cost is over what a member may start or cannot be measured. Say so briefly with the estimate; nothing runs until the owner approves.':
        // The owner asking in a group is told where their card is, as for an operation they asked for there.
        asked&&asked.chat!==ownerChat(this.access.policy())?
        'The person who asked is the owner, so the decision is theirs: a card with Approve and Reject buttons for this job was sent to them in their private chat with you. In this chat answer them as "you", briefly: their card is waiting in their private chat; the report goes there too, and a short line follows here when it is done. Do not say it waits for the owner or anyone else; do not show the plan, the machine or details.':
        'A card with Approve and Reject buttons for this job was posted here as the reply to the request. It shows the job, its size, time and cost, so say at most one short sentence; nothing runs until it is approved.'};
    }catch(error){if(error instanceof HttpError)return result;throw error;}
  }
  /** A decided job's card keeps its text and shows where the job is: Stop while it waits or runs, no button once it
   *  stops or ends. A job that ended at a limit says a short note is in the chat. */
  private async settleJob(id:string,seen?:Seen) {
    if(!this.jobs)return;
    const card=await this.jobs.card(id,await this.jobOrigin(id)),place=await this.jobPlace(card.row),row=card.row,{line}=await this.texts();
    const state=row.error_code==='job_repo_removed'?'repo_removed':row.error_code==='job_machine_off'?'machine_off':
      row.error_code==='job_machine_admin_changed'&&row.state==='stopped'?'machine_admin_changed':row.cancel_requested&&!closedStates.has(row.state)?'stopping':row.cancel_requested&&row.state!=='done'?'stopped':
      row.state==='done'&&row.ended?'limited':row.state;
    // A card in another chat than the one the job reports to does not say the report comes here. A job on the owner's machine
    // reports to the owner's private chat, wherever it was asked (ADR-0244).
    const away=(row.machine?ownerChat(this.access.policy()):chatOf(String(row.space_id)))!==chatOf(place.space);
    // A job a member approved while member jobs are paused waits to start, which its card says (ADR-0251).
    const outcome=state==='approved'&&card.paused?card.lines.paused:state==='approved'&&card.waiting?card.lines.queued:['approved','running','reporting'].includes(state)?card.lines[away?'running_elsewhere':'running']:card.lines[state];
    const buttons=['approved','running','reporting'].includes(state)?[[line.stop.slice(0,40),'ns'+id.slice(0,40)+card.fingerprint.slice(0,16)]]:null;
    // A machine job's start-up files, once checked after it ended (machine jobs' start-up files).
    const files=closedStates.has(row.state)?filesLine(row,card.lines):null;
    if(outcome)await this.post(place.space,{kind:'settle',id,text:`${card.text}\n\n${outcome}${files?'\n'+files:''}`,links:[],...(buttons?{buttons}:{}),...seenIn(seen,place.space)});
    if(['done','failed','limited'].includes(state)&&!row.cancel_requested)await this.offerList(row);
  }
  /** The changes a job left waiting, on as few cards as Telegram allows; each card is decided as a whole.
   * The split is frozen once, before any card is sent, so a card's text and buttons never change. */
  private async offerList(job:any) {
    const owner=ownerChat(this.access.policy()),control=this.access.stores.control;
    if(!owner||job.changes)return;
    const rows=(await control.query("SELECT * FROM controlled_actions WHERE job_id=$1 AND state='proposed' ORDER BY created_at,id",[job.id])).rows;
    const {line}=await this.texts(),{title,room}=await this.listRoom(job,line),cards:ListCard[]=[];
    let entries:[string,string][]=[],used=0,marks=0,long=0;
    const close=()=>{if(!entries.length)return;const id=digest(canonical(['action-list-v1',job.id,cards.length]));
      cards.push({id,fingerprint:digest(canonical(['action-list-v1',id,entries])),members:entries});entries=[];used=0;marks=0;};
    for(const row of rows) {
      if((await evaluate(control,this.tools.effect(row))).outcome!=='ask'||(await this.tools.grants(row)).length)continue;
      const action=await this.tools.inspect({admin:true,scope:null},row.id).catch(error=>{if(error instanceof HttpError)return null;throw error;});
      // A card holds what fits Telegram's length and its number of entities.
      const shown=listEntry(action&&'arguments' in action?listed(action,line,room):null,room);
      if(!shown){long++;continue;}
      const size=shown.text.length+2,count=shown.links.length;
      if(used+size>room||marks+count>entityLimit)close();
      entries.push([row.id,action!.fingerprint]);used+=size;marks+=count;
    }
    close();
    if(long&&cards.length)cards.at(-1)!.long=long;
    const saved=await control.query('UPDATE background_jobs SET changes=$2 WHERE id=$1 AND changes IS NULL RETURNING id',[job.id,JSON.stringify(cards)]);
    if(!saved.rowCount)return;
    // Nothing fits a card: the owner is still told where the job's changes wait.
    const target=telegramAddress(owner);
    if(long&&!cards.length&&target)try{await this.call!('telegram.notice',{id:digest(canonical(['action-list-inbox-v1',job.id])),...target,
      text:fillTemplate(line.list_inbox.replace(controls,''),{count:String(long),title})},30000);}catch{}
    for(const [index,card] of cards.entries()) {
      const shown=linked(listText(line,title,card.members.length,index,cards.length,card.long??0,await this.entries(card,line,room)));
      await this.post(owner,{kind:'card',id:card.id,text:shown.text,links:shown.links,
        buttons:[[line.approve.slice(0,40),'na'+card.id.slice(0,40)+card.fingerprint.slice(0,16)],[line.reject.slice(0,40),'nd'+card.id.slice(0,40)+card.fingerprint.slice(0,16)]]});
    }
  }
  /** A job's title, and the room for its changes on a list card: what is left after the card's own lines at
   * their longest, so every card fits whatever its place. */
  private async listRoom(job:any,line:Record<ApprovalText,string>) {
    const title=clean((await this.jobs!.proposal(job)).title)??'';
    return {title,room:cardLimit-outcomeRoom-listText(line,title,999,98,99,999,[]).length};
  }
  /** A list card's changes, read again from its members, so a decided card shows what it showed before. */
  private async entries(card:ListCard,line:Record<ApprovalText,string>,room:number):Promise<string[]> {
    const items=[];
    for(const [number,[id]] of card.members.entries()) {
      const action=await this.tools.inspect({admin:true,scope:null},id).catch(error=>{if(error instanceof HttpError)return null;throw error;});
      items.push(entryText(number+1,(action&&'arguments' in action?listed(action,line,room):null)??{title:action?.kind??'',summary:null,body:''}));
    }
    return items;
  }
  /** The job and card a list card's ID names, or the card that lists an operation. */
  private async listCard(by:{card?:string;member?:string}):Promise<{job:any;card:ListCard;index:number}|null> {
    const rows=(await this.access.stores.control.query(by.card?`SELECT j.* FROM background_jobs j WHERE j.changes @> jsonb_build_array(jsonb_build_object('id',$1::text))`:
      `SELECT j.* FROM background_jobs j JOIN controlled_actions a ON a.job_id=j.id WHERE a.id=$1 AND j.changes IS NOT NULL`,[by.card??by.member])).rows;
    for(const job of rows)for(const [index,card] of (job.changes as ListCard[]).entries())
      if(card.id===by.card||card.members.some(([id])=>id===by.member))return {job,card,index};
    return null;
  }
  /** A decided list card keeps its text and says how its changes ended. */
  private async settleList(id:string,seen?:Seen) {
    const found=await this.listCard({card:id}),owner=ownerChat(this.access.policy());if(!found||!owner)return;
    const {line}=await this.texts(),states=(await this.access.stores.control.query('SELECT id,state,error_code,resolution FROM controlled_actions WHERE id=ANY($1)',
      [found.card.members.map(([member])=>member)])).rows;
    if(states.some(row=>row.state==='proposed'))return;
    // An unclear change the owner said ran counts as done, as it does in Health (ADR-0218).
    const count=String(found.card.members.length),done=states.filter(row=>row.state==='done'||row.state==='ambiguous'&&row.resolution==='ran').length;
    // Every change ended without running: the owner rejected it, or what it used changed since.
    const unrun=states.every(row=>row.state==='rejected'),code=states.find(row=>row.error_code)?.error_code;
    const outcome=unrun&&states.some(row=>!row.error_code)?line.rejected_action:
      unrun?fillTemplate(line.not_run,{reason:line[code&&Object.hasOwn(reasons,code)?reasons[code]!:'reason_other']}):
      states.some(row=>['approved','running'].includes(row.state))?line.approved:
      done===states.length?fillTemplate(line.list_done,{count}):fillTemplate(line.list_some,{done:String(done),count});
    const cards=found.job.changes as ListCard[],{title,room}=await this.listRoom(found.job,line);
    const shown=linked(listText(line,title,found.card.members.length,found.index,cards.length,found.card.long??0,await this.entries(found.card,line,room)));
    // Texts edited since the card was sent can make it longer; a decided card has no buttons, so its end may be cut.
    const kept=cut(shown,cardLimit-outcome.length-3);
    await this.post(owner,{kind:'settle',id,text:`${kept.text}\n\n${outcome}`,links:kept.links,...seenIn(seen,owner)});
  }
  /** Show the decision on a card and remove its buttons; best effort. Edits of one card run one after
   * another and each reads the state when it starts, so the last edit shows the latest state. */
  async settle(kind:ActionKind,id:string,seen?:Seen) {
    const key=kind+':'+id,run=(editing.get(key)??Promise.resolve()).then(()=>this.edit(kind,id,seen)),tail=run.catch(()=>{});
    editing.set(key,tail);
    try{await run;}finally{if(editing.get(key)===tail)editing.delete(key);}
  }
  private async edit(kind:ActionKind,id:string,seen?:Seen) {
    try {
      if(kind==='background')return await this.settleJob(id,seen);
      if(kind==='list')return await this.settleList(id,seen);
      if(kind==='task')return await this.settleTask(id,seen);
      // An operation on a list card shows on that card.
      const listed=kind==='controlled'?await this.listCard({member:id}):null;
      if(listed)return await this.settle('list',listed.card.id);
      const table=kind==='telegram'?'telegram_action_requests':'controlled_actions';
      const row=(await this.access.stores.control.query(`SELECT source_reference${kind==='telegram'?',card_space':''} FROM ${table} WHERE id=$1`,[id])).rows[0];
      const place=row?await this.cardPlace(kind,id,row.card_space):null,card=place?await this.card(kind,id,row.source_reference,place.reviewed,true):null,outcome=card?this.outcome(kind,card.state,card.line,card.code,card.started,card.resolution):null;
      // Names and texts changed since the card was sent can make it longer; a decided card has no buttons, so its end may be cut.
      const kept=card&&outcome?cut(card,cardLimit-outcome.length-3):null;
      if(place&&kept&&outcome)await this.post(place.space,{kind:'settle',id,text:`${kept.text}\n\n${outcome}`,links:kept.links,...seenIn(seen,place.space)});
    }catch(error){if(!(error instanceof HttpError))throw error;}
  }
  /** A button press: true when it was an approval button, whatever its outcome. */
  async callback(source:SourceReference):Promise<boolean> {
    const original=await this.access.archive.verify(source);
    if(original.kind!=='telegram_update'||original.origin!=='live')return false;
    const row=(await this.access.stores.archive.query('SELECT payload FROM events WHERE id=$1',[source.id])).rows[0];
    const query=row?JSON.parse(row.payload.toString()).callback_query:null,data=typeof query?.data==='string'?query.data.match(buttonData):null;
    if(query?.data===retryButton&&typeof query.id==='string')return this.retryPressed(query);
    if((query?.data===memberPause||query?.data===memberResume)&&typeof query.id==='string')return this.memberJobsPressed(query,query.data===memberPause);
    const added=typeof query?.data==='string'?chatAddButton.exec(query.data):null;
    if(added&&typeof query.id==='string')return this.chatAddPressed(query,added[1] as ChatAddChoice,added[2]!,source);
    const schedule=typeof query?.data==='string'?scheduleButton.exec(query.data):null;
    if(schedule&&typeof query.id==='string')return this.schedulePressed(query,schedule[1] as ScheduleChoice,schedule[2]!,schedule[3]!,source);
    const update=typeof query?.data==='string'?updateButton.exec(query.data):null;
    if(update&&typeof query.id==='string')return this.updatePressed(query,update[1] as 'a'|'d',update[2]!,source);
    const privately=typeof query?.data==='string'?answerButton.exec(query.data):null;
    if(privately&&typeof query.id==='string')return this.answerPressed(privately[1]!,query,source);
    if(!data||typeof query.id!=='string')return false;
    const chat=String(query.message?.chat?.id??''),policy=this.access.policy(),{line}=await this.texts();
    const answer=(text:string)=>this.approval({kind:'answer',chat_id:chat,callback_query_id:query.id,text:text.slice(0,200)},10000);
    const found=(await this.access.stores.control.query(`SELECT 'telegram' AS kind,id,fingerprint FROM telegram_action_requests WHERE left(id,40)=$1
      UNION ALL SELECT 'controlled',id,fingerprint FROM controlled_actions WHERE left(id,40)=$1
      UNION ALL SELECT 'background',id,fingerprint FROM background_jobs WHERE left(id,40)=$1
      UNION ALL SELECT 'list',c->>'id',c->>'fingerprint' FROM background_jobs j CROSS JOIN LATERAL jsonb_array_elements(j.changes) c
        WHERE j.changes IS NOT NULL AND left(c->>'id',40)=$1
      UNION ALL SELECT 'task',id,fingerprint FROM owner_task_requests WHERE left(id,40)=$1`,[data[2]])).rows;
    const action=found.length===1&&found[0].fingerprint.startsWith(data[3])?found[0]:null,presser=String(query.from?.id??'');
    // Telegram fills in the pressed message; only one that carries this very button names this card's message.
    const carries=(query.message?.reply_markup?.inline_keyboard??[]).flat().some((button:any)=>button?.callback_data===query.data);
    // The pressed message's chat, as a chat id: Telegram names it by its id there now (ADR-0252).
    const home=telegramChat(chat),message=String(query.message?.message_id??''),seen:Seen=carries&&home&&/^[1-9]\d{0,15}$/.test(message)?{chat:home,message}:undefined;
    // Allow here and Always allow are only an operation's buttons, and only the owner's (ADR-0214).
    if(['c','w'].includes(data[1]!)&&action&&action.kind!=='controlled'){await answer(line.changed);return true;}
    if(action?.kind==='background'&&this.jobs)return data[1]==='s'?this.stopPressed(action,presser,chat,query.id,seen):this.jobPressed(action,data[1]==='a',presser,chat,query.id,source,seen);
    // Stop is only a job's button; it never decides anything else.
    if(data[1]==='s'){await answer(line.changed);return true;}
    if(action?.kind==='list'&&presser===policy.owner_id)return this.listPressed(action.id,data[1]==='a',chat,query.id,source,seen);
    const reviewer=action?.kind==='telegram'?(await this.telegram.reviewer(action.id))?.user:undefined;
    // The owner decides any card; the person who asked decides only their own card in their group, where it was posted, and
    // only while they may review it now.
    const reviewing=async()=>{const place=await this.cardPlace('telegram',action!.id,await this.posted(action!.id));return !!home&&!!place&&home===chatOf(place.space);};
    if(!policy.owner_id||presser!==policy.owner_id&&!(reviewer&&presser===reviewer&&await reviewing())){
      await answer(reviewer?line.only_requester:line.only_owner);return true;}
    if(!action){await answer(line.changed);return true;}
    const kind=action.kind as ActionKind,decision=data[1]==='d'?'deny':'approve',owner={admin:true,scope:null};
    const allow=data[1]==='c'?'here':data[1]==='w'?'always':undefined;
    const body={id:action.id,fingerprint:action.fingerprint,decision,operation_id:'telegram-button:'+source.id,...(allow?{allow}:{})};
    let reply:string;
    try {
      if(kind==='task') {
        // Only the owner decides a task card; its change is made as the owner's own, from their private chat (ADR-0243).
        if(!this.tasks){await answer(line.changed);return true;}
        const result=await this.tasks.decide(owner,body);
        reply=result.state==='rejected'?line.task_rejected:result.state==='changed'?line.task_changed:result.scan?line.task_scan_started:line.task_done;
      }
      else {
        const result=kind==='telegram'?await this.telegram.decide(owner,body,source):await this.tools.decide(owner,body,source);
        // An approval of a send to a chat Nocheh no longer serves closes it unsent, and the press says why (ADR-0254).
        const unsent=kind==='telegram'&&['cancelled','rejected'].includes(result.state)?await this.unsentSend(result.id,line):null;
        reply=unsent??(result.state==='rejected'?(kind==='telegram'?line.rejected:line.rejected_action):kind==='telegram'&&result.state==='cancelled'?line.cancelled:
          allow&&sheetsRule((await this.tools.row(action.id)).match_key)?(allow==='here'?line.sheet_allowed_here:line.sheet_allowed_always):
          allow==='here'?line.allowed_here:allow?line.allowed_always:line.approved);
      }
    }catch(error) {
      if(!(error instanceof HttpError)||![400,403,404,409].includes(error.status))throw error;
      reply=kind==='controlled'&&outdated.has(error.code)?fillTemplate(line.not_run,{reason:line.reason_changed}):
        kind==='telegram'&&decision==='approve'&&outdatedSend.has(error.code)?fillTemplate(line.not_sent,{reason:line.reason_changed}):line.decided;
    }
    await answer(reply);await this.settle(kind,action.id,seen);return true;
  }
  /** How a decided send reads in the answer to a press or to /approve when it ended without being sent, or null. */
  private async unsentSend(id:string,line:Record<ApprovalText,string>):Promise<string|null> {
    const row=(await this.access.stores.control.query('SELECT state,error_code FROM telegram_action_requests WHERE id=$1',[id])).rows[0];
    return row?notSent(line,row.state,row.error_code):null;
  }
  /** Approve or Reject on a list card: the owner decides each change on it, exactly as it was shown. */
  private async listPressed(id:string,approve:boolean,chat:string,query:string,source:SourceReference,seen?:Seen):Promise<boolean> {
    const {line}=await this.texts(),answer=(text:string)=>this.approval({kind:'answer',chat_id:chat,callback_query_id:query,text:text.slice(0,200)},10000);
    const found=await this.listCard({card:id});if(!found){await answer(line.changed);return true;}
    // A change decided since, in the Inbox or by an earlier press, keeps that decision; the revision makes a
    // decision that lands meanwhile win too.
    const rows=new Map((await this.access.stores.control.query('SELECT id,state,revision FROM controlled_actions WHERE id=ANY($1)',
      [found.card.members.map(([member])=>member)])).rows.map(row=>[row.id,row]));
    let decided=0;
    for(const [member,fingerprint] of found.card.members) {
      const row=rows.get(member);if(row?.state!=='proposed')continue;
      try {
        await this.tools.decide({admin:true,scope:null},{id:member,fingerprint,decision:approve?'approve':'deny',expected_revision:row.revision,
          operation_id:'telegram-button:'+source.id+':'+member},source);decided++;
      }catch(error){if(!(error instanceof HttpError)||![400,403,404,409].includes(error.status))throw error;}
    }
    const count=String(found.card.members.length);
    await answer(!decided?line.decided:decided<found.card.members.length?fillTemplate(approve?line.list_partly:line.list_partly_rejected,{done:String(decided),count}):
      approve?line.approved:line.rejected_action);
    await this.settle('list',id,seen);return true;
  }
  /** Approve or Reject on a job's card: the owner, or the person who asked on their own job's card. */
  private async jobPressed(action:{id:string;fingerprint:string},approve:boolean,presser:string,chat:string,query:string,source:SourceReference,seen?:Seen):Promise<boolean> {
    const {line}=await this.texts(),answer=(text:string)=>this.approval({kind:'answer',chat_id:chat,callback_query_id:query,text:text.slice(0,200)},10000);
    if(!await this.jobs!.presser(action.id,presser,telegramChat(chat)??'')){await answer(presser===this.access.policy().owner_id?line.only_owner:line.only_requester);return true;}
    let reply:string;
    try {
      const result=await this.jobs!.decide(presser,{id:action.id,fingerprint:action.fingerprint,decision:approve?'approve':'deny'},source);
      reply=result.state==='rejected'?line.rejected_action:line.approved;
    }catch(error) {
      if(!(error instanceof HttpError)||![400,403,404,409].includes(error.status))throw error;
      reply=line.decided;
    }
    await answer(reply);await this.settle('background',action.id,seen);return true;
  }
  /** Stop on a running job's card: the owner, or the person who asked on their own job's card, stops it as the tool's
   *  stop does. Its card then says it is stopping and loses the button. */
  private async stopPressed(action:{id:string;fingerprint:string},presser:string,chat:string,query:string,seen?:Seen):Promise<boolean> {
    const {line}=await this.texts(),answer=(text:string)=>this.approval({kind:'answer',chat_id:chat,callback_query_id:query,text:text.slice(0,200)},10000);
    if(!await this.jobs!.presser(action.id,presser,telegramChat(chat)??'')){await answer(line.only_stop);return true;}
    let reply:string;
    try{await this.jobs!.halt(action.id);reply=line.stopping_job;}
    catch(error) {
      if(!(error instanceof HttpError)||![400,403,404,409].includes(error.status))throw error;
      reply=line.job_ended;
    }
    await answer(reply);await this.settle('background',action.id,seen);return true;
  }
  /**
   * Answer privately under the owner's answer in a group (ADR-0249). Only the person who asked can use it; anyone else
   * gets a short note and nothing changes. A valid tap freezes the groups the answer may read and answers with a link that
   * opens the asker's private chat with Nocheh, where its /start asks for the answer. A tap the record refuses gets its
   * fixed note; no model runs either way.
   */
  private async answerPressed(id:string,query:any,source:SourceReference):Promise<boolean> {
    const chat=String(query.message?.chat?.id??''),texts=privateAnswerLines((await ownerPrompts(this.access.stores.control))['telegram.private_answer_texts']);
    const answer=(text:string,start?:string)=>this.approval({kind:'answer',chat_id:chat,callback_query_id:query.id,text:Array.from(text).slice(0,200).join(''),...(start?{start}:{})},10000);
    // The group or topic of the tapped message, as a chat id; one the directory does not know is not pressed.
    const thread=query.message?.is_topic_message===true&&Number.isSafeInteger(query.message?.message_thread_id)?query.message.message_thread_id:null;
    const space=telegramChat(chat,thread);
    let result;
    try{result=this.answers&&space?await this.answers.press(id,{account_id:String(query.from?.id??''),press_event:source.id,space}):null;}
    catch(error){if(!(error instanceof HttpError)||error.status!==400)throw error;result=null;}
    if(!result){await answer(texts.changed);return true;}
    if(!result.ok){await answer(texts[result.code]);return true;}
    // The bot builds the link from its own name. When it cannot, nothing changed: the tap stays open for ten minutes, so
    // the asker is told to tap again.
    if(!await answer(texts.open,result.answer.id))await answer(texts.retry);
    return true;
  }
  /** Retry failed under a problem notice: only the owner's press in their private chat retries anything. */
  private async retryPressed(query:any):Promise<boolean> {
    const chat=String(query.message?.chat?.id??''),policy=this.access.policy(),owner=ownerChat(policy);
    const labels=labeledLines(problemButtons,(await ownerPrompts(this.access.stores.control))['system.problem_buttons']);
    let reply=labels.only_owner!;
    // The owner's own press (their account), in their private chat (its chat id).
    if(owner&&policy.owner_id&&String(query.from?.id??'')===policy.owner_id&&telegramChat(chat)===owner) {
      const {retried}=await retryFailedWorkflows(this.access.stores.control,{admin:true,scope:null});
      reply=retried?fillTemplate(labels.retried!,{count:String(retried)}):labels.nothing!;
    }
    await this.approval({kind:'answer',chat_id:chat,callback_query_id:query.id,text:reply.slice(0,200)},10000);
    return true;
  }
  /** Pause or Resume under a notice about members' job spend: only the owner's press in their private chat changes
   *  anything (ADR-0251). The notice then shows the answer and offers the other button. */
  private async memberJobsPressed(query:any,paused:boolean):Promise<boolean> {
    const chat=String(query.message?.chat?.id??''),policy=this.access.policy(),owner=ownerChat(policy);
    const lines=labeledLines(backgroundMemberTexts,(await ownerPrompts(this.access.stores.control))['background.member_texts']);
    let reply=lines.only_owner!;
    // The owner's own press (their account), in their private chat (its chat id), as for Retry failed.
    if(this.jobs&&owner&&policy.owner_id&&String(query.from?.id??'')===policy.owner_id&&telegramChat(chat)===owner) {
      await this.jobs.members.setPaused(paused);
      reply=paused?lines.paused!:lines.resumed!;
    }
    await this.approval({kind:'answer',chat_id:chat,callback_query_id:query.id,text:Array.from(reply).slice(0,200).join('')},10000);
    return true;
  }
  /** A button on the card after the owner added Nocheh to a group (ADR-0253): only the owner's press in their private
   *  chat moves the group to another project or out of projects, or turns Nocheh off there, as its own owner command named
   *  by the press's archived event. */
  private async chatAddPressed(query:any,choice:ChatAddChoice,event:string,source:SourceReference):Promise<boolean> {
    const chat=String(query.message?.chat?.id??''),policy=this.access.policy(),owner=ownerChat(policy);
    const lines=chatAddLines((await ownerPrompts(this.access.stores.control))['telegram.chat_adds']);
    let reply=lines.only_owner;
    // The owner's own press (their account), in their private chat (its chat id), as for Retry failed.
    if(owner&&policy.owner_id&&String(query.from?.id??'')===policy.owner_id&&telegramChat(chat)===owner)reply=this.adds?await this.adds.press(choice,event,source.id):lines.changed;
    await this.approval({kind:'answer',chat_id:chat,callback_query_id:query.id,text:Array.from(reply).slice(0,200).join('')},10000);
    return true;
  }
  /** Pause or Delete under the message after a reply set a schedule (ADR-0266): only the owner's press in their private
   *  chat acts, as for Retry failed. */
  /** Apply or Dismiss on a change auto update was not sure of (ADR-0416): only the owner's press in their private chat. */
  private async updatePressed(query:any,choice:'a'|'d',key:string,source:SourceReference):Promise<boolean> {
    const chat=String(query.message?.chat?.id??''),policy=this.access.policy(),owner=ownerChat(policy),{line}=await this.texts();
    const presser=String(query.from?.id??''),home=telegramChat(chat);
    const reply=!owner||!policy.owner_id||presser!==policy.owner_id||home!==owner?line.only_owner:this.updates?await this.updates.press(choice,key,source.id):line.changed;
    await this.approval({kind:'answer',chat_id:chat,callback_query_id:query.id,text:Array.from(reply).slice(0,200).join('')},10000);
    return true;
  }
  private async schedulePressed(query:any,choice:ScheduleChoice,store:string,job:string,source:SourceReference):Promise<boolean> {
    const chat=String(query.message?.chat?.id??''),policy=this.access.policy(),owner=ownerChat(policy);
    const lines=scheduleNoticeLines((await ownerPrompts(this.access.stores.control))['schedules.notice_texts']);
    let reply=lines.only_owner;const home=telegramChat(chat),presser=String(query.from?.id??'');
    if(owner&&policy.owner_id&&presser===policy.owner_id&&home===owner)reply=this.schedules?await this.schedules.press(choice,store,job,source.id):lines.changed;
    // A member's own schedule message, in their own chat with Personal assistant on: only their own press there.
    else if(owner&&home&&home!==owner&&presser&&presser!==policy.owner_id&&memberAssistant(home)&&chats().get(home)?.account_id===telegramAccount(presser))
      reply=this.schedules?await this.schedules.press(choice,store,job,source.id,home):lines.changed;
    await this.approval({kind:'answer',chat_id:chat,callback_query_id:query.id,text:Array.from(reply).slice(0,200).join('')},10000);
    return true;
  }
  async controlReply(source:SourceReference):Promise<string|null> {
    const original=await this.access.archive.verify(source);
    if(!isChatMessage(original)||original.origin!=='live')return null;
    const intake=(await this.access.stores.control.query('SELECT transport,state FROM source_intakes WHERE event_id=$1',[source.id])).rows[0];
    if(intake?.transport==='import'||intake?.state==='pending')return null;
    const row=(await this.access.stores.archive.query('SELECT payload FROM events WHERE id=$1',[source.id])).rows[0],payload=JSON.parse(row.payload.toString()),text=payload.message?.text;
    const command=typeof text==='string'?text.trim().match(/^\/(actions|action|approve|deny|permissions|revoke)(?:\s+([a-f0-9]{64}))?$/):null;if(!command)return null;
    if(!conversationScope(this.access.policy(),payload,original.scope,original.channel as ChatApp)?.owner)return 'Only the owner can review or approve actions in their private DM.';
    // A forwarded command never runs, even one the owner wrote earlier: a forward carries words from elsewhere (ADR-0250).
    if(forwardOrigin(payload.message))return forwardedCommand;
    const owner={admin:true,scope:null},operation_id='telegram-command:'+source.id;let controlled=false;
    if(command[1]==='actions') {
      const tools=(await this.tools.list(owner)).actions,telegram=await this.telegram.list(owner);
      // An unclear one waits until it is closed (ADR-0218).
      const rows=[...tools,...telegram].filter(row=>['proposed','approved','running'].includes(row.state)||row.state==='ambiguous'&&!row.resolution)
        .sort((a,b)=>new Date(b.created_at).getTime()-new Date(a.created_at).getTime()).slice(0,10);
      return rows.length?rows.map(row=>`${row.id}\n${row.kind} · ${row.state}\nReview: /action ${row.id}`).join('\n\n').slice(0,3500):'No pending actions.';
    }
    if(command[1]==='permissions') {
      const permissions=(await this.tools.list(owner)).permissions;
      return permissions.length?permissions.slice(0,10).map(p=>`${p.id}\n${p.kind} · profile ${p.profile}\nRemaining: ${p.remaining}; expires ${p.expires_at}; revoked: ${!!p.revoked_at}\nRevoke: /revoke ${p.id}`).join('\n\n').slice(0,3500):'No standing permissions.';
    }
    if(!command[2])return command[1]==='revoke'?'Include the full permission ID.':'Include the full action ID.';
    try {
      if(command[1]==='revoke') {
        await this.tools.revoke(owner,{id:command[2],operation_id},source);
        return 'Permission revoked. Already-started operations cannot be undone.';
      }
      controlled=!!(await this.access.stores.control.query('SELECT 1 FROM controlled_actions WHERE id=$1',[command[2]])).rowCount;
      const action=controlled?await this.tools.inspect(owner,command[2]):await this.telegram.inspect(owner,command[2]);
      const args=canonical(action.arguments);
      if(controlled&&args.length>2200&&['action','approve'].includes(command[1]!))return `${action.kind} · ${action.state}\nArguments are too long to review in Telegram. Open the dashboard Inbox to review and approve this action in full.\nID: ${action.id}`;
      if(command[1]==='action')return controlled?
        `${action.kind} · ${action.state}\nProfile: ${action.logical_profile}\nExact arguments:\n${exactJson(action.arguments)}\n\nApprove: /approve ${action.id}\nReject: /deny ${action.id}`:
        `Telegram destination: ${action.arguments.destination}\nStatus: ${action.state}\nExact message:\n${action.arguments.text}\n\nApprove: /approve ${action.id}\nReject: /deny ${action.id}`;
      const body={id:action.id,fingerprint:action.fingerprint,decision:command[1],operation_id};
      const result=controlled?await this.tools.decide(owner,body,source):await this.telegram.decide(owner,body,source);
      await this.settle(controlled?'controlled':'telegram',result.id);
      // A send closed unsent answers as its card and its button do (ADR-0254).
      const unsent=!controlled&&['cancelled','rejected'].includes(result.state)?await this.unsentSend(result.id,(await this.texts()).line):null;
      return unsent??`Action ${result.id} ${result.state}.`;
    }catch(error) {
      if(error instanceof HttpError&&controlled&&outdated.has(error.code)){const {line}=await this.texts();return fillTemplate(line.not_run,{reason:line.reason_changed});}
      if(error instanceof HttpError&&!controlled&&command[1]==='approve'&&outdatedSend.has(error.code)){const {line}=await this.texts();return fillTemplate(line.not_sent,{reason:line.reason_changed});}
      if(error instanceof HttpError&&[400,403,404,409].includes(error.status))return error.code==='action_not_found'?'Action not found.':
        error.code==='permission_not_found'?'Permission not found.':'This action or permission cannot be changed in its current state. Review it in the dashboard Inbox.';
      throw error;
    }
  }
}
