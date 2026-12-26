import type pg from 'pg';
import {telegramAccount,type AssistantPolicy} from '../assistant-policy.js';
import {chatHistorySql,chats as directory} from '../chats.js';
import {telegramLink,telegramMessage,telegramTopicOpening} from '../chats-telegram.js';
import {forwardFacts} from '../forwarded.js';
import {HttpError} from '../http.js';
import {messageText,messageWords} from '../rich-message.js';
import {fileMedia,structuredSummary} from '../source-content.js';
import type {TaskMessage,TaskMessageFile,TaskMessages} from '../task-messages-wire.js';
import {personName} from '../task-reminder-text.js';
import type {SourceAccessRepository} from './access.js';
import type {AttachmentRepository} from './attachments.js';
import {nochehTelegramAccounts} from './chats.js';
import type {GuardBinding,GuardRepository} from './guards.js';
import {peopleNames} from './people-names.js';
import type {SelectionRepository} from './selections.js';
import {carriesFile,checklistOf,inARow,sender,type ListEvent,type Put,type TaskReadRepository} from './task-reads.js';

/** Who opens a task: the owner, or a member with the accounts that are theirs and the groups they are in now. */
export type TaskViewer='owner'|{accounts:readonly string[];groups:readonly string[]};
/** At most this many messages of a task are shown, or this many with the chat around them, and answers are followed this many steps. */
const SHOWN=60,SHOWN_AROUND=150,STEPS=3;
/** The chat around a message: this many before it and as many after it in its topic, at most this far away. */
const AROUND=8,AROUND_SECONDS=7*86400;
/** At most this many characters of one message are shown, more than Telegram lets a plain one hold. */
const TEXT=6000;
/** Why a message is shown, and which ones go first when there are too many: the task comes from it; one of those answers it; a picture or a
 *  file was sent with one of them; it answers one; or it only stands near one. */
const OWN=0,ANSWERED=1,WITH=2,ANSWER=3,NEAR=4;

/** A message in its newest version, `row` in the archive: its fields, the second it was sent, its number in its chat, why it is shown, the
 *  message it answers, and for one that only stands near another how many seconds are between them. */
type Found={object:string;row:Record<string,any>;message:Record<string,any>;sent:number;number:number;why:number;answers:string|null;away:number};
/** One that the viewer may see, in the conversation `space` of `group`; a private chat has no group. */
type Seen=Found&{space:string;group:string|null};
/** A file as the archive holds it, with the event of the version that brought it. */
type Archived={id:string;event:string;kind:string;metadata:Record<string,any>;size:number|null;ready:boolean};
type Named=(who:{account:string|null;name:string})=>string|null;

type Deps={control:pg.Pool;archive:pg.Pool;access:SourceAccessRepository;guards:GuardRepository;selections:SelectionRepository;attachments:AttachmentRepository;
  reads:Pick<TaskReadRepository,'links'|'newest'|'around'|'tasksBy'|'reactionsOn'>;policy:()=>Pick<AssistantPolicy,'owner_id'>};

