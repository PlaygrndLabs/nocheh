/**
 * A group's status message (ADR-0396): one message in a project's group that lists the group's open tasks, as that
 * project's chats see them, pinned and then edited in place as the tasks change. The owner turns it on for one group at
 * a time; without that, Nocheh sends nothing. It is a Telegram rich message grouped by whose turn it is (ADR-0449): it
 * holds the project's name, the owner's stage and priority names, the tasks' titles, the people they wait on, the tasks
 * done lately, and words the owner can change (ADR-0409).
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
 * message in Telegram, `shown` the digest of the rich message it holds with its button, `rich` whether it was sent as a
 * rich message (ADR-0449), `pinned` whether Telegram pinned it. `problem` is why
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
ALTER TABLE task_status_messages ADD COLUMN IF NOT EXISTS rich boolean NOT NULL DEFAULT false;
`;

/** How many tasks a status message or the reply to /status lists before it only counts the rest. */
export const STATUS_TASKS=30;
/** Telegram takes 4096 UTF-16 units in a message; the reply to /status stays under this. */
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
  backlog?:number;
  /** The tasks done in the last seven days, newest first, which the pinned list folds (ADR-0449); `doneMore` when there
   * may be more of them than it read. */
  done?:readonly any[];doneMore?:boolean};
/** A task's second line starts under its title's first letter. */
const DETAIL_INDENT='   ';

const cut=(text:unknown,max:number):string=>{
  const chars=[...String(text??'').replace(/\s+/g,' ').trim()];
  return chars.length>max?chars.slice(0,max-1).join('')+'…':chars.join('');
};

/** The owner's words a status message needs (tasks.group_texts): before the tasks that block one, for an empty list,
 * before the count of the backlog, and, in the pinned list (ADR-0449), after its count of open tasks, around the name of
 * whose turn it is, over the tasks that wait on no one, before the others a task waits on, and over the tasks done lately. */
export type StatusWords={blocked:string;none:string;backlog:string;open:string;turn:string;nobody:string;with:string;done:string};

/**
 * The reply to /status (ADR-0399, ADR-0409): the project's name, then each stage that holds a task, in board order, with
 * its tasks, highest priority first. A task has a line with its title and, when there is more to say, a second line under
 * it: who it waits on by name (up to three, then how many more), the name of its priority when that is one of the two
 * highest, and after the owner's word the open tasks that block it (up to two). Past STATUS_TASKS tasks, or Telegram's
 * length, a line counts the rest. A group with no open task shows the owner's word for that. When open tasks wait in the
 * backlog, the last line is the owner's word for it and how many (ADR-0410). A new message that mentions nobody: plain
 * text, people by name.
 */
export function statusText(project:string,view:StatusView,words:StatusWords):string {
  const head=cut(project,100)||'-';
  const detail=(task:any):string=>{
    const names=(Array.isArray(task.assignees)?task.assignees:[]).map((item:any)=>cut(item?.name,40)).filter(Boolean) as string[];
    const hidden=Math.max(names.length-3,0)+(Number(task.assignees_other)||0);
    const waits=names.length||hidden?[...names.slice(0,3),...(hidden?['+'+hidden]:[])].join(', '):'';
    const level=Number(task.priority),named=level>=3?cut(view.priorities.find(item=>item.level===level)?.name,30):'';
    const blockers=(Array.isArray(task.blocked_by)?task.blocked_by:[]).filter((item:any)=>item?.state==='open');
    const blocked=blockers.length?[cut(words.blocked,40),[...blockers.slice(0,2).map((item:any)=>cut(item.title,40)),...(blockers.length>2?['+'+(blockers.length-2)]:[])].join(', ')].filter(Boolean).join(' '):'';
    return [waits,named,blocked].filter(Boolean).join(' · ');
  };
  const build=(count:number):string=>{
    const shown=view.tasks.slice(0,count),lines:string[]=[head];
    const backlog=Math.max(Math.trunc(Number(view.backlog)||0),0);
    if(!view.tasks.length&&!backlog)lines.push('',cut(words.none,100)||'-');
    for(const stage of view.stages) {
      const here=shown.filter(task=>task.status===stage.id);
      if(!here.length)continue;
      lines.push('',cut(stage.name,60)||'-');
      for(const task of here) {
        const more=detail(task);
        lines.push('• '+cut(task.title,80),...(more?[DETAIL_INDENT+more]:[]));
      }
    }
    const rest=view.tasks.length-shown.length;
    if(rest>0||view.more)lines.push('','+'+rest+(view.more?'+':''));
    if(backlog)lines.push('',(cut(words.backlog,40)||'-')+': '+backlog);
    return lines.join('\n');
  };
  for(let count=Math.min(view.tasks.length,STATUS_TASKS);;count--) {
    const made=build(count);
    if(made.length<=STATUS_LENGTH||count===0)return made;
  }
}

