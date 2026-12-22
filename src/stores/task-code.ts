/**
 * A project's code repository tells its tasks about pushes and merge requests (ADR-0400). A task names the branches
 * its work is on (`owner_tasks.branches`, a field like its tags). The repository's host, GitLab, calls Nocheh: the
 * owner turns the connection on for one project, gets one address and one secret, and pastes both into the GitLab
 * project's webhook settings. Nocheh keeps no key of GitLab's and never calls it.
 *
 * A call comes in at the installation's one public door, the mini app's server, which cuts it down to a few fixed
 * fields (src/gitlab-hook.ts) and hands those inward with the secret GitLab sent. Here the secret is checked against
 * the project's own, and only then is anything kept.
 *
 * Storage keeps one row per branch of a project: its last push and its merge request. Nothing is kept of the history
 * between. A task shows the rows of the branches it names, and the branches nobody named yet are offered to it, so a
 * branch is linked with one tap and no typing.
 *
 * What a host says is outside text: it is shown as it is, to people who see the project's tasks. A push, and what is done
 * to a merge request, also starts a read of the project's task list of its own (ADR-0458, code-news.ts): there it goes to
 * the reader through the secret check, as data.
 */
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {HttpError,object} from '../http.js';
import type {MemberCodeBranch,MemberTaskCode} from '../member-app-wire.js';
import {labeledLines,ownerPrompts,taskGroupTexts} from '../prompts.js';
import type {RuntimeCall} from '../runtime.js';
import {currentChats} from './chats.js';
import {requestCodeRead,type CodeItem,type CodeNews} from './code-news.js';
import type {ProjectRepository} from './projects.js';

/**
 * `task_code_projects`: the projects the owner turned the connection on for. `secret` is the SHA-256 of the secret
 * GitLab sends with each call; the secret itself is shown to the owner once and never kept. `received_at` is when a
 * call last came in with it, and `repos` when each repository last called, by name: several GitLab projects may share one
 * connection. `task_code_branches`: one row per branch a project's repository said something
 * about. `pushed_*` is its last push, `merge_*` its merge request as last seen. A row no task names goes thirty days
 * after it last changed. `notices` names what a project's groups are told about (ADR-0401): nothing until the owner
 * turns it on. `task_code_notices`: one row per message for a group or topic, sent once; `body` is its text as built
 * when GitLab called. A row goes a week after it was made.
 */
export const taskCodeSchema=`
CREATE TABLE IF NOT EXISTS task_code_projects(
  project_id text PRIMARY KEY CHECK(project_id~'^[a-f0-9]{64}$'),
  secret text NOT NULL CHECK(secret~'^[a-f0-9]{64}$'),
  connected_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz
);
CREATE TABLE IF NOT EXISTS task_code_branches(
  project_id text NOT NULL CHECK(project_id~'^[a-f0-9]{64}$'),
  branch text NOT NULL CHECK(length(branch) BETWEEN 1 AND 200),
  pushed_at timestamptz,
  pushed_by text,
  push_title text,
  push_commits integer CHECK(push_commits>=0),
  merge_id integer CHECK(merge_id>0),
  merge_title text,
  merge_state text CHECK(merge_state IN ('opened','merged','closed')),
  merge_url text,
  merge_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,branch)
);
ALTER TABLE task_code_projects ADD COLUMN IF NOT EXISTS notices text[] NOT NULL DEFAULT '{}' CHECK(notices <@ ARRAY['push','merge']::text[]);
ALTER TABLE task_code_projects ADD COLUMN IF NOT EXISTS repos jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(repos)='object');
CREATE TABLE IF NOT EXISTS task_code_notices(
  id text PRIMARY KEY CHECK(id~'^[a-f0-9]{64}$'),
  project_id text NOT NULL CHECK(project_id~'^[a-f0-9]{64}$'),
  branch text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('push','merge')),
  group_id text NOT NULL,
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','failed')),
  reason text CHECK(reason IS NULL OR reason~'^[a-z][a-z0-9_]{0,59}$'),
  tries integer NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_code_notices_pending ON task_code_notices(next_at) WHERE state='pending';
`;

