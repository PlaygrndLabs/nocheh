import {randomBytes} from 'node:crypto';
import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {appAccount} from '../assistant-policy.js';
import {chats as directory,isChatApp,isChatMessage} from '../chats.js';
import {canonical,digest} from '../archive.js';
import {HttpError,object} from '../http.js';
import type {RuntimeCall} from '../runtime.js';
import {groupSpace} from '../spaces.js';
import type {ArchiveRepository,CapturedSource} from './archive.js';
import type {SourceAccessRepository} from './access.js';
import type {GuardRepository} from './guards.js';
import type {LearningContextRepository,PreparedLearningContext} from './learning-context.js';
import {closeSubject} from './one-time-keys.js';
import type {PreparationRepository} from './preparation.js';
import type {PreparedContextRepository} from './prepared-context.js';
import type {ProjectRepository} from './projects.js';
import {isTaskCommand} from './task-commands.js';
import type {AutoView,TaskActor,TaskRepository} from './tasks.js';

/**
 * Auto update (ADR-0395): while the owner has it on, each message, edit and reaction a served group receives is read
 * once, with the few messages before it and its project's tasks, and the project's tasks are kept current from it. One
 * row per message: waiting to be read, read (`done`, with what changed and what the reader was unsure of), left unread
 * with the reason (`skipped`), or given up on (`failed`). It needs no memory engine and sends no message. A row keeps the
 * names its question gave a stage, a person and a task, so the owner reads it later as it was read then.
 */
export const taskReadSchema=`
CREATE TABLE IF NOT EXISTS task_reads (
 event_id text PRIMARY KEY CHECK(event_id ~ '^[a-f0-9]{64}$'),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','skipped','failed')),
 reason text CHECK(reason IS NULL OR reason ~ '^[a-z][a-z0-9_]{0,59}$'),
 tries integer NOT NULL DEFAULT 0,next_at timestamptz NOT NULL DEFAULT now(),
 project_id text,group_id text,answer jsonb,
 applied jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(applied)='array'),
 unsure jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(unsure)='array'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_reads_pending ON task_reads(created_at,event_id) WHERE state='pending';
CREATE INDEX IF NOT EXISTS task_reads_project ON task_reads(project_id,updated_at DESC) WHERE state='done';
-- A to-do list of a group that auto update has read (ADR-0406): per item, the task it stands for and a digest of its
-- words, so an edit of the list shows what was added, renamed or taken off. It keeps no words of the list.
CREATE TABLE IF NOT EXISTS task_checklists (
 group_id text NOT NULL,message_id text NOT NULL CHECK(message_id ~ '^[0-9]{1,20}$'),version bigint NOT NULL DEFAULT 0,
 items jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(items)='object'),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(group_id,message_id)
);
`;

/** A live chat message asks for a read in the transaction that first hands it off, while auto update is on: it is on
 * until the owner turns it off. The caller asks once per message, so turning auto update on reads no earlier message. */
export async function requestTaskRead(client:Pick<pg.PoolClient,'query'>,source:CapturedSource):Promise<void> {
  if(source.origin!=='live'||!isChatMessage(source))return;
  await client.query(`INSERT INTO task_reads(event_id) SELECT $1 WHERE coalesce((SELECT (settings->>'auto_update')::boolean FROM owner_task_settings WHERE singleton),true)
    ON CONFLICT DO NOTHING`,[source.reference.id]);
}

/** A message waits this long for its conversation, its files and its secret check before it is left unread. */
export const READ_WAIT_MINUTES=60;
/** A read the model did not answer is asked again this many times, a little later each time. */
export const READ_TRIES=5;
/** At most this many changes, and this many new tasks among them, are taken from one message. */
export const READ_CHANGES=5,READ_NEW=2;
/** The room the titles of a project's other tasks may take in one question, which holds 60,000 in all. */
const OTHER_TITLES_ROOM=20000;
/** A to-do list is read up to this many items, and may change one task per item (Telegram lets a list hold 30). */
export const LIST_ITEMS=30;
const FIELDS=['title','stage','priority','waits_on','blocked_by','due'] as const;
type Field=typeof FIELDS[number];
/** One change as the model answered it, read strictly: anything else in an answer refuses the whole answer. `due` is a
 *  day as YYYY-MM-DD, or '' (ADR-0411); an answer kept from before it had the field reads as ''. */
type Asked={task:string;set:Field[];title:string;stage:string;priority:number;waits_on:string[];blocked_by:string[];due:string;sure:boolean;why:string};
/** What a read changed or was unsure of, as its row keeps it for the owner. `fields` holds only what the change sets. */
export type ReadChange={task:string|null;title:string;created:boolean;fields:Partial<{title:string;stage:string;priority:number;waits_on:string[];blocked_by:string[];due:string}>;why:string;problem?:string;
  /** The names of what `fields` holds by id, as the question gave them. */
  shown?:Partial<{stage:string;waits_on:string[];blocked_by:string[]}>;
  /** What the owner did with a change that waited for them, and when. */
  resolved?:'applied'|'dismissed';resolved_at?:string};