/** Rich text as Telegram's rich messages take it (InputRichMessage.blocks, Bot API 10.2): a string, a list of rich texts,
 * or one of the few kinds a status message uses around one. The Telegram service accepts these kinds only (ADR-0449). */
export type RichText=string|RichText[]|{type:'bold'|'italic'|'code';text:RichText}|{type:'mention';text:string;username:string}
  |{type:'url';text:string;url:string};
export type RichBlock={type:'heading';size:number;text:RichText}|{type:'paragraph'|'footer';text:RichText}
  |{type:'list';items:{blocks:RichBlock[]}[]}|{type:'details';summary:RichText;blocks:RichBlock[]};
/** A group's pinned list as one rich message (ADR-0449): blocks only, never HTML or Markdown, so a title can hold any character. */
export type StatusArticle={blocks:RichBlock[]};

/** A rich message holds up to 32,768 characters and 500 blocks (Bot API 10.1); a status message stays well under both. */
const ARTICLE_LENGTH=16000,ARTICLE_BLOCKS=400;
/** How many tasks done lately the folded part lists before it only counts the rest. */
const DONE_TASKS=15;
/** A title shows this many characters at most; a longer one is cut, between its links and never inside one. */
const TITLE_LENGTH=200;
/** A link shows its own address; past this many characters, its start and its end. */
const LINK_LENGTH=40;
/** A web address in a title, in plain ASCII as the Telegram service accepts one (ADR-0449); a closing sign right after it
 * is the sentence's, not the address's. Any other address stays words, which Telegram may still link by itself. */
const ADDRESS=/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%]+/gi;
const USERNAME=/^[A-Za-z0-9_]{3,32}$/;

/** An address as a link shows it: without its scheme, a first "www." and a last slash. */
export const bareAddress=(url:string):string=>url.replace(/^https?:\/\//i,'').replace(/^www\./i,'').replace(/\/+$/,'');
/**
 * What a link in the pinned list shows (ADR-0449): its own address, never other words, so the place a person sees is the
 * place they open. A long one shows its host and the last two parts of its path around "…", or its start alone.
 */
export function linkLabel(url:string):string {
  const bare=bareAddress(url),chars=[...bare];
  if(chars.length<=LINK_LENGTH)return bare;
  // The host with its slash, "…", then the last two parts of the path, when something lies between them.
  const slash=bare.indexOf('/'),last=bare.lastIndexOf('/'),from=last>0?bare.lastIndexOf('/',last-1):-1;
  if(slash>0&&from>slash+1) {
    const head=bare.slice(0,slash+1),tail=bare.slice(from);
    if([...head].length<=LINK_LENGTH&&[...tail].length<=30)return head+'…'+tail;
  }
  return chars.slice(0,LINK_LENGTH-1).join('')+'…';
}

/** A title as rich text: its words as written, each web address in it a link that shows itself (linkLabel). */
function titleText(title:unknown):RichText[] {
  const text=String(title??'').replace(/\s+/g,' ').trim()||'-',pieces:({plain:string}|{url:string})[]=[];
  let at=0;
  for(const match of text.matchAll(ADDRESS)) {
    const url=match[0].replace(/[)\].,;:!?]+$/,'');
    if(!bareAddress(url)||url.length>2000)continue;
    if(match.index>at)pieces.push({plain:text.slice(at,match.index)});
    pieces.push({url});
    at=match.index+url.length;
  }
  if(at<text.length)pieces.push({plain:text.slice(at)});
  const out:RichText[]=[];
  let room=TITLE_LENGTH;
  for(const piece of pieces) {
    if('plain' in piece) {
      const chars=[...piece.plain];
      if(chars.length>room){out.push(chars.slice(0,Math.max(room-1,0)).join('')+'…');break;}
      out.push(piece.plain);room-=chars.length;
      continue;
    }
    const label=linkLabel(piece.url),size=[...label].length;
    if(size>room){out.push('…');break;}
    out.push({type:'url',text:label,url:piece.url});room-=size;
  }
  return out;
}