/** A task names at most this many branches. */
export const TASK_BRANCHES=10;
/** One call carries at most this many events. */
export const CODE_EVENTS=200;
/** A task is offered at most this many branches nobody named yet. */
const CODE_CHOICES=12;
/** A branch name as git and GitLab take it, kept simple: no spaces, no "..", no leading dash, slash or dot. */
const BRANCH=/^[A-Za-z0-9_][A-Za-z0-9_.\/+@#-]{0,199}$/;

export const branchName=(value:unknown):string|null=>
  typeof value==='string'&&BRANCH.test(value)&&!value.includes('..')&&!value.includes('//')&&!/[\/.]$/.test(value)&&!value.endsWith('.lock')?value:null;

/** The branches a task names: up to ten, each once, in the order given. */
export function taskBranches(value:unknown):string[] {
  if(value===undefined||value===null)return [];
  if(!Array.isArray(value)||value.length>TASK_BRANCHES)throw new HttpError(400,'invalid_task_branches');
  const kept:string[]=[];
  for(const item of value) {
    const name=branchName(typeof item==='string'?item.trim():item);
    if(!name)throw new HttpError(400,'invalid_task_branch');
    if(!kept.includes(name))kept.push(name);
  }
  return kept;
}

/** What a task shows of its code: each branch it names with what the repository last said about it, and `choices`,
 * the project's branches with something new that no task names yet, the newest first. */
export type CodeBranch=MemberCodeBranch;
export type TaskCode=MemberTaskCode;
type CodeMerge=NonNullable<CodeBranch['merge']>;

const iso=(value:unknown):string|null=>value?new Date(value as string).toISOString():null;
const shown=(row:any):Omit<CodeBranch,'name'>=>({
  push:row?.pushed_at?{at:iso(row.pushed_at)!,by:row.pushed_by??null,title:row.push_title??null,commits:row.push_commits===null?null:Number(row.push_commits)}:null,
  merge:row?.merge_id?{id:Number(row.merge_id),title:row.merge_title??null,state:row.merge_state,url:row.merge_url??null,at:iso(row.merge_at)}:null});

/** A task's code (TaskCode). Null for a task that names no branch and is on no list of a project with a repository:
 * there is nothing to show and nothing to pick. */
export async function codeOf(db:Pick<pg.Pool,'query'>,project:unknown,branches:unknown):Promise<TaskCode|null> {
  const names=Array.isArray(branches)?branches.filter((item):item is string=>typeof item==='string'):[];
  const connected=typeof project==='string'&&!!(await db.query('SELECT 1 FROM task_code_projects WHERE project_id=$1',[project])).rowCount;
  if(!connected&&!names.length)return null;
  if(typeof project!=='string')return {branches:names.map(name=>({name,push:null,merge:null})),choices:[]};
  const rows=names.length?(await db.query('SELECT * FROM task_code_branches WHERE project_id=$1 AND branch=ANY($2::text[])',[project,names])).rows:[];
  const choices=(await db.query(`SELECT c.branch FROM task_code_branches c WHERE c.project_id=$1 AND NOT EXISTS (SELECT 1 FROM owner_tasks t
    WHERE t.project_id=c.project_id AND t.deleted_at IS NULL AND c.branch=ANY(t.branches)) ORDER BY greatest(c.pushed_at,c.merge_at) DESC NULLS LAST,c.branch LIMIT $2`,[project,CODE_CHOICES])).rows;
  return {branches:names.map(name=>({name,...shown(rows.find(row=>row.branch===name))})),choices:choices.map(row=>row.branch as string)};
}

/** One event of a call, as the public door cut it down (GitlabEvent). `titles` are the first lines of a push's commits,
 *  `created` whether it made the branch, and `did` what was just done to a merge request. */
export type CodeEvent={kind:'push'|'merge_request';repo:string|null;branch:string;at:string;by:string|null;title:string|null;commits:number|null;titles:string[];created:boolean;main:boolean;
  id:number|null;state:CodeMerge['state']|null;did:CodeNews['what']|null;draft:boolean;url:string|null};
/** What a call may say was done to a merge request. */
const DID:readonly CodeNews['what'][]=['opened','reopened','draft','ready','approved','unapproved','merged','closed'];
/** At most this many of a push's commits are named by their first line, each cut to TITLE_TEXT characters. */
const PUSH_TITLES=20,TITLE_TEXT=200;
/** A connection remembers at most this many repositories that called, the latest. */
const CODE_REPOS=20;

const words=(value:unknown,max:number):string|null=>{
  if(typeof value!=='string')return null;
  const text=[...value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim()].slice(0,max).join('');
  return text||null;
};
/** A web address a person may open: plain https, no sign-in inside it. */
const link=(value:unknown):string|null=>{
  if(typeof value!=='string'||value.length>500)return null;
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;}catch{return null;}
};