/** One read as the owner's list shows it (GET /v1/tasks/updates). */
export type ReadRow={event:string;at:string;project_id:string|null;group_id:string|null;applied:ReadChange[];unsure:(ReadChange&{index:number})[]};
type Aliases={tasks:Record<string,string>;people:Record<string,string>};
type ListItem={id:string;text:string;done:boolean;by:{id:string;name:string}|null};
/**
 * A Telegram to-do list as one update shows it (ADR-0406): posted, edited, or carried by the notice that someone
 * ticked, unticked or added items. `version` is when the update happened, so an older one never overwrites a newer.
 */
export type ListEvent={what:'posted'|'edited'|'ticks'|'added';message:string;version:number;title:string;items:ListItem[];ticked:string[];unticked:string[];added:string[]};
/** What is kept of a list between reads: per item id, a digest of its words, the task it stands for and its place in
 *  the list, counted from 0 (ADR-0412). */
type ListState={version:number;items:Record<string,{h:string;task:string|null;n?:number}>};
/** A list read's own part of the kept answer: the state to keep once the answer is applied, and each item that has no
 *  task yet under the short name the question gave it ("n1"), with the words its task would be titled with. */
type ListKept=ListState&{message:string;fresh:Record<string,{item:string;title:string}>};
type Sender={actor:TaskActor;account:string|null;readOnly?:true};
type Outcome={state:'done';applied:ReadChange[];unsure:ReadChange[]}|{state:'skipped';reason:string}|{state:'waiting'};

const cut=(text:unknown,limit:number):string=>{const chars=Array.from(typeof text==='string'?text.replace(/\s+/g,' ').trim():'');return chars.length<=limit?chars.join(''):chars.slice(0,limit-1).join('')+'…';};
const fold=(text:string):string=>text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g,' ').trim();
const itemHash=(text:string):string=>digest(canonical(['task-list-item-v1',text])).slice(0,16);
/** The to-do list a Telegram update holds, read from its payload; null when it holds none, or none with a readable item. */
export function checklistOf(payload:any):ListEvent|null {
  const message=payload?.message,edited=payload?.edited_message,record=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value);
  const notice=record(message?.checklist_tasks_done)?message.checklist_tasks_done:record(message?.checklist_tasks_added)?message.checklist_tasks_added:null;
  const carrier=record(edited?.checklist)?edited:record(message?.checklist)?message:record(notice?.checklist_message?.checklist)?notice.checklist_message:null;
  if(!carrier||!Number.isSafeInteger(carrier.message_id)||carrier.message_id<0)return null;
  const list=carrier.checklist,items:ListItem[]=[];
  for(const task of Array.isArray(list.tasks)?list.tasks.slice(0,LIST_ITEMS):[]) {
    const text=cut(task?.text,300),by=task?.completed_by_user;
    if(!Number.isSafeInteger(task?.id)||!text)continue;
    const name=cut([by?.first_name,by?.last_name].filter(part=>typeof part==='string').join(' '),100);
    items.push({id:String(task.id),text,done:!!(task.completion_date||by||task.completed_by_chat),by:by?.id===undefined||by?.id===null?null:{id:String(by.id),name}});
  }
  if(!items.length)return null;
  const ids=(value:unknown):string[]=>Array.isArray(value)?value.filter(id=>Number.isSafeInteger(id)).map(String):[];
  const what=carrier===edited?'edited':carrier===message?'posted':message.checklist_tasks_done?'ticks':'added';
  return {what,message:String(carrier.message_id),version:Number(edited?.edit_date??message?.date??0)||0,title:cut(list.title,300),items,
    ticked:what==='ticks'?ids(notice.marked_as_done_task_ids):[],unticked:what==='ticks'?ids(notice.marked_as_not_done_task_ids):[],
    added:what==='added'?(Array.isArray(notice.tasks)?notice.tasks:[]).map((task:any)=>task?.id).filter((id:unknown)=>Number.isSafeInteger(id)).map(String):[]};
}
const strings=(value:unknown,limit:number):string[]|null=>Array.isArray(value)&&value.length<=limit&&value.every(item=>typeof item==='string'&&item.length<=40)?[...new Set(value as string[])]:null;
/** A day a read may set: a real calendar day, written YYYY-MM-DD. */
const isDay=(value:string):boolean=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
/** The model's answer, checked in full (TASK_READ contract): {"changes":[{task,set,title,stage,priority,waits_on,blocked_by,due,sure,why}]}.
 *  `task` is a listed task ("t1"), "new", or a to-do list item that has no task yet ("n1"). */
export function readAnswer(value:unknown):Asked[] {
  const body=object(value),changes=body.changes;
  if(!Array.isArray(changes)||changes.length>LIST_ITEMS)throw new HttpError(502,'task_read_answer_rejected');
  return changes.map(item=>{
    const row=item&&typeof item==='object'&&!Array.isArray(item)?item as Record<string,unknown>:null;
    const set=row?strings(row.set,FIELDS.length):null,waits=row?strings(row.waits_on,20):null,blocked=row?strings(row.blocked_by,20):null;
    if(!row||typeof row.task!=='string'||!/^(new|t[1-9]\d{0,3}|n[1-9]\d?)$/.test(row.task)||!set||set.some(field=>!(FIELDS as readonly string[]).includes(field))||!waits||!blocked
      ||typeof row.title!=='string'||typeof row.stage!=='string'||!Number.isSafeInteger(row.priority)||typeof row.sure!=='boolean'||typeof row.why!=='string'
      ||row.due!==undefined&&(typeof row.due!=='string'||row.due.length>40))
      throw new HttpError(502,'task_read_answer_rejected');
    return {task:row.task,set:set as Field[],title:row.title,stage:row.stage,priority:Number(row.priority),waits_on:waits,blocked_by:blocked,due:typeof row.due==='string'?row.due:'',sure:row.sure,why:cut(row.why,200)};
  });
}

