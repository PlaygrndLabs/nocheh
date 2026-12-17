/**
 * The two commands a project's group has for its tasks (ADR-0399): `/status` and `/track`. Their replies are fixed.
 * No agent runs and no model decides anything: the list comes from storage, and a new task holds the words its
 * writer typed.
 *
 * - `/status` answers with the group's open tasks by stage, the text of the group's status message (ADR-0396).
 * - `/track <title>` adds a task with that title, in the group or topic it was sent in.
 * - `/track` as a reply to a message adds a task titled with that message's first line.
 * - `/track` alone in a topic starts tracking the topic (ADR-0393), by the topic's name.
 *
 * Only the owner and a member who may use Nocheh in that group are answered, as for any group turn. A member whose
 * tasks are read only reads `/status` and adds nothing.
 */
import type pg from 'pg';
import {chats as directory} from '../chats.js';
import {forwardOrigin} from '../forwarded.js';
import {HttpError} from '../http.js';
import {labeledLines,ownerPrompts,taskGroupTexts} from '../prompts.js';
import type {ProjectRepository} from './projects.js';
import {statusText,statusWords} from './task-status.js';
import type {TaskActor,TaskRepository} from './tasks.js';

export type TaskCommand={name:'status'|'track';title:string};
type Sender=(event:string,chat:string)=>Promise<{actor:TaskActor;account:string|null;readOnly?:true}>;

const COMMAND=/^\/(status|track)(?:@([A-Za-z0-9_]{1,64}))?(?:\s+([\s\S]*))?$/i;
/** A task made from a replied message takes this much of its first line as its title. */
const TITLE_FROM_MESSAGE=120;

/** Whether a message's text is one of the tracker's commands at all, whichever bot it names: auto update leaves such a
 * message alone, since the command already did what it asks (ADR-0395). */
export const isTaskCommand=(text:unknown):boolean=>typeof text==='string'&&COMMAND.test(text.trim());

/**
 * What a group message asks of the tracker. Null for any other text, for a forward, which never runs a command
 * (ADR-0250), and for a command that names another bot. 'unknown_bot' while a command names a bot and this bot's own
 * name is not known yet: the answer waits, since skipping it on a guess would lose it.
 */
export function taskCommand(message:unknown,username:string|null|undefined):TaskCommand|'unknown_bot'|null {
  const body=message&&typeof message==='object'?message as {text?:unknown}:null,text=body?.text;
  const match=typeof text==='string'?COMMAND.exec(text.trim()):null;
  if(!match||forwardOrigin(message))return null;
  if(match[2]) {
    if(!username)return 'unknown_bot';
    if(match[2].toLowerCase()!==username.toLowerCase())return null;
  }
  return {name:match[1]!.toLowerCase() as TaskCommand['name'],title:(match[3]??'').replace(/\s+/g,' ').trim()};
}

const firstLine=(text:unknown):string=>{
  const line=typeof text==='string'?text.split('\n').map(part=>part.replace(/\s+/g,' ').trim()).find(Boolean)??'':'';
  const chars=[...line];
  return chars.length>TITLE_FROM_MESSAGE?chars.slice(0,TITLE_FROM_MESSAGE-1).join('')+'…':line;
};

export class TaskCommands {
  constructor(private readonly control:pg.Pool,private readonly projects:Pick<ProjectRepository,'effective'>,
    private readonly tasks:Pick<TaskRepository,'seenIn'|'track'>,private readonly sender:Sender){}

  /**
   * The fixed reply to one command, sent in `space`, a group or topic, by the writer of `event`. Null when the writer
   * may not use Nocheh there any more: nothing is answered. A task is added at most once for its message, so a turn
   * built again answers the same.
   */
  async reply(input:{event:string;message:unknown;space:string;command:TaskCommand}):Promise<string|null> {
    const {event,space,command}=input,texts=labeledLines(taskGroupTexts,(await ownerPrompts(this.control))['tasks.group_texts']);
    let from:Awaited<ReturnType<Sender>>;
    try{from=await this.sender(event,space);}
    catch(error){if(error instanceof HttpError&&error.status===403)return null;throw error;}
    const project=(await this.projects.effective(space)).project;
    if(!project||project.state!=='active')return texts.no_project!;
    const group=directory().groupOf(space)??space;
    // A reply is a new message: it names people in plain words, so it calls nobody (ADR-0409).
    if(command.name==='status')return statusText(project.name,await this.tasks.seenIn(project.id,group),statusWords(texts));
    if(from.readOnly)return texts.read_only!;
    const replied=(input.message as {reply_to_message?:{text?:unknown;caption?:unknown}}|null)?.reply_to_message;
    // In a topic, Telegram names the topic's first service message as what every message replies to: it has no words.
    const title=command.title||firstLine(replied?.text??replied?.caption);
    // A topic is tracked by its name; one whose name Nocheh has not seen yet needs a title like any task.
    const named=title||space===group?'':[...(directory().get(space)?.title??'').trim()].slice(0,300).join('');
    if(!title&&!named)return texts.track_usage!;
    const body=named?{title:named,tracks_topic:true}:{title:[...title].slice(0,300).join('')};
    let made:{title:string;status:string};
    try{made=await this.tasks.track({event,project:project.id,group:space,actor:from.actor,account:from.account},body);}
    catch(error) {
      if(!(error instanceof HttpError)||error.code!=='task_topic_tracked')throw error;
      // The topic is tracked already: the answer is the task that tracks it.
      const row=(await this.control.query(`SELECT title,status_id FROM owner_tasks WHERE project_id=$1 AND group_id=$2 AND tracks_topic AND archived_at IS NULL
        AND deleted_at IS NULL`,[project.id,space])).rows[0];
      if(!row)throw error;
      made={title:row.title,status:row.status_id};
    }
    const stage=(await this.tasks.seenIn(project.id,group)).stages.find(item=>item.id===made.status)?.name;
    return '📌 '+made.title+(stage?' · '+stage:'');
  }
}