function event(value:unknown):CodeEvent {
  const refuse=():never=>{throw new HttpError(400,'invalid_code_event');};
  const item=object(value),branch=branchName(item.branch),at=typeof item.at==='string'?Date.parse(item.at):NaN;
  if(item.kind!=='push'&&item.kind!=='merge_request'||!branch||!Number.isFinite(at))return refuse();
  const merge=item.kind==='merge_request';
  if(merge&&(!Number.isSafeInteger(item.id)||Number(item.id)<=0||Number(item.id)>2147483647||!['opened','merged','closed'].includes(String(item.state))))return refuse();
  const commits=Number.isSafeInteger(item.commits)&&Number(item.commits)>=0&&Number(item.commits)<=1000000?Number(item.commits):null;
  const titles=!merge&&Array.isArray(item.titles)?item.titles.slice(-PUSH_TITLES).map(title=>words(title,TITLE_TEXT)).filter((title):title is string=>!!title):[];
  return {kind:item.kind,repo:words(item.repo,200),branch,at:new Date(at).toISOString(),by:words(item.by,120),title:words(item.title,300),commits:merge?null:commits,titles,
    created:!merge&&item.created===true,main:!merge&&item.main===true,id:merge?Number(item.id):null,state:merge?item.state as CodeMerge['state']:null,did:merge?DID.find(did=>did===item.did)??null:null,
    draft:merge&&item.draft===true,url:link(item.url)};
}
/** The news a call brings the project's task list (ADR-0458): a push, and what was done to a merge request. Any other
 *  update of a merge request is none. */
function newsOf(item:CodeEvent):CodeItem|null {
  const what=item.kind==='push'?'pushed' as const:item.did;
  if(!what)return null;
  const news:CodeNews={at:item.at,what,...(item.by?{by:item.by}:{}),
    ...(item.kind==='push'?{...(item.commits===null?{}:{commits:item.commits}),titles:item.titles,...(item.created?{created:true as const}:{})}:{})};
  return {kind:item.kind,repo:item.repo??'',branch:item.branch,...(item.main?{main:true}:{}),...(item.url?{url:item.url}:{}),
    ...(item.kind==='merge_request'?{number:item.id!,...(item.title?{title:item.title}:{}),state:item.state==='opened'?item.draft?'draft' as const:'open' as const:item.state!}:{}),news:[news]};
}

/** What the owner sees of a project's connection (CodeConnection): never the secret, except right after it is made. `repos`:
 *  the repositories that called with it, the latest first. */