/** `gone` holds the tasks that are in the trash or deleted: a change that waits for one of them is left out (ADR-0412). */
const shownRow=(row:any,gone?:ReadonlySet<string>):ReadRow=>({event:row.event_id,at:new Date(row.updated_at).toISOString(),project_id:row.project_id??null,group_id:row.group_id??null,
  applied:row.applied as ReadChange[],unsure:(row.unsure as ReadChange[]).map((entry,index)=>({...entry,index})).filter(entry=>entry.resolved||!entry.task||!gone?.has(entry.task))});
/** A waiting change of a read `r`, as SQL over its entry `u`: not answered yet, and its task, when it names one, is still on a list. */
const WAITS=`NOT u ? 'resolved' AND (u->>'task' IS NULL OR EXISTS (SELECT 1 FROM owner_tasks t WHERE t.id=u->>'task' AND t.deleted_at IS NULL))`;

type Deps={control:pg.Pool;archive:ArchiveRepository;access:SourceAccessRepository;guards:GuardRepository;contexts:LearningContextRepository;
  prepared:PreparedContextRepository;preparation:PreparationRepository;projects:ProjectRepository;tasks:TaskRepository;call:RuntimeCall;
  detect:(text:string,background?:boolean)=>Promise<unknown>;serviceToken:string;
  /** Who wrote a message of a group, as a task turn names them: the owner or an active member, whether or not the member may
   *  talk to Nocheh there (ADR-0403); 403 member_access_changed for anyone else. */
  sender:(event:string,chat:string)=>Promise<Sender>};

export class TaskReadRepository {
  constructor(private readonly s:Deps){}

  /**
   * What auto update changed, and what it was unsure of, newest first (GET /v1/tasks/updates). `show` 'needs' (the
   * default) lists only the reads that hold a change still waiting for the owner; 'all' lists every read that changed
   * or held something. `needs` counts the waiting changes of the list asked for, whatever `show` is. A waiting change
   * whose task went to the trash is neither shown nor counted.
   */
  async list(principal:Reader,input:{show?:string|null;scope?:string|null}={}):Promise<{updates:ReadRow[];needs:number}> {
    admin(principal);
    const show=input.show||'needs',scope=input.scope||'all';
    if(show!=='needs'&&show!=='all')throw new HttpError(400,'invalid_task_update_filter');
    // The personal list has no group, so nothing is read for it.
    if(scope!=='all'&&scope!=='personal'&&!/^[a-f0-9]{64}$/.test(scope))throw new HttpError(400,'invalid_task_scope');
    const waiting=`EXISTS (SELECT 1 FROM jsonb_array_elements(r.unsure) u WHERE ${WAITS})`,within=`($1='all' OR r.project_id=$1)`;
    const rows=(await this.s.control.query(`SELECT r.event_id,r.project_id,r.group_id,r.applied,r.unsure,r.updated_at FROM task_reads r WHERE r.state='done' AND ${within}
      AND ${show==='needs'?waiting:`(jsonb_array_length(r.applied)>0 OR jsonb_array_length(r.unsure)>0)`} ORDER BY r.updated_at DESC,r.event_id LIMIT 100`,[scope])).rows;
    const needs=Number((await this.s.control.query(`SELECT count(*) FROM task_reads r,jsonb_array_elements(r.unsure) u WHERE r.state='done' AND ${within} AND ${WAITS}`,[scope])).rows[0].count);
    // A change that waits for a task someone put in the trash since has nothing left to change: it is not shown.
    const named=[...new Set(rows.flatMap(row=>(row.unsure as ReadChange[]).map(entry=>entry.task).filter((task):task is string=>!!task)))];
    const gone=new Set<string>(named.length?(await this.s.control.query(`SELECT wanted.id FROM unnest($1::text[]) wanted(id) WHERE NOT EXISTS (SELECT 1 FROM owner_tasks t WHERE t.id=wanted.id AND t.deleted_at IS NULL)`,
      [named])).rows.map(row=>row.id as string):[]);
    return {updates:rows.map(row=>shownRow(row,gone)).filter(row=>show==='all'||row.unsure.some(entry=>!entry.resolved)),needs};
  }
  /**
   * The owner's answer to one change that waited for them (POST /v1/tasks/updates/:event): `apply` makes it, as the
   * owner's own change from the dashboard; `dismiss` leaves the task as it is. Either way it stops waiting.
   */
  async resolve(principal:Reader,event:string,input:unknown):Promise<ReadRow> {
    admin(principal);
    const body=object(input),index=body.index,action=body.action;
    if(Object.keys(body).some(key=>!['index','action','operation_id'].includes(key))||!Number.isSafeInteger(index)||Number(index)<0||action!=='apply'&&action!=='dismiss')throw new HttpError(400,'invalid_task_update_answer');
    const found=(await this.s.control.query(`SELECT project_id,group_id,unsure FROM task_reads WHERE event_id=$1 AND state='done'`,[event])).rows[0];
    const entry=(found?.unsure as ReadChange[]|undefined)?.[Number(index)];
    if(!entry)throw new HttpError(404,'task_update_not_found');
    if(entry.resolved)throw new HttpError(409,'task_update_already_answered');
    let task=entry.task;
    if(action==='apply') {
      const fields=entry.fields,change={...(fields.title!==undefined?{title:fields.title}:{}),...(fields.stage!==undefined?{status:fields.stage}:{}),...(fields.priority!==undefined?{priority:fields.priority}:{}),
        ...(fields.waits_on?{assignees:fields.waits_on}:{}),...(fields.blocked_by?{blocked_by:fields.blocked_by}:{}),...(fields.due!==undefined?{due_on:fields.due}:{})};
      // The same press again finds the same operation, so a change is never made twice.
      const operation_id='update:'+digest(canonical(['task-update-answer-v1',event,index]));
      if(entry.task===null)task=((await this.s.tasks.create(principal,{operation_id,...change,scope:found.project_id,group:found.group_id})) as {id:string}).id;
      else {
        const current=await this.s.tasks.get(principal,entry.task) as {revision:number};
        await this.s.tasks.update(principal,entry.task,{operation_id,expected_revision:current.revision,...change});
      }
    }
    // Only a change that still waits is marked, so two answers at once leave one.
    const marked=(await this.s.control.query(`UPDATE task_reads SET unsure=jsonb_set(unsure,ARRAY[$2::text],(unsure->$2::int)||$3::jsonb),updated_at=now()
      WHERE event_id=$1 AND state='done' AND NOT (unsure->$2::int) ? 'resolved' RETURNING event_id,project_id,group_id,applied,unsure,updated_at`,
      [event,String(index),JSON.stringify({resolved:action==='apply'?'applied':'dismissed',resolved_at:new Date().toISOString(),...(task?{task}:{})})])).rows[0];
    if(!marked)throw new HttpError(409,'task_update_already_answered');
    return shownRow(marked);
  }