/** How many blocks a rich message holds, list items and blocks inside others too, as Telegram counts toward its limit. */
const richBlocks=(blocks:readonly RichBlock[]):number=>blocks.reduce((sum,block)=>sum+1+(block.type==='list'?block.items.reduce((items,item)=>items+1+richBlocks(item.blocks),0)
  :block.type==='details'?richBlocks(block.blocks):0),0);
/** How many characters a rich message's text holds, as Telegram counts toward its limit. */
const richLength=(value:unknown):number=>typeof value==='string'?[...value].length:Array.isArray(value)?value.reduce((sum:number,item)=>sum+richLength(item),0)
  :value&&typeof value==='object'?Object.entries(value).reduce((sum:number,[key,item])=>sum+(['text','summary','blocks','items'].includes(key)?richLength(item):0),0):0;

/**
 * A group's pinned list as a rich message (ADR-0449): the project's name, how many tasks are open, then one part per
 * person whose turn it is, under a heading that mentions them (as @username when Telegram gave them one) and says how many
 * tasks wait on them, most first; the tasks that wait on no one named come last, under the owner's word for that. A task
 * that waits on two people is in both parts. Each task is one item, highest priority first: the name of its priority in
 * code style when that is one of the two highest, its title with each web address a link that shows itself, and, in
 * italics, its stage when that is not the board's first, the others it waits on, and the open tasks that block it. The
 * tasks done in the last seven days are folded under the owner's word and their count; the backlog is only counted, last
 * (ADR-0410). Past STATUS_TASKS tasks, ARTICLE_LENGTH characters or ARTICLE_BLOCKS blocks, a line counts the rest.
 */