export type CodeConnection={connected:boolean;connected_at:string|null;received_at:string|null;repos:{name:string;at:string}[];notices:{push:boolean;merge:boolean};secret?:string};
/** What a project's groups can be told about (ADR-0401). */
export const CODE_NOTICES=['push','merge'] as const;
export type CodeNotice=typeof CODE_NOTICES[number];
/** One event tells at most this many groups or topics: those of the tasks that name its branch. */
export const NOTICE_GROUPS=3;
/** A notice Telegram did not take is tried this many times, and one older than this is not sent at all: late news of a
 * push is noise. */
export const NOTICE_TRIES=4,NOTICE_MINUTES=30;
const short=(value:string|null,max:number):string=>{const text=[...(value??'')];return text.length>max?text.slice(0,max-1).join('')+'…':text.join('');};
/**
 * The text of one notice. It holds the repository's own words, the names people gave, and signs between them; the one
 * word of Nocheh's own is what became of a merge request, an editable text.
 *   ⬆️ feature/seed-labels · Mira Chen          🔀 !42 opened · Seed tray labels
 *   Print the labels in two columns (+2)        feature/seed-labels · Mira Chen
 *   📌 Fit the door sensor                       📌 Fit the door sensor
 *                                               https://gitlab.example/shop/site/-/merge_requests/42
 */
export function noticeText(item:CodeEvent,task:string,texts:Record<string,string|undefined>):string {
  const by=item.by?' · '+short(item.by,60):'',pin='📌 '+short(task,120);
  if(item.kind==='push') {
    const more=item.commits!==null&&item.commits>1?' (+'+(item.commits-1)+')':'';
    return ['⬆️ '+item.branch+by,...(item.title?[short(item.title,200)+more]:[]),pin].join('\n');
  }
  const state=(texts['merge_'+item.state]??'').trim()||String(item.state);
  return ['🔀 !'+item.id+' '+short(state,40)+(item.title?' · '+short(item.title,200):''),item.branch+by,pin,...(item.url?[item.url]:[])].join('\n');
}
/** A secret as Nocheh makes it and GitLab sends it back. */
export const HOOK_SECRET=/^[A-Za-z0-9_-]{20,200}$/;
const hashed=(secret:string):Buffer=>createHash('sha256').update(secret).digest();

export class TaskCodeRepository {
  constructor(private readonly control:pg.Pool,private readonly projects?:Pick<ProjectRepository,'effective'>,private readonly call?:RuntimeCall){}

  private async state(project:string):Promise<CodeConnection> {
    const row=(await this.control.query('SELECT connected_at,received_at,repos,notices FROM task_code_projects WHERE project_id=$1',[project])).rows[0];
    const notices:string[]=row?.notices??[],repos=Object.entries((row?.repos??{}) as Record<string,string>).map(([name,at])=>({name,at})).sort((a,b)=>b.at.localeCompare(a.at));
    return {connected:!!row,connected_at:iso(row?.connected_at),received_at:iso(row?.received_at),repos,notices:{push:notices.includes('push'),merge:notices.includes('merge')}};
  }

  /** One project's connection (GET /v1/tasks/code?scope=<project>). */
  async status(principal:Reader,input:{scope?:string|null}):Promise<CodeConnection> {
    admin(principal);
    if(!/^[a-f0-9]{64}$/.test(input.scope??''))throw new HttpError(400,'invalid_task_scope');
    return this.state(input.scope!);
  }