  /** Reads the messages that wait, oldest first, at most `limit` in one pass; returns how many it settled. */
  async run(limit=5):Promise<number> {
    let settled=0;
    for(let count=0;count<limit;count++) {
      // The claim is a three-minute lease: a pass that dies leaves the message to the next one.
      const row=(await this.s.control.query(`UPDATE task_reads SET next_at=now()+interval '3 minutes',updated_at=now() WHERE event_id=(SELECT event_id FROM task_reads
        WHERE state='pending' AND next_at<=now() ORDER BY created_at,event_id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING event_id,tries,answer,created_at<now()-make_interval(mins=>$1) AS late`,[READ_WAIT_MINUTES])).rows[0];
      if(!row)break;
      const id=row.event_id as string;
      try {
        const outcome=await this.read(id,row.answer);
        if(outcome.state==='waiting') {
          if(row.late===true)await this.settle(id,'skipped','not_ready');
          else await this.s.control.query(`UPDATE task_reads SET next_at=now()+interval '5 seconds' WHERE event_id=$1 AND state='pending'`,[id]);
          continue;
        }
        if(outcome.state==='skipped')await this.settle(id,'skipped',outcome.reason);
        else await this.s.control.query(`UPDATE task_reads SET state='done',reason=NULL,applied=$2,unsure=$3,updated_at=now() WHERE event_id=$1`,
          [id,JSON.stringify(outcome.applied),JSON.stringify(outcome.unsure)]);
        settled++;
      } catch(error) {
        // The model, its provider or a store did not answer: asked again later, a little later each time, then given up on.
        const code=error instanceof HttpError&&/^[a-z][a-z0-9_]{0,59}$/.test(error.code)?error.code:'task_read_failed',tries=Number(row.tries)+1;
        if(tries>=READ_TRIES){await this.settle(id,'failed',code);settled++;}
        else await this.s.control.query(`UPDATE task_reads SET tries=$2,reason=$3,next_at=now()+make_interval(secs=>30*power(2,$2-1)),updated_at=now() WHERE event_id=$1`,[id,tries,code]);
      }
    }
    return settled;
  }
  private async settle(id:string,state:'skipped'|'failed',reason:string):Promise<void> {
    await this.s.control.query('UPDATE task_reads SET state=$2,reason=$3,updated_at=now() WHERE event_id=$1',[id,state,reason]);
  }

