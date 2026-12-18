/**
 * A group's status message (ADR-0396): one message in a project's group that lists the group's open tasks by stage, as
 * that project's chats see them, pinned and then edited in place as the tasks change. The owner turns it on for one
 * group at a time; without that, Nocheh sends nothing. The text holds the project's name, the owner's stage and
 * priority names, the tasks' titles, the people they wait on, and two words the owner can change (ADR-0409).
 *
 * The message carries one button, "Open board" (ADR-0398): a link that opens the bot's main Mini App, the members'
 * page, on the Board of the group's project. It comes with the message, with no switch of its own (ADR-0402), and
 * shows only while the bot has a main Mini App, which the owner sets once in BotFather.
 */
import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {boardLink} from '../board-link.js';
import {HttpError,object} from '../http.js';
import {labeledLines,ownerPrompts,taskGroupTexts} from '../prompts.js';
import type {RuntimeCall} from '../runtime.js';
import {identityCache} from '../telegram-addressing.js';
import {currentChats} from './chats.js';
import type {TaskRepository} from './tasks.js';

/**
 * One row per group the owner ever turned a status message on for. `wanted` is the owner's switch. `message_id` is the
 * message in Telegram, `shown` the digest of the text it holds, with its bold stretches and its button, `pinned` whether
 * Telegram pinned it. `problem` is why
 * the last try changed nothing: Telegram refused it (no_permission, refused), or a new message's answer never came
 * (unconfirmed), which is never sent again until the owner turns the switch off and on. `seq` names each request
 * once: it grows with every answer Telegram gave and every turn of the switch. `failed` counts refusals in a row.
 */