  /**
   * The owner turns one project's connection on or off (POST /v1/tasks/code {project, on}). On makes a new secret and
   * answers it once: the owner pastes it into GitLab, and only its hash is kept. On again makes another, and the one
   * before stops working. Off forgets the secret and what the repository said, read or still to read; the tasks keep the
   * branch names people gave them, and what its news moved.
   */
  async set(principal:Reader,body:unknown):Promise<CodeConnection> {
    admin(principal);
    const input=object(body);
    if(Object.keys(input).some(field=>!['project','on','notices','operation_id'].includes(field))||typeof input.project!=='string'||!/^[a-f0-9]{64}$/.test(input.project)
      ||(input.notices===undefined)===(input.on===undefined)||input.on!==undefined&&typeof input.on!=='boolean')throw new HttpError(400,'invalid_code_connection');
    if(input.notices!==undefined) {
      // What the project's groups are told about (ADR-0401): {push?, merge?}, each a switch; one left out stays.
      const wanted=object(input.notices),names=Object.keys(wanted);
      if(!names.length||names.some(name=>!(CODE_NOTICES as readonly string[]).includes(name)||typeof wanted[name]!=='boolean'))throw new HttpError(400,'invalid_code_connection');
      const changed=await this.control.query(`UPDATE task_code_projects SET notices=ARRAY(SELECT kind FROM unnest(ARRAY['push','merge']) kind
        WHERE CASE WHEN kind=ANY($2::text[]) THEN true WHEN kind=ANY($3::text[]) THEN false ELSE kind=ANY(notices) END) WHERE project_id=$1`,
        [input.project,names.filter(name=>wanted[name]===true),names.filter(name=>wanted[name]===false)]);
      if(!changed.rowCount)throw new HttpError(409,'code_not_connected');
      // A notice that waited for a switch now off is not sent.
      await this.control.query(`DELETE FROM task_code_notices n WHERE n.project_id=$1 AND n.state='pending' AND NOT n.kind=ANY(SELECT unnest(notices) FROM task_code_projects WHERE project_id=$1)`,[input.project]);
      return this.state(input.project);
    }
    if(!input.on) {
      await this.control.query('DELETE FROM task_code_projects WHERE project_id=$1',[input.project]);
      await this.control.query('DELETE FROM task_code_branches WHERE project_id=$1',[input.project]);
      await this.control.query("DELETE FROM task_code_notices WHERE project_id=$1 AND state='pending'",[input.project]);
      await this.control.query(`DELETE FROM task_reads WHERE project_id=$1 AND code->>'kind' IN ('push','merge_request')`,[input.project]);
      return this.state(input.project);
    }
    if(!(await this.control.query("SELECT 1 FROM projects WHERE id=$1 AND state='active'",[input.project])).rowCount)throw new HttpError(404,'project_not_found');
    const secret=randomBytes(24).toString('base64url');
    await this.control.query(`INSERT INTO task_code_projects(project_id,secret) VALUES($1,$2) ON CONFLICT(project_id) DO UPDATE SET secret=$2,connected_at=now(),received_at=NULL,repos='{}'::jsonb`,
      [input.project,hashed(secret).toString('hex')]);
    return {...await this.state(input.project),secret};
  }