  private async read(id:string,saved:unknown):Promise<Outcome> {
    const s=this.s,source=await s.archive.captured(id),binding=await s.guards.state();
    const space=await s.access.space(source.reference);
    // A reaction finds its conversation once its message is seen; anything else without one never will.
    if(!space)return (await s.access.relationships.describe(source.reference)).reaction?{state:'waiting'}:{state:'skipped',reason:'no_conversation'};
    if(!groupSpace(space))return {state:'skipped',reason:'not_a_group'};
    const project=(await s.projects.effective(space)).project;
    if(!project||project.state!=='active')return {state:'skipped',reason:'no_project'};
    const view=await s.tasks.autoView(project.id,space);
    if(!view)return {state:'skipped',reason:'turned_off'};
    await s.control.query('UPDATE task_reads SET project_id=$2,group_id=$3 WHERE event_id=$1',[id,project.id,space]);
    // What Nocheh may not learn from it does not read here either: a hidden message, a superseded reaction, Nocheh's own
    // cards and notices, a bare bot command.
    if(!await s.access.canLearn(source.reference,binding)||await s.access.notLearned(source.reference))return {state:'skipped',reason:'not_read'};
    // A /status or /track message already did what it asks (ADR-0399): read here too, a /track would add its task twice.
    const row=(await s.archive.pool.query('SELECT payload FROM events WHERE id=$1',[id])).rows[0];
    let words:unknown,raw:ListEvent|null=null;try{const payload=JSON.parse(row.payload.toString());words=payload?.message?.text;raw=checklistOf(payload);}catch{}
    if(isTaskCommand(words))return {state:'skipped',reason:'task_command'};
    const ready=await s.preparation.status(id);
    if(ready.state==='failed')return {state:'skipped',reason:'not_prepared'};
    if(ready.state!=='completed')return {state:'waiting'};
    // Only the owner and the members who may use Nocheh in this group move its tasks.
    let sender:Sender;
    try{sender=await s.sender(id,space);}
    catch(error){if(error instanceof HttpError&&error.status===403)return {state:'skipped',reason:'sender_not_allowed'};throw error;}
    let asked:Asked[],aliases:Aliases,list:ListKept|null;
    const kept=saved&&typeof saved==='object'?saved as {changes?:unknown;aliases?:Aliases;list?:ListKept|null}:null;
    if(kept?.aliases){asked=readAnswer({changes:kept.changes});aliases=kept.aliases;list=kept.list??null;}
    else {
      let context:PreparedLearningContext;
      try{context=await s.contexts.prepare(source.reference,binding,{earlier:true});}
      catch(error) {
        if(error instanceof HttpError&&['derivative_selection_pending','learning_context_pending'].includes(error.code))return {state:'waiting'};
        if(error instanceof HttpError&&error.status===403)return {state:'skipped',reason:'not_read'};
        throw error;
      }
      // What an earlier read kept of this to-do list, when the message is one or reports on one.
      const found=raw?(await s.control.query('SELECT version,items FROM task_checklists WHERE group_id=$1 AND message_id=$2',[space,raw.message])).rows[0]:null;
      const built=this.question(source,space,project.name,view,context,found?{version:Number(found.version),items:found.items}:null);
      if('skip' in built)return {state:'skipped',reason:built.skip};
      aliases=built.aliases;list=built.list;
      asked=await this.ask(id,space,binding,built.payload,built.seen);
      // The answer is kept before anything changes, so a pass that dies here applies this answer, not another.
      await s.control.query('UPDATE task_reads SET answer=$2 WHERE event_id=$1',[id,JSON.stringify({changes:asked,aliases,...(list?{list}:{})})]);
    }
    const outcome=await this.apply(id,project.id,space,sender,view,aliases,asked,list);
    // The list as this read left it; an older update of the list never replaces what a newer one kept.
    if(list)await s.control.query(`INSERT INTO task_checklists(group_id,message_id,version,items) VALUES($1,$2,$3,$4)
      ON CONFLICT (group_id,message_id) DO UPDATE SET items=CASE WHEN excluded.version>=task_checklists.version THEN excluded.items ELSE task_checklists.items END,
        version=greatest(task_checklists.version,excluded.version),updated_at=now()`,[space,list.message,list.version,JSON.stringify(list.items)]);
    return outcome;
  }