/** Whether a message is a picture or another file sent without a word. */
function bare(row:Record<string,any>):boolean {
  const payload=JSON.parse(row.payload.toString()),message=telegramMessage(payload);
  return carriesFile(payload)&&!messageWords(message)?.trim()&&!(Array.isArray(message?.text)&&message.text.length);
}
/** The addresses that stand behind words of a message, as Telegram or an export of it writes them. */
const hiddenLinks=(message:Record<string,any>):string[]=>[...new Set([message.entities,message.caption_entities,message.text_entities].flatMap(list=>Array.isArray(list)?list:[])
  .map(part=>part?.type==='text_link'?part.url??part.href:null).filter((url):url is string=>typeof url==='string'&&/^https?:\/\//i.test(url)))].slice(0,10);
/** The first of these that is a measure: a number over 0. */
const measure=(...values:unknown[]):number|undefined=>values.find((value):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>0);
/** What people put on a message, by emoji. */
function byEmoji(puts:readonly Put[],named:Named):{emoji:string;by:(string|null)[]}[] {
  const found=new Map<string,(string|null)[]>();
  for(const put of puts)for(const emoji of put.reaction)found.set(emoji,[...found.get(emoji)??[],named(put)]);
  return [...found].map(([emoji,by])=>({emoji,by}));
}
/** A to-do list as its message shows it, or what the notice of a change to one tells. */
function listed(list:ListEvent,named:Named):Pick<TaskMessage,'list'|'ticks'> {
  const words=(ids:readonly string[])=>ids.flatMap(id=>list.items.find(item=>item.id===id)?.text??[]);
  if(list.what==='ticks'||list.what==='added')return {ticks:{title:list.title,done:words(list.ticked),undone:words(list.unticked),added:words(list.added)}};
  return {list:{title:list.title,items:list.items.map(({text,done,by})=>{const name=by&&named({account:telegramAccount(by.id),name:by.name});return {text,done,...(name?{by:name}:{})};})}};
}
/** The kinds of files that a person sends without a name; an export makes one up for them. */
const UNNAMED=new Set(['photo','image','voice','voice_message','video_note','video_message','animation']);
/** A file for a page. Its name comes from the checked copy of its message, `message`, as all of the words do. */
function fileOf({id,kind,metadata,size,ready}:Archived,message:Record<string,any>,said:string|undefined):TaskMessageFile {
  const name=UNNAMED.has(kind)?undefined:[message[kind]?.file_name,message.file_name,typeof message.file==='string'?message.file.split('/').at(-1):null].find(value=>typeof value==='string'&&value.trim());
  const bytes=measure(size,metadata.file_size,message.file_size),width=measure(metadata.width,message.width),height=measure(metadata.height,message.height),seconds=measure(metadata.duration,message.duration_seconds);
  return {id,media:fileMedia(kind,metadata.mime_type)?.media??null,ready,...(name?{name}:{}),...(bytes?{size:bytes}:{}),...(width&&height?{width,height}:{}),...(seconds?{seconds}:{}),...(said?{words:said}:{})};
}

/**
 * The messages of a task (ADR-0524), read from the archive each time and never copied, so an edit shows and a removed message is gone: the
 * ones the task was added or changed from, and the ones a read found to be about it; what these answer, and what answers them; the pictures
 * and files sent right with one; and, when asked for, the chat around them. A viewer sees a message only where the conversation it was sent
 * in may read it, and a member only in the groups they are in now. All see the copy that the secret check made.
 */
export class TaskMessageRepository {
  constructor(private readonly s:Deps){}

  /** Whoever asks has made sure that the viewer may see the task. */
  async list(task:string,viewer:TaskViewer,around=false):Promise<TaskMessages> {
    const s=this.s,binding=await s.guards.state(),bots=new Set(await nochehTelegramAccounts(s.control)),{seen,first,more}=await this.chosen(task,viewer,around,binding,bots);
    const [copies,files,puts,usernames]=await Promise.all([s.guards.readMany(seen.map(({row})=>'events:'+row.id),binding),this.files(seen),this.puts(seen,binding,bots),this.usernames(seen)]);
    const said=await s.selections.currentWords([...files.values()].flat(),'transcript',binding);
    // One whose checked copy is not ready yet is left out until it is.
    const read=seen.flatMap(one=>{
      const copy=copies.get('events:'+one.row.id) as {text?:unknown;payload?:unknown}|null|undefined,message=telegramMessage(copy?.payload);
      return message?[{...one,copy:message,from:sender(message,bots),words:messageText(copy!.text,copy!.payload)??'',list:checklistOf(copy!.payload)}]:[];
    });
    const ticked=read.flatMap(({list})=>list?.items.flatMap(({by})=>by?[{account:telegramAccount(by.id)}]:[])??[]);
    const names=await peopleNames(s.control,directory(),null,[...read.map(({from})=>from),...[...puts.values()].flat(),...ticked]);
    const named:Named=({account,name})=>personName({by:'person',account,name:name||null},names);
    const mine=viewer==='owner'?[telegramAccount(s.policy().owner_id)]:viewer.accounts,ids=new Map<string,string>(),messages:TaskMessage[]=[],answers=new Map<string,string>();
    for(const {object,row,message,sent,number,why,answers:to,space,group,copy,from,words,list} of read) {
      const chats=directory(),chat=chats.get(space),address=chats.appIds(space),own=(files.get(object)??[]).map(file=>fileOf(file,copy,said.get(file.id)));
      // A sticker is shown by the emoji it stands for.
      const text=list?'':words.trim()||(copy.sticker?.emoji??copy.sticker_emoji??structuredSummary(copy)??'');
      if(!text&&!list&&!own.length)continue;
      const id='m'+(messages.length+1),links=hiddenLinks(copy).filter(url=>!text.includes(url)),forward=forwardFacts(message,copy),reactions=byEmoji(puts.get(object)??[],named);
      const link=address?.app==='telegram'&&address.chat===row.scope?telegramLink(address.chat,usernames.get(group??space)??null,[address.topic,String(number)]):null;
      ids.set(object,id);if(to)answers.set(id,to);
      messages.push({id,at:new Date(sent*1000).toISOString(),from:named(from),...(from.account&&mine.includes(from.account)?{me:true}:{}),text:text.length>TEXT?text.slice(0,TEXT-1)+'…':text,
        ...(links.length?{links}:{}),...(message.edit_date||message.edited||message.edited_unixtime?{edited:true}:{}),
        ...(forward&&forward.from!=='own'&&forward.from!=='bot'?{forwarded:{from:forward.rawName}}:{}),
        ...(group?{place:{group:chats.get(group)?.title??null,topic:chat?.kind==='topic'?chat.title:null}}:{}),
        ...(list?listed(list,named):{}),...(own.length?{files:own}:{}),...(reactions.length?{reactions}:{}),...(why===NEAR?{near:true}:{}),...(link?{link}:{}),...(viewer==='owner'?{event:row.id as string}:{})});
    }
    const began=ids.get(first??'');
    // A message names the one it answers only when that one is here too.
    return {messages:messages.map(message=>{const to=ids.get(answers.get(message.id)??'');return to?{...message,answers:to}:message;}),...(began?{first:began}:{}),more};
  }

  /** A file of one of the messages that the task shows this viewer, and the type a page may be given it as. */
  async file(task:string,id:string,viewer:TaskViewer):Promise<{type:string;bytes:Buffer}> {
    const s=this.s,{seen}=await this.chosen(task,viewer,true,await s.guards.state(),new Set(await nochehTelegramAccounts(s.control)));
    const file=[...(await this.files(seen)).values()].flat().find(one=>one.id===id);
    if(!file?.ready)throw new HttpError(404,'task_file_not_found');
    return {type:fileMedia(file.kind,file.metadata.mime_type)?.type??'application/octet-stream',bytes:await s.attachments.bytes(await s.attachments.file(id))};
  }

  /** The messages of a task that this viewer may see, in the order they were sent, the `first` it comes from, and how many `more` there are
   *  than it shows. */
  private async chosen(task:string,viewer:TaskViewer,around:boolean,binding:GuardBinding,bots:ReadonlySet<string>):Promise<{seen:Seen[];first?:string;more:number}> {
    const s=this.s,found=new Map<string,Found>();
    // Takes the newest version of each of these: none of Nocheh's own, and no opening of a topic, which every message in the topic answers.
    const take=async(objects:Iterable<string>,why:number,away:ReadonlyMap<string,number>=new Map())=>{
      const rows=await s.reads.newest([...new Set(objects)].filter(object=>!found.has(object))),taken:Found[]=[];
      const answers=new Map(rows.length?(await s.archive.query(`SELECT event_id,target_id FROM source_relations WHERE kind='reply_to' AND event_id=ANY($1::text[])`,[rows.map(row=>row.id)])).rows
        .map(row=>[row.event_id as string,row.target_id as string]):[]);
      for(const row of rows) {
        const message=telegramMessage(JSON.parse(row.payload.toString())),object=row.object_id as string;
        if(!message||telegramTopicOpening(message)||sender(message,bots).own)continue;
        const one:Found={object,row,message,sent:Number.isSafeInteger(message.date)?message.date:Number(row.at),number:Number(message.message_id??message.id)||0,why,answers:answers.get(row.id)??null,away:away.get(object)??0};
        found.set(object,one);taken.push(one);
      }
      return taken;
    };
    let layer=await take(await this.tied(task,viewer),OWN);
    const own=layer;
    for(let step=0;step<STEPS&&layer.length;step++)layer=await take(layer.flatMap(({answers})=>answers??[]),ANSWERED);
    layer=[...found.values()];
    for(let step=0;step<STEPS&&layer.length;step++) {
      const answers=(await s.archive.query(`SELECT DISTINCT r.object_id AS object FROM source_relations a JOIN source_observations o ON o.event_id=a.event_id JOIN source_revisions r ON r.id=o.revision_id
        WHERE a.kind='reply_to' AND a.target_id=ANY($1::text[])`,[layer.map(({object})=>object)])).rows.map(row=>row.object as string).filter(object=>!found.has(object));
      // One that was found to be about other tasks alone belongs to those.
      const about=await s.reads.tasksBy(answers);
      layer=await take(answers.filter(object=>about.get(object)?.includes(task)??true),ANSWER);
    }
    await take(await this.sentWith([...found.values()]),WITH);
    if(around){const near=await this.near(own);await take(near.keys(),NEAR,near);}
    const open=await this.open([...found.values()],viewer,binding),first=open.filter(({why})=>why===OWN).sort((a,b)=>a.sent-b.sent)[0],most=around?SHOWN_AROUND:SHOWN;
    // The message the task began with always stays; of the others the newest.
    open.sort((a,b)=>Number(b===first)-Number(a===first)||a.why-b.why||a.away-b.away||b.sent-a.sent);
    return {seen:open.slice(0,most).sort((a,b)=>a.sent-b.sent||a.number-b.number),...(first?{first:first.object}:{}),more:open.slice(most).filter(({why})=>why!==NEAR).length};
  }

  /** The messages a task comes from: those it was added or changed from, those a read or a scan found to be about it, and for the owner those
   *  they attached to it. A reaction counts as the message it is on. */
  private async tied(task:string,viewer:TaskViewer):Promise<string[]> {
    if(!(await this.s.control.query('SELECT 1 FROM owner_tasks WHERE id=$1',[task])).rowCount)throw new HttpError(404,'task_not_found');
    const links=await this.s.reads.links([task]),kept=(await this.s.control.query(`SELECT source_event AS event FROM owner_tasks WHERE id=$1 AND source_event IS NOT NULL
      UNION SELECT source_event FROM owner_task_comments WHERE task_id=$1 AND source_event IS NOT NULL
      UNION SELECT event_id FROM owner_task_attachments WHERE task_id=$1 AND event_id IS NOT NULL AND $2::boolean`,[task,viewer==='owner'])).rows as {event:string}[];
    return [...links.flatMap(({on})=>on??[]),...(await this.s.archive.query(`SELECT coalesce((SELECT a.target_id FROM source_relations a WHERE a.event_id=o.event_id AND a.kind='reaction_to' LIMIT 1),r.object_id) AS object
      FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id WHERE o.event_id=ANY($1::text[])`,[[...links,...kept].map(({event})=>event)])).rows.map(row=>row.object as string)];
  }
  /** The pictures and files that the same person sent in a row with one of these messages without a word, as the parts of an album, also when
   *  only one of the two answers another; and for such a picture the words right beside it. */
  private async sentWith(messages:readonly Found[]):Promise<string[]> {
    const parts=await this.s.reads.around(messages.map(({object,row,sent})=>({object,scope:row.scope,at:sent,topic:row.topic})));
    const rows=messages.map(({object,row})=>({row,sides:inARow((parts.get(object)??[]).map(part=>({...part,by:part.by&&part.by.slice(0,1)})),object)})),wordless=new Map((await this.s.reads.newest(rows.flatMap(({sides})=>sides.flat().map(part=>part.object))))
      .map(row=>[row.object_id as string,bare(row)]));
    return rows.flatMap(({row,sides})=>sides.flatMap(side=>{
      const end=side.findIndex(part=>!wordless.get(part.object));
      return (end<0?side:side.slice(0,end+(bare(row)?1:0))).map(part=>part.object);
    }));
  }
  /** The messages nearest to each of these in its chat or topic, with how many seconds away each one is. */
  private async near(messages:readonly Found[]):Promise<Map<string,number>> {
    const side=(before:boolean)=>`(SELECT r.object_id AS object,e.occurred_at::bigint AS at FROM events e JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
      WHERE e.scope=own.scope AND e.occurred_at BETWEEN ${before?'(own.at-$4::bigint)::text AND own.at::text':'own.at::text AND (own.at+$4::bigint)::text'} AND e.occurred_at ~ '^[0-9]{10}$' AND ${chatHistorySql('e')}
        AND e.origin<>'generated' AND o.metadata->'audience'->>'topic_id' IS NOT DISTINCT FROM own.topic AND convert_from(e.payload,'UTF8')::jsonb ? 'message' ORDER BY e.occurred_at ${before?'DESC':'ASC'},e.id LIMIT $5)`;
    return new Map(messages.length?(await this.s.archive.query(`SELECT part.object,min(abs(part.at-own.at))::int AS away FROM unnest($1::text[],$2::bigint[],$3::text[]) AS own(scope,at,topic)
      CROSS JOIN LATERAL (${side(true)} UNION ALL ${side(false)}) part GROUP BY 1`,[messages.map(({row})=>row.scope),messages.map(({sent})=>sent),messages.map(({row})=>row.topic),AROUND_SECONDS,AROUND+1])).rows
      .map(row=>[row.object as string,Number(row.away)]):[]);
  }
  /** Those of these messages that the viewer may see. */
  private async open(messages:readonly Found[],viewer:TaskViewer,binding:GuardBinding):Promise<Seen[]> {
    const s=this.s,places=await s.access.relationships.describeMany(messages.map(({row})=>row.id)),spaces=new Map<string,Found[]>(),open:Seen[]=[];
    for(const one of messages) {
      const space=places.get(one.row.id)?.chat;
      if(space)spaces.set(space,[...spaces.get(space)??[],one]);
    }
    for(const [space,list] of spaces) {
      const group=directory().groupOf(space);
      if(viewer!=='owner'&&(!group||!viewer.groups.includes(group)))continue;
      const may=await s.access.readable(s.access.principal(space),list.map(({row})=>({store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash})),binding);
      open.push(...list.filter(({row})=>may.get(row.id)).map(one=>({...one,space,group})));
    }
    return open;
  }
  /** The files that each of these messages carries: those of its newest version whose bytes the archive holds, or else of its newest one with
   *  any. A sticker is shown by its emoji, and the still picture of a video is none. */
  private async files(messages:readonly Found[]):Promise<Map<string,Archived[]>> {
    const found=new Map<string,Archived[]>();
    for(const {object,...file} of messages.length?(await this.s.archive.query(`SELECT r.object_id AS object,a.id,a.event_id AS event,a.kind,a.metadata,a.byte_size::int AS size,a.file_hash IS NOT NULL AS ready FROM artifacts a
      JOIN events e ON e.id=a.event_id JOIN source_observations o ON o.event_id=a.event_id JOIN source_revisions r ON r.id=o.revision_id
      WHERE r.object_id=ANY($1::text[]) AND a.kind NOT IN ('sticker','thumbnail','thumb','cover') AND a.source_ref NOT LIKE 'desktop:thumbnail:%'
      ORDER BY a.file_hash IS NULL,e.received_at DESC,e.id DESC,a.id`,[messages.map(({object})=>object)])).rows as (Archived&{object:string})[]:[]) {
      const held=found.get(object);
      if(!held)found.set(object,[file]);else if(held[0]!.event===file.event)held.push(file);
    }
    return found;
  }
  /** The reactions on each of these messages, as the conversation it was sent in may see them. */
  private async puts(messages:readonly Seen[],binding:GuardBinding,bots:ReadonlySet<string>):Promise<Map<string,Put[]>> {
    const found=new Map<string,Put[]>();
    for(const space of new Set(messages.map(one=>one.space)))
      for(const {object,put} of await this.s.reads.reactionsOn(messages.filter(one=>one.space===space).map(({object})=>object),{principal:this.s.access.principal(space),binding,bots}))
        found.set(object,[...found.get(object)??[],put]);
    return found;
  }
  /** The public name of each of these messages' groups that has one, for the message's address. */
  private async usernames(messages:readonly Seen[]):Promise<Map<string,string>> {
    return new Map((await this.s.control.query('SELECT chat_id,username FROM chat_details WHERE chat_id=ANY($1::text[]) AND username IS NOT NULL',[[...new Set(messages.map(({group,space})=>group??space))]])).rows
      .map(row=>[row.chat_id as string,row.username as string]));
  }
}
