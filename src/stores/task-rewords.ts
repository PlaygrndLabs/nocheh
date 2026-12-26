import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {HttpError,object} from '../http.js';
import {groupWithTopics} from '../spaces.js';
import type {TaskMessageRepository} from './task-messages.js';
import {unanswered,type TaskReadRepository} from './task-reads.js';
import type {TaskRepository,UntoldTask} from './tasks.js';

/** How many tasks one request does, all at the same time. */
const AT_ONCE=3;
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

/**
 * Open tasks that auto update added before a task kept the words it comes from are given these, and a title made of them (ADR-0530), when the
 * owner asks. A request does a few, and whoever asks sends the next one with the `next` that the last one named, so nothing runs by itself.
 */
export class TaskRewordRepository {
  constructor(private readonly s:{control:pg.Pool;tasks:Pick<TaskRepository,'settings'|'untold'|'reword'>;reads:Pick<TaskReadRepository,'findWords'>;messages:Pick<TaskMessageRepository,'list'>}){}

  /** POST /v1/tasks/words: how many tasks of a project, or of one `group` and its topics, there are to do, and with `apply` the next of them,
   *  the ones after `after`, as the run `operation_id`. It gives numbers only, never what a task says. */
  async run(principal:Reader,input:unknown) {
    admin(principal);
    const s=this.s,{project,group,apply,operation_id:run,after,...rest}=object(input);
    if(Object.keys(rest).length||!hex(project)||group!==undefined&&typeof group!=='string'||typeof apply!=='boolean'||after!==undefined&&!hex(after)
      ||(apply?typeof run!=='string'||!run.trim()||run.length>200:run!==undefined))throw new HttpError(400,'invalid_task_words_run');
    if((await s.control.query('SELECT state FROM projects WHERE id=$1',[project])).rows[0]?.state!=='active')throw new HttpError(404,'task_scope_not_found');
    const all=await s.tasks.untold(project,group===undefined?null:groupWithTopics(group),after);
    // Each task takes five answers that look for its words, and one to three for its title.
    if(!apply)return {apply,tasks:all.length,model_calls:all.length?`${all.length*6} to ${all.length*8}`:0};
    if((await s.control.query(`SELECT 1 FROM task_scans WHERE project_id=$1 AND state='running'`,[project])).rowCount)throw new HttpError(409,'task_scan_running');
    const {time_zone:zone,title_language}=await s.tasks.settings(principal),tasks=all.slice(0,AT_ONCE),done={titled:0,words_only:0,no_words:0,changed:0,failed:0};
    const results=await Promise.allSettled(tasks.map(task=>this.one(task,run as string,{zone,title_language})));
    // Nothing answered, as when a provider has no credit left: the same request goes on from here later, past what was done.
    const stopped=results.find(result=>result.status==='rejected'&&unanswered(result.reason));
    if(stopped?.status==='rejected')throw stopped.reason;
    for(const [index,result] of results.entries()) {
      if(result.status==='fulfilled'){done[result.value]++;continue;}
      if(!(result.reason instanceof HttpError))throw result.reason;
      console.warn(JSON.stringify({event:'task_words_failed',task:tasks[index]!.id.slice(0,12),code:result.reason.code}));
      done.failed++;
    }
    return {apply,...done,left:all.length-tasks.length,...(all.length>tasks.length?{next:tasks.at(-1)!.id}:{})};
  }
  /** What became of one of them. */
  private async one(task:UntoldTask,run:string,told:{zone:string;title_language?:string|undefined}):Promise<'titled'|'words_only'|'no_words'|'changed'> {
    const found=await this.s.reads.findWords(task,(await this.s.messages.list(task.id,'owner',true)).messages,told);
    if(!found)return 'no_words';
    return !await this.s.tasks.reword(task,run,found.from,found)?'changed':found.title?'titled':'words_only';
  }
}