export function statusArticle(project:string,view:StatusView,words:StatusWords):StatusArticle {
  const handles=view.handles??{},first=view.stages[0]?.id;
  const who=(name:string):RichText=>{
    const handle=Object.hasOwn(handles,name)?handles[name]:undefined;
    return typeof handle==='string'&&USERNAME.test(handle)?{type:'mention',text:'@'+handle,username:handle}:cut(name,60)||'-';
  };
  const names=(task:any):string[]=>[...new Set<string>((Array.isArray(task.assignees)?task.assignees:[]).map((item:any)=>item?.name)
    .filter((name:unknown):name is string=>typeof name==='string'&&!!name.trim()))];
  const joined=(items:RichText[]):RichText[]=>items.flatMap((item,index)=>index?[', ',item]:[item]);
  const line=(task:any,mine:string|null):RichText[]=>{
    const level=Number(task.priority),chip=level>=3?cut(view.priorities.find(item=>item.level===level)?.name,30):'';
    const stage=task.status!==first?cut(view.stages.find(item=>item.id===task.status)?.name,40):'';
    const others=names(task).filter(name=>name!==mine).map(who),hidden=Number(task.assignees_other)||0;
    const company=others.length?[...(cut(words.with,20)?[cut(words.with,20)+' ']:[]),...joined([...others,...(hidden?['+'+hidden]:[])])]:hidden?['+'+hidden]:[];
    const blockers=(Array.isArray(task.blocked_by)?task.blocked_by:[]).filter((item:any)=>item?.state==='open');
    const blocked=blockers.length?[...(cut(words.blocked,40)?[cut(words.blocked,40)+' ']:[]),
      [...blockers.slice(0,2).map((item:any)=>cut(item.title,60)),...(blockers.length>2?['+'+(blockers.length-2)]:[])].join(', ')]:[];
    const extra=[stage?[stage]:[],company,blocked].filter(part=>part.length) as RichText[][];
    return [...(chip?[{type:'code' as const,text:chip},' ']:[]),...titleText(task.title),
      ...(extra.length?[' ',{type:'italic' as const,text:extra.flatMap((part,index)=>[index?' · ':'· ',...part])}]:[])];
  };
  const item=(text:RichText):{blocks:RichBlock[]}=>({blocks:[{type:'paragraph',text}]});
  const turn=(name:string,count:number):RichText=>{
    const word=cut(words.turn,60),at=word.indexOf('{name}');
    const said=at<0?[who(name),...(word?[' '+word]:[])]:[...(at?[word.slice(0,at)]:[]),who(name),...(word.slice(at+6)?[word.slice(at+6)]:[])];
    return [...said,' · '+count];
  };
  const build=(count:number):StatusArticle=>{
    const shown=view.tasks.slice(0,count),blocks:RichBlock[]=[{type:'heading',size:2,text:cut(project,100)||'-'}];
    const backlog=Math.max(Math.trunc(Number(view.backlog)||0),0),open=view.tasks.length+(view.more?'+':'');
    if(view.tasks.length)blocks.push({type:'paragraph',text:{type:'italic',text:[open,...(cut(words.open,40)?[' '+cut(words.open,40)]:[])].join('')}});
    else if(!backlog)blocks.push({type:'paragraph',text:cut(words.none,100)||'-'});
    const people=new Map<string,any[]>(),nobody:any[]=[];
    for(const task of shown) {
      const named=names(task);
      if(!named.length)nobody.push(task);
      for(const name of named)people.set(name,[...people.get(name)??[],task]);
    }
    const parts=[...people].sort((a,b)=>b[1].length-a[1].length||a[0].localeCompare(b[0]));
    for(const [name,tasks] of parts)blocks.push({type:'heading',size:3,text:turn(name,tasks.length)},{type:'list',items:tasks.map(task=>item(line(task,name)))});
    if(nobody.length)blocks.push({type:'heading',size:3,text:(cut(words.nobody,60)||'-')+' · '+nobody.length},{type:'list',items:nobody.map(task=>item(line(task,null)))});
    const rest=view.tasks.length-shown.length;
    if(rest>0||view.more)blocks.push({type:'paragraph',text:'+'+rest+(view.more?'+':'')});
    const done=(view.done??[]).slice(0,DONE_TASKS),past=(view.done??[]).length-done.length;
    if(done.length)blocks.push({type:'details',summary:{type:'bold',text:(cut(words.done,60)||'-')+' · '+(view.done??[]).length+(view.doneMore?'+':'')},
      blocks:[{type:'list',items:done.map(task=>item(titleText(task.title)))},...(past>0?[{type:'paragraph' as const,text:'+'+past}]:[])]});
    if(backlog)blocks.push({type:'footer',text:(cut(words.backlog,40)||'-')+': '+backlog});
    return {blocks};
  };
  for(let count=Math.min(view.tasks.length,STATUS_TASKS);;count--) {
    const made=build(count);
    if(richLength(made.blocks)<=ARTICLE_LENGTH&&richBlocks(made.blocks)<=ARTICLE_BLOCKS||count===0)return made;
  }
}