  /**
   * One call from a project's repository, already cut down to events by the public door, with the secret it came
   * with. A project that is not connected, is not active, or has another secret answers the same 404: a caller learns
   * nothing about which projects exist. Each event names a branch: a push with when, who, how many commits and the
   * last commit's first line; a merge request with its number, title, state and address. A branch keeps only the
   * newest of each, so the same call delivered twice changes nothing. What is new also asks for a read of the project's
   * task list (ADR-0458). Answers how many rows changed.
   */
  async hook(project:string,secret:unknown,body:unknown):Promise<{changed:number}> {
    const refused=new HttpError(404,'not_found');
    if(!/^[a-f0-9]{64}$/.test(project)||typeof secret!=='string'||!HOOK_SECRET.test(secret))throw refused;
    const row=(await this.control.query(`SELECT c.secret,c.notices FROM task_code_projects c JOIN projects p ON p.id=c.project_id AND p.state='active' WHERE c.project_id=$1`,[project])).rows[0];
    if(!row||!timingSafeEqual(hashed(secret),Buffer.from(row.secret,'hex')))throw refused;
    const input=object(body);
    if(Object.keys(input).some(field=>field!=='events')||!Array.isArray(input.events)||input.events.length>CODE_EVENTS)throw new HttpError(400,'invalid_code_events');
    const events=input.events.map(event);
    const repos=[...new Set(events.map(item=>item.repo).filter((repo):repo is string=>!!repo))];
    await this.control.query(`UPDATE task_code_projects SET received_at=now(),repos=(SELECT coalesce(jsonb_object_agg(name,at),'{}'::jsonb) FROM (SELECT key AS name,value AS at
      FROM jsonb_each_text(repos||(SELECT coalesce(jsonb_object_agg(repo,$3::text),'{}'::jsonb) FROM unnest($2::text[]) repo)) ORDER BY value DESC,key LIMIT $4) latest) WHERE project_id=$1`,
      [project,repos,new Date().toISOString(),CODE_REPOS]);
    let changed=0;
    const told:string[]=row.notices??[];
    for(const item of events) {
      // What the branch's merge request was before this call: only a new one, or a new state of it, is news.
      const before=item.kind==='merge_request'&&told.includes('merge')
        ?(await this.control.query('SELECT merge_id,merge_state FROM task_code_branches WHERE project_id=$1 AND branch=$2',[project,item.branch])).rows[0]:undefined;
      const moved=item.kind==='push'
        ?(await this.control.query(`INSERT INTO task_code_branches AS c(project_id,branch,pushed_at,pushed_by,push_title,push_commits) VALUES($1,$2,$3,$4,$5,$6)
          ON CONFLICT(project_id,branch) DO UPDATE SET pushed_at=$3,pushed_by=$4,push_title=$5,push_commits=$6,updated_at=now()
          WHERE c.pushed_at IS NULL OR c.pushed_at<$3`,[project,item.branch,item.at,item.by,item.title,item.commits])).rowCount??0
        :(await this.control.query(`INSERT INTO task_code_branches AS c(project_id,branch,merge_id,merge_title,merge_state,merge_url,merge_at) VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(project_id,branch) DO UPDATE SET merge_id=$3,merge_title=$4,merge_state=$5,merge_url=$6,merge_at=$7,updated_at=now()
          WHERE c.merge_at IS NULL OR c.merge_at<$7 OR c.merge_at=$7 AND (c.merge_id,c.merge_state) IS DISTINCT FROM ($3,$5)`,
          [project,item.branch,item.id,item.title,item.state,item.url,item.at])).rowCount??0;
      changed+=moved;
      const news=moved?newsOf(item):null;
      if(news)await requestCodeRead(this.control,project,news);
      if(moved&&(item.kind==='push'?told.includes('push'):told.includes('merge')&&(before?.merge_id!==item.id||before?.merge_state!==item.state)))await this.tell(project,item);
    }
    // A branch nobody named in a month, with nothing new, is forgotten.
    await this.control.query(`DELETE FROM task_code_branches c WHERE c.project_id=$1 AND c.updated_at<now()-interval '30 days' AND NOT EXISTS (SELECT 1 FROM owner_tasks t
      WHERE t.project_id=c.project_id AND t.deleted_at IS NULL AND c.branch=ANY(t.branches))`,[project]);
    await this.control.query("DELETE FROM task_code_notices WHERE created_at<now()-interval '7 days'");
    return {changed};
  }