export const taskStatusSchema=`
CREATE TABLE IF NOT EXISTS task_status_messages(
  group_id text PRIMARY KEY,
  wanted boolean NOT NULL DEFAULT true,
  message_id bigint CHECK(message_id>0),
  shown text,
  pinned boolean NOT NULL DEFAULT false,
  problem text CHECK(problem IN ('no_permission','refused','unconfirmed')),
  seq integer NOT NULL DEFAULT 0 CHECK(seq>=0),
  failed integer NOT NULL DEFAULT 0 CHECK(failed>=0),
  asked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;

/** How many tasks a status message lists before it only counts the rest. */
export const STATUS_TASKS=30;
/** Telegram takes 4096 UTF-16 units in a message; a status message stays under this. */
const STATUS_LENGTH=4000;

export type StatusState='off'|'waiting'|'shown'|'not_pinned'|'no_permission'|'refused'|'unconfirmed';
export type StatusGroup={id:string;name:string|null;on:boolean;state:StatusState};
/** `app`: whether the bot has a main Mini App for the button to open; null while Telegram has not said. */
export type StatusList={groups:StatusGroup[];app:boolean|null};
/** Telegram shows a button's label on one line; a longer one is cut. */
const BUTTON_LENGTH=40;
/** How often Nocheh asks Telegram again to pin a message it could not pin, until the bot has the right. */
const REPIN_MINUTES=10;
/** `handles`: the Telegram username of someone a task waits on, by the name the task shows them under. */
export type StatusView={stages:readonly {id:string;name:string}[];priorities:readonly {level:number;name:string}[];tasks:readonly any[];more:boolean;
  handles?:Readonly<Record<string,string>>;
  /** How many open tasks of the list are in its backlog, which the message only counts (ADR-0410). */
  backlog?:number};
/** A task's second line starts under its title's first letter. */
const DETAIL_INDENT='   ';

const cut=(text:unknown,max:number):string=>{
  const chars=[...String(text??'').replace(/\s+/g,' ').trim()];
  return chars.length>max?chars.slice(0,max-1).join('')+'…':chars.join('');
};

/** A stretch of a status message that Telegram shows in bold: `offset` and `length` count UTF-16 units, as Telegram does. */
export type StatusBold={type:'bold';offset:number;length:number};
/** The owner's words a status message needs (tasks.group_texts): before the tasks that block one, for an empty list,
 * and before the count of the backlog. */
export type StatusWords={blocked:string;none:string;backlog:string};

/**
 * A group's status message (ADR-0409): the project's name in bold, then each stage that holds a task, in board order,
 * its name in bold, with its tasks, highest priority first. A task has a line with its title and, when there is more
 * to say, a second line under it: who it waits on (up to three, then how many more), the name of its priority when
 * that is one of the two highest, and after the owner's word the open tasks that block it (up to two). With `mention`,
 * someone the view knows a Telegram username for is written as @username, which Telegram links to them; anyone else,
 * and everyone without `mention`, by the name the project's chats see. Past STATUS_TASKS tasks, or Telegram's length,
 * a line counts the rest. A group with no open task shows the owner's word for that. The list holds the current tasks
 * only: when open tasks wait in the backlog, the last line is the owner's word for it and how many (ADR-0410). The
 * only signs are the list's bullets.
 */
export function statusMessage(project:string,view:StatusView,words:StatusWords,mention=false):{text:string;entities:StatusBold[]} {
  const head=cut(project,100)||'-',handles=mention?view.handles??{}:{};
  const who=(name:unknown):string=>typeof name==='string'&&Object.hasOwn(handles,name)?'@'+handles[name]:cut(name,40);
  const detail=(task:any):string=>{
    const names=(Array.isArray(task.assignees)?task.assignees:[]).map((item:any)=>who(item?.name)).filter(Boolean) as string[];
    const hidden=Math.max(names.length-3,0)+(Number(task.assignees_other)||0);
    const waits=names.length||hidden?[...names.slice(0,3),...(hidden?['+'+hidden]:[])].join(', '):'';
    const level=Number(task.priority),named=level>=3?cut(view.priorities.find(item=>item.level===level)?.name,30):'';
    const blockers=(Array.isArray(task.blocked_by)?task.blocked_by:[]).filter((item:any)=>item?.state==='open');
    const blocked=blockers.length?[cut(words.blocked,40),[...blockers.slice(0,2).map((item:any)=>cut(item.title,40)),...(blockers.length>2?['+'+(blockers.length-2)]:[])].join(', ')].filter(Boolean).join(' '):'';
    return [waits,named,blocked].filter(Boolean).join(' · ');
  };
  const build=(count:number):{text:string;entities:StatusBold[]}=>{
    const shown=view.tasks.slice(0,count),lines:{text:string;bold?:true}[]=[{text:head,bold:true}];
    const backlog=Math.max(Math.trunc(Number(view.backlog)||0),0);
    if(!view.tasks.length&&!backlog)lines.push({text:''},{text:cut(words.none,100)||'-'});
    for(const stage of view.stages) {
      const here=shown.filter(task=>task.status===stage.id);
      if(!here.length)continue;
      lines.push({text:''},{text:cut(stage.name,60)||'-',bold:true});
      for(const task of here) {
        const more=detail(task);
        lines.push({text:'• '+cut(task.title,80)},...(more?[{text:DETAIL_INDENT+more}]:[]));
      }
    }
    const rest=view.tasks.length-shown.length;
    if(rest>0||view.more)lines.push({text:''},{text:'+'+rest+(view.more?'+':'')});
    if(backlog)lines.push({text:''},{text:(cut(words.backlog,40)||'-')+': '+backlog});
    const entities:StatusBold[]=[];
    let offset=0;
    for(const line of lines) {
      if(line.bold)entities.push({type:'bold',offset,length:line.text.length});
      offset+=line.text.length+1;
    }
    return {text:lines.map(line=>line.text).join('\n'),entities};
  };
  for(let count=Math.min(view.tasks.length,STATUS_TASKS);;count--) {
    const made=build(count);
    if(made.text.length<=STATUS_LENGTH||count===0)return made;
  }
}

/** The same list in plain text, people by name: the reply to /status (ADR-0399), a new message that mentions nobody. */
export const statusText=(project:string,view:StatusView,words:StatusWords):string=>statusMessage(project,view,words).text;

/** The owner's words for a status message, from the saved tasks.group_texts. */
export const statusWords=(texts:Record<string,string|undefined>):StatusWords=>({blocked:texts.blocked??'',none:texts.none??'',backlog:texts.backlog??''});

const stateOf=(row:any):StatusState=>row?.wanted!==true?'off':row.problem?row.problem as StatusState:row.message_id===null?'waiting':row.pinned===true?'shown':'not_pinned';

export class TaskStatusRepository {
  private readonly identity;
  constructor(private readonly control:pg.Pool,private readonly tasks:Pick<TaskRepository,'seenIn'>,private readonly call?:RuntimeCall) {
    this.identity=call?identityCache(()=>call('telegram.identity',{app:'telegram'},5000)):async()=>null;
  }

  /**
   * The Telegram groups of one project that Nocheh is on in, each with the owner's switch and what became of its
   * status message, and whether the bot has a main Mini App for the message's button to open
   * (GET /v1/tasks/status-messages?scope=<project>, or ?group=<group> for that one group alone).
   */
  async list(principal:Reader,input:{scope?:string|null;group?:string|null}={}):Promise<StatusList> {
    admin(principal);
    // One group, for its own page: its project is looked up here, so the page asks one question (ADR-0402).
    if(input.group!=null) {
      const group=input.group;
      if(typeof group!=='string'||!group||group.length>200)throw new HttpError(400,'invalid_status_message');
      const project=(await this.control.query(`SELECT project_id FROM project_assignments WHERE space_id=$1 AND mode='assigned'`,[group])).rows[0]?.project_id;
      const all=project?await this.answer(project):{groups:[],app:null};
      return {...all,groups:all.groups.filter(row=>row.id===group)};
    }
    const project=input.scope??'';
    if(!/^[a-f0-9]{64}$/.test(project))throw new HttpError(400,'invalid_task_scope');
    return this.answer(project);
  }

  private async answer(project:string):Promise<StatusList> {
    const [groups,identity]=await Promise.all([this.groups(project),this.identity()]);
    return {groups,app:identity?.username?identity.main_app===true:null};
  }

  private async groups(project:string):Promise<StatusGroup[]> {
    const chats=await currentChats();
    const rows=(await this.control.query(`SELECT a.space_id,m.wanted,m.message_id,m.pinned,m.problem FROM project_assignments a
      JOIN projects p ON p.id=a.project_id AND p.state='active' LEFT JOIN task_status_messages m ON m.group_id=a.space_id
      WHERE a.project_id=$1 AND a.mode='assigned' ORDER BY a.space_id`,[project])).rows;
    return rows.flatMap(row=>{
      const chat=chats.get(row.space_id);
      if(!chat||chat.kind!=='group'||!chats.served(chat.id)||!chats.appIds(chat.id,'telegram'))return [];
      return [{id:chat.id,name:chat.title??null,on:row.wanted===true,state:stateOf(row)}];
    }).sort((a,b)=>(a.name??'').localeCompare(b.name??'')||a.id.localeCompare(b.id));
  }

  /**
   * The owner turns one group's status message on or off (POST /v1/tasks/status-messages {group, on}). Only a
   * Telegram group of an active project that Nocheh is on in. A turn starts a new page: an earlier refusal is
   * forgotten and the next pass asks Telegram again. Off removes the message on the next pass.
   */
  async set(principal:Reader,body:unknown):Promise<StatusList> {
    admin(principal);
    const input=object(body);
    if(Object.keys(input).some(field=>!['group','on','operation_id'].includes(field))||typeof input.group!=='string'||typeof input.on!=='boolean')
      throw new HttpError(400,'invalid_status_message');
    const found=(await this.control.query(`SELECT a.project_id FROM project_assignments a JOIN projects p ON p.id=a.project_id AND p.state='active'
      WHERE a.space_id=$1 AND a.mode='assigned'`,[input.group])).rows[0];
    const chats=await currentChats(),chat=chats.get(input.group);
    if(!found||!chat||chat.kind!=='group'||!chats.served(chat.id)||!chats.appIds(chat.id,'telegram'))throw new HttpError(404,'status_group_not_found');
    await this.control.query(`INSERT INTO task_status_messages(group_id,wanted) VALUES($1,$2) ON CONFLICT(group_id) DO UPDATE
      SET wanted=$2,problem=NULL,failed=0,asked_at=NULL,seq=task_status_messages.seq+1,updated_at=now()
      WHERE task_status_messages.wanted IS DISTINCT FROM $2 OR task_status_messages.problem IS NOT NULL`,[chat.id,input.on]);
    return this.answer(found.project_id);
  }

  /**
   * One pass (worker stage `status`): each wanted group's message is sent, or edited when its text changed, and each
   * message nobody wants any more is removed: the owner turned it off, or its group left its project. A group Nocheh
   * is not on in now is left as it is until it is. A refusal is asked again later: after ten minutes, then twice as
   * long each time, up to six hours. Returns how many requests were made.
   *
   * The message has its button while the bot has a main Mini App: the link opens the Board of the group's project.
   * The message is edited when the button appears, changes or goes. While Telegram has not said which bot this is, a
   * group waits: its button is never taken away on a guess.
   */
  async show():Promise<number> {
    if(!this.call)return 0;
    const rows=(await this.control.query(`SELECT m.group_id,m.wanted,m.message_id,m.shown,m.seq,a.project_id,p.name AS project,
        NOT m.pinned AND m.asked_at<now()-interval '${REPIN_MINUTES} minutes' AS repin FROM task_status_messages m
      LEFT JOIN project_assignments a ON a.space_id=m.group_id AND a.mode='assigned' LEFT JOIN projects p ON p.id=a.project_id AND p.state='active'
      WHERE m.problem IS NULL OR m.problem<>'unconfirmed' AND m.asked_at<now()-least(interval '10 minutes'*power(2,greatest(m.failed,1)-1),interval '6 hours')
      ORDER BY m.group_id LIMIT 200`)).rows;
    if(!rows.length)return 0;
    const chats=await currentChats();
    // Read at most once a pass.
    let bot:Awaited<ReturnType<typeof this.identity>>|undefined,texts:Record<string,string>|undefined;
    let asked=0;
    for(const row of rows) {
      const chat=chats.get(row.group_id),address=chat?.kind==='group'&&chats.served(chat.id)?chats.appIds(chat.id,'telegram'):null;
      const wanted=row.wanted===true&&typeof row.project==='string',message=row.message_id===null?null:Number(row.message_id);
      // Once nothing is left in Telegram the row goes.
      if(!wanted&&message===null) {
        await this.control.query('DELETE FROM task_status_messages WHERE group_id=$1 AND seq=$2',[row.group_id,row.seq]);
        continue;
      }
      if(!address)continue;
      const id=digest(canonical(['status-message-v1',row.group_id,Number(row.seq)]));
      let text:string|null=null,shown:string|null=null,button:{text:string;url:string}|null=null,repin=false,bold:StatusBold[]=[];
      if(wanted) {
        const view=await this.tasks.seenIn(row.project_id,row.group_id);
        texts??=labeledLines(taskGroupTexts,(await ownerPrompts(this.control))['tasks.group_texts']);
        // The message is edited in place, so a person it names is written as a mention (ADR-0409).
        ({text,entities:bold}=statusMessage(row.project,view,statusWords(texts),true));
        if(bot===undefined)bot=await this.identity();
        if(!bot?.username)continue;
        const label=[...texts.board!.trim()].slice(0,BUTTON_LENGTH).join('').trim();
        if(bot.main_app)button={text:label,url:boardLink(bot.username,{tab:'board',project:row.project_id})};
        shown=digest(canonical([text,bold,button]));
        // A message Telegram would not let Nocheh pin is pinned later, by itself, once the bot has the right (ADR-0403).
        // While its text is unchanged that ask says so (`same`), and no edit is sent with it (ADR-0407).
        repin=message!==null&&row.repin===true;
        if(message!==null&&shown===row.shown&&!repin)continue;
      }
      asked++;
      let result:Record<string,unknown>;
      try{result=await this.call('telegram.pinned_status',{id,chat_id:address.chat,...(message!==null?{message_id:message}:{}),...(text!==null?{text,...(bold.length?{entities:bold}:{})}:{remove:true}),...(button?{button}:{}),...(repin?{pin:true,...(shown===row.shown?{same:true}:{})}:{})},30000);}
      catch{continue;}
      // Each answer is written only over the row it was asked for: a turn of the switch meanwhile starts over.
      const mine=[row.group_id,row.seq];
      // A message nobody wants is forgotten once Telegram answered, whatever it said: it is gone, or cannot be reached.
      if(!wanted) {
        if(result.state==='done'||result.state==='failed')await this.control.query('DELETE FROM task_status_messages WHERE group_id=$1 AND seq=$2',mine);
      }
      else if(result.state==='done'&&Number.isSafeInteger(result.message_id))await this.control.query(`UPDATE task_status_messages SET message_id=$3,shown=$4,
        pinned=CASE WHEN $5::boolean IS NULL THEN pinned ELSE $5::boolean END,problem=NULL,failed=0,seq=seq+1,asked_at=now(),updated_at=now() WHERE group_id=$1 AND seq=$2`,
        [...mine,result.message_id,shown,typeof result.pinned==='boolean'?result.pinned:null]);
      else if(result.state==='failed')await this.control.query(`UPDATE task_status_messages SET problem=$3,failed=failed+1,seq=seq+1,asked_at=now(),updated_at=now()
        WHERE group_id=$1 AND seq=$2`,[...mine,result.error_code==='no_permission'?'no_permission':'refused']);
      else if(result.state==='ambiguous')await this.control.query(`UPDATE task_status_messages SET problem='unconfirmed',asked_at=now(),updated_at=now()
        WHERE group_id=$1 AND seq=$2`,mine);
    }
    return asked;
  }
}