  /**
   * The question for one message: the project's tasks and people under short names, the messages before it, and the
   * message. A to-do list goes as its title and items (ADR-0406): each item with the task it stands for, or a short
   * name to add its task by, and what the sender just did to it. `state` is what an earlier read kept of the list.
   */
  private question(source:CapturedSource,space:string,project:string,view:AutoView,context:PreparedLearningContext,state:ListState|null):
    {payload:Record<string,unknown>;aliases:Aliases;seen:string[];list:ListKept|null}|{skip:string} {
    const app=isChatApp(source.channel)?source.channel:'telegram',chats=directory();
    const aliases:Aliases={tasks:{},people:{}},taskName=new Map<string,string>(),personName=new Map<string,string>(),byAccount=new Map<string,string>();
    view.people.forEach((person,index)=>{const name='p'+(index+1);aliases.people[name]=person.id;personName.set(person.id,name);for(const account of person.accounts)byAccount.set(account,name);});
    view.tasks.forEach((task,index)=>{const name='t'+(index+1);aliases.tasks[name]=task.id;taskName.set(task.id,name);});
    const seen:string[]=[];
    const brief=(item:PreparedLearningContext['observations'][number],limit:number)=>{
      const value=item.value as any,payload=value?.payload??{};
      const kind=['message','edited_message','channel_post','edited_channel_post','message_reaction'].find(name=>payload[name]&&typeof payload[name]==='object');
      const message=kind?payload[kind]:null,from=message?.from??message?.user??null;
      const name=cut([from?.first_name,from?.last_name].filter(part=>typeof part==='string').join(' '),100);
      const known=from?.id===undefined||from?.id===null?undefined:byAccount.get(appAccount(app,String(from.id))??'');
      const words=[value?.text,...item.derivatives.map(derivative=>(derivative.value as any)?.text)].filter(text=>typeof text==='string'&&text.trim()).join('\n');
      const text=cut(words,limit);if(text)seen.push(text);if(name)seen.push(name);
      const reaction=kind==='message_reaction'&&Array.isArray(message.new_reaction)?message.new_reaction.map((entry:any)=>typeof entry?.emoji==='string'?entry.emoji:'').filter(Boolean).slice(0,5):[];
      return {...(name?{from:name}:{}),...(known?{person:known}:{}),...(text?{text}:{}),...(kind==='edited_message'||kind==='edited_channel_post'?{edited:true}:{}),...(reaction.length?{reaction}:{})};
    };
    const own=context.observations.find(item=>item.source.id===source.reference.id);
    if(!own)return {skip:'no_words'};
    // The message an update is about, by the app's own id: an edited message comes as each of its versions, and the newest is read.
    const messageOf=(item:PreparedLearningContext['observations'][number])=>{
      const payload=(item.value as any)?.payload??{},message=payload.message??payload.edited_message??payload.channel_post??payload.edited_channel_post??payload.message_reaction;
      return message?.message_id===undefined||message?.message_id===null?null:String(message.message_id);
    };
    const editedAt=(item:PreparedLearningContext['observations'][number])=>{const payload=(item.value as any)?.payload??{};return Number((payload.edited_message??payload.edited_channel_post)?.edit_date??0)||0;};
    const newest=(items:PreparedLearningContext['observations'])=>{
      const kept=new Map<string,PreparedLearningContext['observations'][number]>();
      for(const item of items){const key=messageOf(item)??item.source.id,held=kept.get(key);if(!held||editedAt(item)>=editedAt(held))kept.set(key,item);}
      return [...kept.values()];
    };
    const earlier=new Set(context.earlier??[]),replied=new Set(context.replied_to??[]);
    let message:Record<string,unknown>=brief(own,4000),list:ListKept|null=null;
    const event=checklistOf((own.value as any)?.payload);
    if(event) {
      // An update of the list older than one already read says nothing new.
      if(state&&(event.what==='posted'||event.what==='edited')&&state.version>event.version)return {skip:'list_read_newer'};
      const known=state?.items??{},byTitle=new Map<string,AutoView['tasks']>();
      for(const task of view.tasks){const key=fold(task.title);byTitle.set(key,[...byTitle.get(key)??[],task]);}
      // The task an item stands for: the one an earlier read kept, else the only task, or the only open one, titled with the item's own words.
      const taskOf=(item:ListItem):string|null=>{
        const held=known[item.id]?.task;if(held&&taskName.has(held))return held;
        const same=byTitle.get(fold(item.text))??[],open=same.filter(task=>task.state==='open');
        return same.length===1?same[0]!.id:open.length===1?open[0]!.id:null;
      };
      // A list never read before is read whole, whichever update shows it first; a notice still says what was just done.
      const whole=event.what==='posted'||!state;
      const ticked=new Set(event.ticked),unticked=new Set(event.unticked),added=new Set(event.added);
      const now=(item:ListItem):string|null=>event.what==='ticks'?ticked.has(item.id)?'ticked':unticked.has(item.id)?'unticked':null
        :event.what==='added'?added.has(item.id)&&!known[item.id]?'added':null
        :whole?null:!known[item.id]?'added':known[item.id]!.h!==itemHash(item.text)?'renamed':null;
      const kept:ListKept={message:event.message,version:Math.max(event.version,state?.version??0),items:{},fresh:{}};
      const items=event.items.map((item,spot)=>{
        const task=taskOf(item),did=now(item),who=item.by?byAccount.get(appAccount(app,item.by.id)??''):undefined;
        kept.items[item.id]={h:itemHash(item.text),task,n:spot};
        // Only an item this read is about can get its task: every item of a list read whole, else the ones just touched.
        let fresh:string|undefined;
        if(!task&&(whole||did)){fresh='n'+(Object.keys(kept.fresh).length+1);kept.fresh[fresh]={item:item.id,title:item.text};}
        seen.push(item.text);if(item.by?.name)seen.push(item.by.name);
        return {text:item.text,done:item.done,...(item.done&&item.by?.name?{done_by:item.by.name}:{}),...(item.done&&who?{done_by_person:who}:{}),
          ...(task?{task:taskName.get(task)}:fresh?{new:fresh}:{}),...(did?{now:did}:{})};
      });
      // Items an edit took off the list, by the task each stood for.
      const present=new Set(event.items.map(item=>item.id));
      const removed=event.what==='edited'&&state?Object.entries(known).filter(([item,held])=>!present.has(item)&&held.task&&taskName.has(held.task)).map(([,held])=>({task:taskName.get(held.task!)})):[];
      // An edit that changed no item's words, such as a tick, which its own notice tells, leaves nothing to read.
      if(!whole&&!removed.length&&!items.some(item=>'now' in item))return {skip:'list_unchanged'};
      if(event.title)seen.push(event.title);
      const {text:_text,...rest}=message as {text?:unknown};
      message={...rest,checklist:{...(event.title?{title:event.title}:{}),...(whole?{posted:true}:{}),items,...(removed.length?{removed}:{})}};
      list=kept;
    }
    const others=context.observations.filter(item=>item.source.id!==source.reference.id);
    const before=newest(others.filter(item=>earlier.has(item.source.id))).map(item=>brief(item,300));
    const answers=newest(others.filter(item=>replied.has(item.source.id))).map(item=>brief(item,600));
    // A reaction is read with the message it is on.
    const on='reaction' in message?messageOf(own):null;
    const about=on===null?[]:newest(others.filter(item=>!('message_reaction' in ((item.value as any)?.payload??{}))&&messageOf(item)===on))
      .map(item=>brief(item,600)).filter(item=>'text' in item);
    // A message with no words, and a reaction on nothing Nocheh can read, say nothing about a task.
    if(!('text' in message)&&!('checklist' in message)&&!('reaction' in message&&about.length))return {skip:'no_words'};
    const place=chats.get(space),group=place?.kind==='topic'?chats.get(chats.parentOf(space)??''):place;
    // The other tasks' titles fit a share of the question: the reader counts a letter outside ASCII as six.
    const titled:{id:string;title:string;closed?:true}[]=[];let room=OTHER_TITLES_ROOM;
    for(const task of view.tasks) {
      if(!task.brief)continue;
      const title=cut(task.title,80),size=40+[...title].reduce((sum,char)=>sum+(char.charCodeAt(0)<128?1:6*char.length),0);
      if(size>room)break;
      room-=size;titled.push({id:taskName.get(task.id)!,title,...(task.state==='open'?{}:{closed:true as const})});
    }
    const payload={
      project,group:group?.title??null,topic:place?.kind==='topic'?place.title??null:null,
      stages:view.stages.map(stage=>({id:stage.id,name:stage.name,kind:stage.category})),
      priorities:view.priorities.map(priority=>({level:priority.level,name:priority.name})),
      people:view.people.map(person=>({id:personName.get(person.id),name:person.name})),
      // The day a spoken day ("tomorrow", "by Friday") is worked out from, in the owner's time zone.
      today:view.today+' ('+['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][new Date(view.today+'T00:00:00Z').getUTCDay()]+')',
      tasks:view.tasks.filter(task=>!task.brief).map(task=>({id:taskName.get(task.id),title:task.title,stage:task.status,priority:task.priority,
        waits_on:task.assignees.map(person=>personName.get(person)).filter(Boolean),blocked_by:task.blocked_by.map(other=>taskName.get(other)).filter(Boolean),
        ...(task.due?{due:task.due}:{}),
        ...(task.group===space?{here:true}:task.group?{place:chats.get(task.group)?.title??null}:{}),...(task.tracks_topic&&task.group===space?{tracks_this_topic:true}:{})})),
      // The project's other tasks, by title alone: enough to find one a message is about before a new one is added.
      ...(titled.length?{other_tasks:titled}:{}),
      earlier:before,...(answers.length?{replies_to:answers}:{}),...(about.length?{about}:{}),message,
    };
    return {payload,aliases,seen,list};
  }