  /**
   * One event becomes a message for each group or topic of the tasks that name its branch (ADR-0401), at most
   * NOTICE_GROUPS: a task in no group, and a branch no task names, tell nobody. The text is built now, with the task
   * the group knows the branch by. A push that follows one still waiting for the same group replaces it, so a run of
   * pushes while Telegram cannot be reached is one message.
   */
  private async tell(project:string,item:CodeEvent):Promise<void> {
    const tasks=(await this.control.query(`SELECT DISTINCT ON (t.group_id) t.group_id,t.title FROM owner_tasks t WHERE t.project_id=$1 AND t.deleted_at IS NULL
      AND t.archived_at IS NULL AND t.group_id IS NOT NULL AND $2=ANY(t.branches) ORDER BY t.group_id,t.updated_at DESC,t.id LIMIT $3`,[project,item.branch,NOTICE_GROUPS])).rows;
    if(!tasks.length)return;
    const texts=labeledLines(taskGroupTexts,(await ownerPrompts(this.control))['tasks.group_texts']),kind:CodeNotice=item.kind==='push'?'push':'merge';
    for(const task of tasks) {
      const body=noticeText(item,task.title,texts);
      if(kind==='push')await this.control.query("DELETE FROM task_code_notices WHERE project_id=$1 AND branch=$2 AND group_id=$3 AND kind='push' AND state='pending' AND tries=0",[project,item.branch,task.group_id]);
      await this.control.query('INSERT INTO task_code_notices(id,project_id,branch,kind,group_id,body) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
        [digest(canonical(['code-notice-v1',project,item.branch,kind,task.group_id,item.at,item.id,item.state])),project,item.branch,kind,task.group_id,body]);
    }
  }

  /**
   * Sends the notices that wait (worker stage `notices`): each once, as a plain message in its group or topic, while
   * that chat is one of its project's and Nocheh is on in there. One that waited longer than NOTICE_MINUTES, or whose
   * group left the project, is dropped. A refusal is final; an answer that never came is not asked again, so nothing
   * is ever posted twice. Returns how many were asked of Telegram.
   */
  async notify():Promise<number> {
    if(!this.call||!this.projects)return 0;
    const rows=(await this.control.query(`SELECT n.id,n.project_id,n.group_id,n.body,n.tries,n.created_at<now()-make_interval(mins=>$1) AS late,
        EXISTS (SELECT 1 FROM task_code_projects c JOIN projects p ON p.id=c.project_id AND p.state='active' WHERE c.project_id=n.project_id AND n.kind=ANY(c.notices)) AS wanted
      FROM task_code_notices n WHERE n.state='pending' AND n.next_at<=now() ORDER BY n.created_at,n.id LIMIT 20`,[NOTICE_MINUTES])).rows;
    if(!rows.length)return 0;
    const chats=await currentChats(),settle=(id:string,state:'sent'|'failed',reason:string|null)=>
      this.control.query("UPDATE task_code_notices SET state=$2,reason=$3,updated_at=now() WHERE id=$1 AND state='pending'",[id,state,reason]);
    let asked=0;
    for(const row of rows) {
      const chat=chats.get(row.group_id),address=chat&&chats.served(chat.id)?chats.appIds(chat.id,'telegram'):null;
      if(!row.wanted){await settle(row.id,'failed','turned_off');continue;}
      if(row.late){await settle(row.id,'failed','too_late');continue;}
      if((await this.projects.effective(row.group_id)).project?.id!==row.project_id){await settle(row.id,'failed','not_in_project');continue;}
      if(!address) {
        await this.control.query("UPDATE task_code_notices SET next_at=now()+interval '1 minute',updated_at=now() WHERE id=$1",[row.id]);continue;
      }
      asked++;
      await this.control.query('UPDATE task_code_notices SET tries=tries+1,updated_at=now() WHERE id=$1',[row.id]);
      let result:Record<string,unknown>;
      try{result=await this.call('telegram.group_notice',{id:row.id,chat_id:address.chat,...(address.topic?{thread_id:Number(address.topic)}:{}),text:row.body},30000);}
      catch{result={state:'not_started'};}
      if(result.state==='done')await settle(row.id,'sent',null);
      else if(result.state==='failed')await settle(row.id,'failed',result.error_code==='no_permission'?'no_permission':'refused');
      else if(result.state==='ambiguous')await settle(row.id,'failed','unconfirmed');
      else if(Number(row.tries)+1>=NOTICE_TRIES)await settle(row.id,'failed','not_reached');
      else await this.control.query("UPDATE task_code_notices SET next_at=now()+interval '1 minute'*power(2,tries),updated_at=now() WHERE id=$1",[row.id]);
    }
    return asked;
  }
}