/** The owner's words for a status message, from the saved tasks.group_texts. */
export const statusWords=(texts:Record<string,string|undefined>):StatusWords=>({blocked:texts.blocked??'',none:texts.none??'',backlog:texts.backlog??'',
  open:texts.open??'',turn:texts.turn??'',nobody:texts.nobody??'',with:texts.with??'',done:texts.done??''});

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
   * One pass (worker stage `status`): each wanted group's message is sent, or edited when its list changed, and each
   * message nobody wants any more is removed: the owner turned it off, or its group left its project. A group Nocheh
   * is not on in now is left as it is until it is. A refusal is asked again later: after ten minutes, then twice as
   * long each time, up to six hours. Returns how many requests were made.
   *
   * The message is a rich message (ADR-0449). One sent as plain text before is named `plain` to the Telegram service,
   * which sends a rich one in its place when Telegram will not turn it into one.
   *
   * The message has its button while the bot has a main Mini App: the link opens the Board of the group's project.
   * The message is edited when the button appears, changes or goes. While Telegram has not said which bot this is, a
   * group waits: its button is never taken away on a guess.
   *
   * While a rebuild scans a group's chat (ADR-0489) its message stays as it is: the group's tasks are in the trash and come
   * back from its oldest chat on. It is edited again once the scan is over, however it ended.
   */
  async show():Promise<number> {
    if(!this.call)return 0;
    const rows=(await this.control.query(`SELECT m.group_id,m.wanted,m.message_id,m.shown,m.rich,m.seq,a.project_id,p.name AS project,
        NOT m.pinned AND m.asked_at<now()-interval '${REPIN_MINUTES} minutes' AS repin FROM task_status_messages m
      LEFT JOIN project_assignments a ON a.space_id=m.group_id AND a.mode='assigned' LEFT JOIN projects p ON p.id=a.project_id AND p.state='active'
      WHERE (m.problem IS NULL OR m.problem<>'unconfirmed' AND m.asked_at<now()-least(interval '10 minutes'*power(2,greatest(m.failed,1)-1),interval '6 hours'))
        AND NOT (m.wanted AND EXISTS (SELECT 1 FROM task_scans s WHERE s.state='running' AND s.fresh AND m.group_id=ANY(s.groups)))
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
      let rich:StatusArticle|null=null,shown:string|null=null,button:{text:string;url:string}|null=null,repin=false;
      if(wanted) {
        const view=await this.tasks.seenIn(row.project_id,row.group_id);
        texts??=labeledLines(taskGroupTexts,(await ownerPrompts(this.control))['tasks.group_texts']);
        // The message is edited in place, so a person it names is written as a mention (ADR-0409).
        rich=statusArticle(row.project,view,statusWords(texts));
        if(bot===undefined)bot=await this.identity();
        if(!bot?.username)continue;
        const label=[...texts.board!.trim()].slice(0,BUTTON_LENGTH).join('').trim();
        if(bot.main_app)button={text:label,url:boardLink(bot.username,{tab:'board',project:row.project_id})};
        shown=digest(canonical(['article-v1',rich,button]));
        // A message Telegram would not let Nocheh pin is pinned later, by itself, once the bot has the right (ADR-0403).
        // While its text is unchanged that ask says so (`same`), and no edit is sent with it (ADR-0407).
        repin=message!==null&&row.repin===true;
        if(message!==null&&shown===row.shown&&!repin)continue;
      }
      asked++;
      let result:Record<string,unknown>;
      const same=repin&&shown===row.shown,plain=rich!==null&&message!==null&&row.rich!==true&&!same;
      try{result=await this.call('telegram.pinned_status',{id,chat_id:address.chat,...(message!==null?{message_id:message}:{}),...(rich!==null?{rich}:{remove:true}),
        ...(plain?{plain:true}:{}),...(button?{button}:{}),...(repin?{pin:true,...(same?{same:true}:{})}:{})},30000);}
      catch{continue;}
      // Each answer is written only over the row it was asked for: a turn of the switch meanwhile starts over.
      const mine=[row.group_id,row.seq];
      // A message nobody wants is forgotten once Telegram answered, whatever it said: it is gone, or cannot be reached.
      if(!wanted) {
        if(result.state==='done'||result.state==='failed')await this.control.query('DELETE FROM task_status_messages WHERE group_id=$1 AND seq=$2',mine);
      }
      else if(result.state==='done'&&Number.isSafeInteger(result.message_id))await this.control.query(`UPDATE task_status_messages SET message_id=$3,shown=$4,rich=true,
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