  /** Asks the model, with no tools, under the filter's kind of one-time key, the owner's (ADR-0305), closed when the call returns. */
  private async ask(id:string,space:string,binding:{generation:string;epoch:number},payload:Record<string,unknown>,seen:string[]):Promise<Asked[]> {
    const s=this.s;
    if(s.serviceToken.length<24)throw new HttpError(503,'runtime_signing_unavailable');
    const actor:Reader={admin:false,scope:null,space,turnEvent:id,purpose:'filter',generation:binding.generation,guard_epoch:binding.epoch};
    // The messages' words were read through the secret check already; everything else in the question is checked here.
    await s.prepared.allow(actor,seen);
    const checked=await s.prepared.prepare(actor,payload,s.detect) as Record<string,unknown>,subject='task-read:'+id;
    const credential=await s.prepared.audience.turn(s.serviceToken,actor,id,Date.now()+180000,{kind:'filter',subject,attempt:randomBytes(8).toString('hex'),person:'owner'});
    let response:Record<string,unknown>;
    try{response=await s.call('tasks.read',{question:checked,archive_credential:credential},120000);}
    finally{await closeSubject(s.control,'filter',subject,'filter_finished');}
    return readAnswer(response);
  }

  /** Each change the reader is sure of is written as Nocheh's; the others, and any the list refuses, are kept for the owner. */
  private async apply(id:string,project:string,space:string,sender:Sender,view:AutoView,aliases:Aliases,asked:Asked[],list:ListKept|null=null):Promise<Outcome> {
    const applied:ReadChange[]=[],unsure:ReadChange[]=[],tasks=new Map(view.tasks.map(task=>[task.id,task]));
    const people=new Map(view.people.map(person=>[person.id,person.name])),titles=new Map(view.tasks.map(task=>[task.id,task.title]));
    const writer=sender.actor.kind==='owner'?{owner:true as const}:{account:sender.account,name:sender.actor.kind==='member'?sender.actor.name??null:null};
    let added=0;const made=new Set<string>(),touched=new Set<string>();
    // A to-do list may change one task per item; any other message at most READ_CHANGES.
    for(const [index,change] of asked.slice(0,list?LIST_ITEMS:READ_CHANGES).entries()) {
      // A list item with no task yet: its task is new, titled with the item's own words, and added once. A "new" titled
      // with such an item's words is that item's task under another name.
      const fresh=!list?undefined:change.task==='new'?Object.values(list.fresh).find(entry=>fold(entry.title)===fold(change.title)):list.fresh[change.task];
      const target=change.task==='new'||fresh?null:aliases.tasks[change.task],task=target?tasks.get(target):undefined;
      // A task or an item the question did not hold, or a field that names nothing it held, is the model's mistake: dropped.
      // So is a task of the model's own in a list read: a list brings no new work but its items.
      if(change.task!=='new'&&!fresh&&!task||fresh&&made.has(fresh.item)||list&&change.task==='new'&&!fresh)continue;
      if(fresh)made.add(fresh.item);
      const fields:ReadChange['fields']={},body:Record<string,unknown>={};
      let wrong=false;
      if(fresh){fields.title=fresh.title;body.title=fresh.title;}
      for(const field of change.set) {
        if(fresh&&field==='title')continue;
        if(field==='title'){const title=cut(change.title,300);if(!title)wrong=true;else{fields.title=title;body.title=title;}}
        else if(field==='stage'){if(!view.stages.some(stage=>stage.id===change.stage))wrong=true;else{fields.stage=change.stage;body.status=change.stage;}}
        else if(field==='priority'){if(change.priority<0||change.priority>4)wrong=true;else{fields.priority=change.priority;body.priority=change.priority;}}
        else if(field==='waits_on'){const people=change.waits_on.map(name=>aliases.people[name]);if(people.some(person=>!person))wrong=true;else{fields.waits_on=people as string[];body.assignees=people;}}
        else if(field==='due'){if(!isDay(change.due))wrong=true;else{fields.due=change.due;body.due_on=change.due;}}
        else {const others=change.blocked_by.map(name=>aliases.tasks[name]);if(others.some(other=>!other||other===target))wrong=true;else{fields.blocked_by=others as string[];body.blocked_by=others;}}
      }
      if(wrong||!task&&!fields.title)continue;
      // What the task already says is no change.
      if(task) {
        if(fields.title===task.title){delete fields.title;delete body.title;}
        if(fields.stage===task.status){delete fields.stage;delete body.status;}
        if(fields.priority===task.priority){delete fields.priority;delete body.priority;}
        if(fields.waits_on&&[...fields.waits_on].sort().join()===[...task.assignees].sort().join()){delete fields.waits_on;delete body.assignees;}
        if(fields.blocked_by&&[...fields.blocked_by].sort().join()===[...task.blocked_by].sort().join()){delete fields.blocked_by;delete body.blocked_by;}
        if(fields.due===task.due){delete fields.due;delete body.due_on;}
        // A message the reader is sure is about a task, with nothing of it to change, still shows the task is alive (ADR-0411).
        if(!Object.keys(body).length){if(change.sure&&!sender.readOnly)touched.add(task.id);continue;}
      }
      const shown:NonNullable<ReadChange['shown']>={...(fields.stage?{stage:view.stages.find(stage=>stage.id===fields.stage)?.name??fields.stage}:{}),
        ...(fields.waits_on?{waits_on:fields.waits_on.map(person=>people.get(person)??'Someone')}:{}),...(fields.blocked_by?{blocked_by:fields.blocked_by.map(other=>titles.get(other)??'A task')}:{})};
      const entry:ReadChange={task:target??null,title:task?.title??fields.title!,created:!task,fields,why:change.why,...(Object.keys(shown).length?{shown}:{})};
      // Someone who may only read tasks changes none: what their message says waits for the owner.
      if(!change.sure||sender.readOnly){unsure.push(sender.readOnly&&change.sure?{...entry,problem:'sender_reads_only'}:entry);continue;}
      if(!task&&!fresh&&++added>READ_NEW){unsure.push({...entry,problem:'too_many_new_tasks'});continue;}
      try {
        const written=await this.s.tasks.autoApply({event:id,project,group:space,writer},{key:task?task.id:fresh?'item:'+fresh.item:'new:'+index,task:task?.id??null,...(task?{revision:task.revision}:{}),body});
        applied.push({...entry,task:written.id});
        // The item stands for its new task from now on, whatever either is renamed to.
        if(fresh&&list!.items[fresh.item])list!.items[fresh.item]!.task=written.id;
        // A later change of the same message to the same task builds on this one.
        if(task)tasks.set(task.id,{...task,revision:written.revision});
      } catch(error) {
        if(!(error instanceof HttpError)||error.status>=500)throw error;
        // The same change again after a pass that died is already in the list; anything else the list refused waits for the owner.
        if(error.code==='task_operation_conflict')continue;
        unsure.push({...entry,problem:/^[a-z][a-z0-9_]{0,59}$/.test(error.code)?error.code:'refused'});
      }
    }
    await this.s.tasks.autoTouch(project,[...touched].filter(task=>!applied.some(entry=>entry.task===task)));
    return {state:'done',applied,unsure};
  }
}
