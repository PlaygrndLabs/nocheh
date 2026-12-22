/**
 * The pull requests of the repositories linked to a project (ADR-0450), so the task reader reads a message the way a
 * teammate who also follows the code would. Nocheh's own GitHub App reads them every few minutes: the management
 * service asks here which repositories to read and how far it got (`plan`), reads GitHub with a key GitHub makes for
 * that one repository, and hands back each pull request cut down to a few fixed fields and the events of its review and
 * merge (`save`). Code, comments and descriptions are never read.
 *
 * A read sees the pull requests as they stood when its message was sent (`pullsAt`): those open then, and those merged,
 * closed or reviewed in the week before, with who opened each, whose review it waits for and the reviews it got. What
 * GitHub says is outside text: it goes to the reader through the secret check, like everything in a question that is
 * not a message.
 *
 * What happens to a pull request after the first read of its repository also starts reads of the task list of their own
 * (ADR-0458). The reader is shown the pull request as it then stands (`newsAt`).
 *
 * Rows of a repository that is no longer linked to an active project go at the next plan; a Disconnect clears them all.
 */
import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {chatHistorySql} from '../chats.js';
import {canonical} from '../archive.js';
import {HttpError,object} from '../http.js';
import {archiveScopes,groupSpace,parentSpace} from '../spaces.js';
import {CODE_NEWS_DAYS,newsWords,requestCodeRead,type CodeItem,type CodeNews} from './code-news.js';

/**
 * `github_pull_reads`: one row per linked repository. `since` is how far back its pull requests matter: a week before
 * the first message of its project's groups, looked at again every few hours, so an import of older history reads
 * further back. The first read goes through every pull request updated since `since` (`phase` 'all'), then every one
 * still open ('open'), a page at a time, and is `filled` after. Later reads take what changed after `cursor`. `problem`
 * is why the last read stopped, such as a repository the app may not read or pull requests it may not see. `news_since` is
 * when the first read was done: only what happens after it is news for the task list.
 * `github_pulls`: one row per pull request, `events` its review and merge events as of `events_for`, the `updated_at`
 * they were read at. `github_people`: the names GitHub shows for the people in them, '' for none.
 */
export const githubPullSchema=`
CREATE TABLE IF NOT EXISTS github_pull_reads(
  repo text PRIMARY KEY CHECK(repo=lower(repo)),
  since timestamptz NOT NULL,
  since_at timestamptz NOT NULL DEFAULT now(),
  cursor timestamptz,
  phase text CHECK(phase IN ('all','open')),
  page integer CHECK(page BETWEEN 1 AND 1000),
  filled_at timestamptz,
  read_at timestamptz,
  problem text CHECK(problem IS NULL OR problem~'^[a-z][a-z0-9_]{0,59}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE github_pull_reads ADD COLUMN IF NOT EXISTS news_since timestamptz;
CREATE TABLE IF NOT EXISTS github_pulls(
  repo text NOT NULL CHECK(repo=lower(repo)),
  number integer NOT NULL CHECK(number>0),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 300),
  author text NOT NULL,
  branch text NOT NULL CHECK(length(branch)<=255),
  base text NOT NULL CHECK(length(base)<=255),
  draft boolean NOT NULL,
  state text NOT NULL CHECK(state IN ('open','closed','merged')),
  opened_at timestamptz NOT NULL,
  closed_at timestamptz,
  merged_at timestamptz,
  updated_at timestamptz NOT NULL,
  events jsonb,
  events_for timestamptz,
  PRIMARY KEY(repo,number)
);
CREATE INDEX IF NOT EXISTS github_pulls_open ON github_pulls(repo,opened_at);
CREATE TABLE IF NOT EXISTS github_people(
  login text PRIMARY KEY CHECK(login=lower(login)),
  name text NOT NULL CHECK(length(name)<=100),
  read_at timestamptz NOT NULL DEFAULT now()
);
`;

/** A pull request matters to a read while it is open, and for this long after it was merged, closed or reviewed. */
export const PULL_DAYS=7;
/** At most this many pull requests in a question, newest activity first, in at most this many characters. */
export const PULLS_SHOWN=25,PULLS_ROOM=12000;
/** How far before the first message of a project's groups its pull requests matter, and how often that is looked at. */
const SINCE_DAYS=7,SINCE_HOURS=6;
/** One save holds at most this many pull requests, events of one, people, and names asked for. */
export const SAVE_PULLS=100,PULL_EVENTS=300,SAVE_PEOPLE=50,UNNAMED=20;
/** A plan names at most this many pull requests of one repository whose events are still to read. */
const STALE_SHOWN=50;
const REPO=/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/;
/** A GitHub login, a bot's with its "[bot]", or a team a review was asked of. */
const LOGIN=/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/,WHO=/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?|team:[a-z0-9][a-z0-9_.-]{0,99})$/;
const EVENTS=['requested','unrequested','review','merged','closed','reopened','ready','draft'] as const;
const SAID=['approved','changes_requested','commented'] as const;
type Event={k:typeof EVENTS[number];at:string;by?:string;who?:string;said?:typeof SAID[number]};
const PROBLEM=/^[a-z][a-z0-9_]{0,59}$/;

const time=(value:unknown):string=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)||!Number.isFinite(Date.parse(value)))throw new HttpError(400,'invalid_github_pulls');
  return new Date(Date.parse(value)).toISOString();
};
const maybeTime=(value:unknown):string|null=>value===null?null:time(value);
const text=(value:unknown,most:number,least=0):string=>{
  if(typeof value!=='string'||/[\0]/.test(value))throw new HttpError(400,'invalid_github_pulls');
  const kept=value.replace(/\s+/g,' ').trim();
  if(Array.from(kept).length<least||Array.from(kept).length>most)throw new HttpError(400,'invalid_github_pulls');
  return kept;
};
const login=(value:unknown):string=>{if(typeof value!=='string'||!LOGIN.test(value))throw new HttpError(400,'invalid_github_pulls');return value;};

/** A pull request as GitHub's list shows it, checked field by field. */
function pullRow(value:unknown) {
  const row=object(value);
  if(Object.keys(row).some(key=>!['number','title','author','branch','base','draft','state','opened_at','closed_at','merged_at','updated_at'].includes(key)))
    throw new HttpError(400,'invalid_github_pulls');
  if(!Number.isSafeInteger(row.number)||(row.number as number)<1||typeof row.draft!=='boolean'||!['open','closed','merged'].includes(row.state as string))
    throw new HttpError(400,'invalid_github_pulls');
  const pull={number:row.number as number,title:text(row.title,300,1),author:login(row.author),branch:text(row.branch,255),base:text(row.base,255),draft:row.draft,
    state:row.state as string,opened_at:time(row.opened_at),closed_at:maybeTime(row.closed_at),merged_at:maybeTime(row.merged_at),updated_at:time(row.updated_at)};
  if(pull.state==='merged'&&!pull.merged_at||pull.state==='open'&&pull.closed_at)throw new HttpError(400,'invalid_github_pulls');
  return pull;
}
/** A pull request's review and merge events, checked one by one, oldest first. */
function eventList(value:unknown):Event[] {
  if(!Array.isArray(value)||value.length>PULL_EVENTS)throw new HttpError(400,'invalid_github_pulls');
  return value.map(item=>{
    const event=object(item);
    if(Object.keys(event).some(key=>!['k','at','by','who','said'].includes(key))||!EVENTS.includes(event.k as Event['k']))throw new HttpError(400,'invalid_github_pulls');
    const kept:Event={k:event.k as Event['k'],at:time(event.at)};
    if(event.by!==undefined)kept.by=login(event.by);
    if(event.who!==undefined){if(typeof event.who!=='string'||!WHO.test(event.who))throw new HttpError(400,'invalid_github_pulls');kept.who=event.who;}
    if(event.said!==undefined){const said=SAID.find(word=>word===event.said);if(!said)throw new HttpError(400,'invalid_github_pulls');kept.said=said;}
    if((kept.k==='requested'||kept.k==='unrequested')&&!kept.who||kept.k==='review'&&(!kept.by||!kept.said))throw new HttpError(400,'invalid_github_pulls');
    return kept;
  }).sort((a,b)=>a.at.localeCompare(b.at));
}

/** An event as news for the task list (ADR-0458); null for a review by an app, which is no person's word. */
function newsOf(event:Event):CodeNews['what']|null {
  return event.k!=='review'?event.k:event.by!.endsWith('[bot]')?null:event.said!;
}
/** A pull request as it stood at one moment: its state, whose review it waited for and each reviewer's latest review. */
export function pullAt(pull:{state:string;draft:boolean;opened_at:string;closed_at:string|null;merged_at:string|null;events:readonly Event[]|null},at:string) {
  const events=(pull.events??[]).filter(event=>event.at<=at),waiting=new Set<string>(),reviews=new Map<string,{said:string;at:string}>();
  // Draft or not at that moment: the last change before it, or, before any change, the opposite of the first one.
  const changes=(pull.events??[]).filter(event=>event.k==='ready'||event.k==='draft');
  let draft=changes.length?changes[0]!.k==='ready':pull.draft,closed:string|null=null,merged:string|null=null;
  for(const event of events) {
    if(event.k==='requested')waiting.add(event.who!);
    else if(event.k==='unrequested')waiting.delete(event.who!);
    // A review answers its request, as GitHub takes the reviewer off the list.
    else if(event.k==='review'){waiting.delete(event.by!);reviews.set(event.by!,{said:event.said!,at:event.at});}
    else if(event.k==='ready')draft=false;
    else if(event.k==='draft')draft=true;
    else if(event.k==='merged')merged=event.at;
    else if(event.k==='closed')closed=event.at;
    else if(event.k==='reopened')closed=null;
  }
  // Events read before any timeline, or none at all: the list's own times say when it was merged or closed.
  if(!pull.events) {
    if(pull.merged_at&&pull.merged_at<=at)merged=pull.merged_at;
    else if(pull.closed_at&&pull.closed_at<=at)closed=pull.closed_at;
  }
  const state=merged?'merged':closed?'closed':draft?'draft':'open';
  const last=[pull.opened_at,...events.map(event=>event.at),...(merged?[merged]:[]),...(closed?[closed]:[])].sort().at(-1)!;
  return {state,ended:merged??closed,waiting:[...waiting],reviews:[...reviews].map(([by,review])=>({by,...review})),last};
}

export class GithubPullRepository {
  constructor(private readonly control:pg.Pool,private readonly archive:pg.Pool){}

  /**
   * What the management service reads next (GET /v1/github/pulls): each repository linked to an active project, the
   * least lately read first, with how far its reads got. Rows of repositories no longer linked go first.
   */
  async plan(principal:Reader) {
    admin(principal);
    const linked=`SELECT g.repo FROM github_projects g JOIN projects j ON j.id=g.project_id AND j.state='active'`;
    await this.control.query(`DELETE FROM task_reads WHERE code->>'kind'='pull_request' AND code->>'repo' NOT IN (${linked})`);
    await this.control.query(`DELETE FROM github_pulls WHERE repo NOT IN (${linked})`);
    await this.control.query(`DELETE FROM github_pull_reads WHERE repo NOT IN (${linked})`);
    if(!(await this.control.query('SELECT 1 FROM github_pulls LIMIT 1')).rowCount)await this.control.query('DELETE FROM github_people');
    const rows=(await this.control.query(`SELECT g.repo,g.project_id,r.since,r.since_at,r.filled_at FROM github_projects g JOIN projects j ON j.id=g.project_id AND j.state='active'
      LEFT JOIN github_pull_reads r ON r.repo=g.repo ORDER BY g.repo`)).rows;
    for(const row of rows) {
      if(row.since_at&&Date.now()-new Date(row.since_at).getTime()<SINCE_HOURS*3600000)continue;
      const since=new Date(await this.firstMessage(row.project_id)-SINCE_DAYS*86400000).toISOString();
      // History reaching further back than the first read went is read from the start again; what is kept stays.
      await this.control.query(`INSERT INTO github_pull_reads(repo,since,phase,page) VALUES($1,$2::timestamptz,'all',1)
        ON CONFLICT(repo) DO UPDATE SET since=least(github_pull_reads.since,$2::timestamptz),since_at=now(),
          phase=CASE WHEN $2::timestamptz<github_pull_reads.since THEN 'all' ELSE github_pull_reads.phase END,
          page=CASE WHEN $2::timestamptz<github_pull_reads.since THEN 1 ELSE github_pull_reads.page END,
          filled_at=CASE WHEN $2::timestamptz<github_pull_reads.since THEN NULL ELSE github_pull_reads.filled_at END,updated_at=now()`,[row.repo,since]);
    }
    const plans=(await this.control.query(`SELECT r.* FROM github_pull_reads r WHERE r.repo IN (${linked}) ORDER BY r.read_at NULLS FIRST,r.repo`)).rows;
    // Pull requests whose events an earlier read left unread, newest change first: the next read takes them first.
    const stale=(await this.control.query(`SELECT repo,number,updated_at FROM (SELECT repo,number,updated_at,row_number() OVER (PARTITION BY repo ORDER BY updated_at DESC,number) AS n
      FROM github_pulls WHERE events_for IS NULL OR events_for<updated_at) left_unread WHERE n<=${STALE_SHOWN} ORDER BY repo,updated_at DESC,number`)).rows;
    return {repos:plans.map(row=>({repo:row.repo as string,since:new Date(row.since).toISOString(),cursor:row.cursor?new Date(row.cursor).toISOString():null,
      phase:row.phase as string|null,page:row.page===null?null:Number(row.page),filled:row.filled_at!==null,
      stale:stale.filter(item=>item.repo===row.repo).map(item=>({number:Number(item.number),updated_at:new Date(item.updated_at).toISOString()}))}))};
  }

  /** When the first message of a project's groups was sent, in ms; now when they have none. */
  private async firstMessage(project:string):Promise<number> {
    const groups=(await this.control.query(`SELECT space_id FROM project_assignments WHERE project_id=$1 AND mode='assigned'`,[project])).rows
      .map(row=>row.space_id as string).filter(group=>groupSpace(group)&&!parentSpace(group));
    if(!groups.length)return Date.now();
    const first=(await this.archive.query(`SELECT min(e.occurred_at::bigint) AS at FROM events e WHERE e.scope=ANY($1::text[]) AND ${chatHistorySql('e')}
      AND e.occurred_at ~ '^[0-9]{1,12}$'`,[archiveScopes(groups)])).rows[0]?.at;
    return first===null||first===undefined?Date.now():Number(first)*1000;
  }

  /**
   * What the management service read (POST /v1/github/pulls), for one linked repository: pull requests as GitHub lists
   * them, the events of some, the names of people, and how far the reads got; or `clear`, on Disconnect. Answers which
   * of the saved pull requests need their events read (`stale`) and the people with no name yet (`unnamed`). What is new
   * in them since the first read asks for a read of the project's task list (ADR-0458), in the same transaction, so it
   * is asked for once.
   */
  async save(principal:Reader,input:unknown) {
    admin(principal);
    const body=object(input);
    if(body.clear===true&&Object.keys(body).length===1) {
      await this.control.query('DELETE FROM github_pulls');await this.control.query('DELETE FROM github_pull_reads');await this.control.query('DELETE FROM github_people');
      await this.control.query(`DELETE FROM task_reads WHERE code->>'kind'='pull_request'`);
      return {cleared:true};
    }
    if(Object.keys(body).some(key=>!['repo','pulls','events','people','state'].includes(key))||typeof body.repo!=='string'||!REPO.test(body.repo.toLowerCase()))
      throw new HttpError(400,'invalid_github_pulls');
    const repo=body.repo.toLowerCase();
    const pulls=body.pulls===undefined?[]:Array.isArray(body.pulls)&&body.pulls.length<=SAVE_PULLS?body.pulls.map(pullRow):null;
    const events=body.events===undefined?[]:Array.isArray(body.events)&&body.events.length<=SAVE_PULLS?body.events.map(item=>{
      const value=object(item);
      if(Object.keys(value).some(key=>!['number','updated_at','events'].includes(key))||!Number.isSafeInteger(value.number)||(value.number as number)<1)throw new HttpError(400,'invalid_github_pulls');
      return {number:value.number as number,updated_at:time(value.updated_at),events:eventList(value.events)};
    }):null;
    const people=body.people===undefined?[]:Array.isArray(body.people)&&body.people.length<=SAVE_PEOPLE?body.people.map(item=>{
      const value=object(item);
      if(Object.keys(value).some(key=>!['login','name'].includes(key)))throw new HttpError(400,'invalid_github_pulls');
      return {login:login(value.login).toLowerCase(),name:value.name===null?'':text(value.name,100)};
    }):null;
    const state=body.state===undefined?null:object(body.state);
    if(!pulls||!events||!people)throw new HttpError(400,'invalid_github_pulls');
    if(state&&(Object.keys(state).some(key=>!['cursor','phase','page','filled','problem'].includes(key))
      ||state.phase!==undefined&&state.phase!==null&&!['all','open'].includes(state.phase as string)
      ||state.page!==undefined&&state.page!==null&&!(Number.isSafeInteger(state.page)&&(state.page as number)>=1&&(state.page as number)<=1000)
      ||state.filled!==undefined&&typeof state.filled!=='boolean'
      ||state.problem!==undefined&&state.problem!==null&&!(typeof state.problem==='string'&&PROBLEM.test(state.problem))))
      throw new HttpError(400,'invalid_github_pulls');
    const db=await this.control.connect();
    try {
      await db.query('BEGIN');
      // Only a repository that is linked to an active project now, and planned: one unlinked meanwhile keeps nothing.
      const linked=(await db.query(`SELECT g.project_id,coalesce(r.news_since,r.filled_at) AS news_since FROM github_pull_reads r JOIN github_projects g ON g.repo=r.repo
        JOIN projects j ON j.id=g.project_id AND j.state='active' WHERE r.repo=$1 FOR UPDATE OF r`,[repo])).rows[0];
      if(!linked)throw new HttpError(409,'github_repo_not_linked');
      const kept=new Map((await db.query('SELECT number,events FROM github_pulls WHERE repo=$1 AND number=ANY($2::int[])',[repo,[...pulls,...events].map(item=>item.number)])).rows
        .map(row=>[Number(row.number),(row.events??[]) as Event[]]));
      // What happened since the first read, as long as it is not old by now.
      const from=linked.news_since?Math.max(new Date(linked.news_since).getTime(),Date.now()-CODE_NEWS_DAYS*86400000):Infinity,news=new Map<number,CodeNews[]>();
      const tell=(number:number,item:CodeNews)=>{if(Date.parse(item.at)>from)news.set(number,[...news.get(number)??[],item]);};
      for(const pull of pulls)if(!kept.has(pull.number))tell(pull.number,{at:pull.opened_at,what:'opened',by:pull.author});
      for(const pull of pulls)await db.query(`INSERT INTO github_pulls(repo,number,title,author,branch,base,draft,state,opened_at,closed_at,merged_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(repo,number) DO UPDATE SET title=$3,author=$4,branch=$5,base=$6,draft=$7,state=$8,opened_at=$9,
          closed_at=$10,merged_at=$11,updated_at=$12 WHERE github_pulls.updated_at<=$12`,
        [repo,pull.number,pull.title,pull.author,pull.branch,pull.base,pull.draft,pull.state,pull.opened_at,pull.closed_at,pull.merged_at,pull.updated_at]);
      // Events read for an older version of the pull request than the one kept are not kept over newer ones.
      for(const item of events) {
        if(!(await db.query(`UPDATE github_pulls SET events=$3,events_for=$4 WHERE repo=$1 AND number=$2 AND (events_for IS NULL OR events_for<=$4)`,
          [repo,item.number,JSON.stringify(item.events),item.updated_at])).rowCount)continue;
        const known=new Set((kept.get(item.number)??[]).map(event=>canonical(event))),merged=item.events.some(event=>event.k==='merged');
        for(const event of item.events) {
          const what=newsOf(event);
          // GitHub closes a pull request as it merges it: that is one thing, not two.
          if(!what||what==='closed'&&merged||known.has(canonical(event)))continue;
          tell(item.number,{at:event.at,what,...(event.by?{by:event.by}:{}),...(event.who?{who:event.who}:{})});
        }
      }
      if(news.size)for(const row of (await db.query('SELECT number,branch FROM github_pulls WHERE repo=$1 AND number=ANY($2::int[]) ORDER BY number',[repo,[...news.keys()]])).rows)
        await requestCodeRead(db,linked.project_id,{kind:'pull_request',repo,branch:row.branch,number:Number(row.number),url:`https://github.com/${repo}/pull/${row.number}`,
          news:news.get(Number(row.number))!});
      for(const person of people)await db.query(`INSERT INTO github_people(login,name) VALUES($1,$2) ON CONFLICT(login) DO UPDATE SET name=$2,read_at=now()`,[person.login,person.name]);
      if(state)await db.query(`UPDATE github_pull_reads SET cursor=CASE WHEN $2::timestamptz IS NULL THEN cursor ELSE greatest(cursor,$2) END,
          phase=CASE WHEN $3 THEN $4 ELSE phase END,page=CASE WHEN $3 THEN $5 ELSE page END,
          filled_at=CASE WHEN $6::boolean IS NULL THEN filled_at WHEN $6 THEN coalesce(filled_at,now()) ELSE NULL END,
          news_since=CASE WHEN $6 THEN coalesce(news_since,filled_at,now()) ELSE news_since END,
          read_at=now(),problem=$7,updated_at=now() WHERE repo=$1`,
        [repo,state.cursor===undefined||state.cursor===null?null:time(state.cursor),'phase' in state,state.phase??null,state.page??null,
          state.filled===undefined?null:state.filled,state.problem??null]);
      await db.query('COMMIT');
    } catch(error){await db.query('ROLLBACK');throw error;} finally{db.release();}
    const numbers=pulls.map(pull=>pull.number);
    const stale=numbers.length?(await this.control.query(`SELECT number FROM github_pulls WHERE repo=$1 AND number=ANY($2::int[])
      AND (events_for IS NULL OR events_for<updated_at) ORDER BY number`,[repo,numbers])).rows.map(row=>Number(row.number)):[];
    const unnamed=(await this.control.query(`WITH events AS (SELECT e FROM github_pulls p,jsonb_array_elements(coalesce(p.events,'[]'::jsonb)) e WHERE p.repo=$1),
      logins AS (SELECT lower(author) AS login FROM github_pulls WHERE repo=$1 UNION SELECT lower(e->>'by') FROM events UNION SELECT lower(e->>'who') FROM events)
      SELECT login FROM logins WHERE login IS NOT NULL AND login !~ '^team:' AND login !~ '\\[bot\\]$' AND login NOT IN (SELECT login FROM github_people) ORDER BY login LIMIT ${UNNAMED}`,[repo])).rows
      .map(row=>row.login as string);
    return {stale,unnamed};
  }

  /**
   * The pull requests a read of a message sent at `at` (ms) sees, of the repositories linked to `project`: those open
   * then, and those merged, closed or reviewed in the PULL_DAYS before, newest activity first, as `shown` writes a time.
   */
  async pullsAt(project:string,at:number,shown:(seconds:number)=>string):Promise<Record<string,unknown>[]> {
    return (await this.newsAt(project,at,shown,null)).others;
  }
  /**
   * The same for a read of news of the code (ADR-0458), with the pull request the news is of apart from the `others`: as
   * it stood after its newest piece, sent at `at`, with what is `new`, and who that piece is `by`. `news` is null for a
   * push, and for a pull request no longer kept.
   */
  async newsAt(project:string,at:number,shown:(seconds:number)=>string,item:CodeItem|null):Promise<{news:Record<string,unknown>|null;by?:string;others:Record<string,unknown>[]}> {
    const moment=new Date(at).toISOString(),from=new Date(at-PULL_DAYS*86400000).toISOString();
    const rows=(await this.control.query(`SELECT p.* FROM github_pulls p JOIN github_projects g ON g.repo=p.repo JOIN projects j ON j.id=g.project_id AND j.state='active'
      WHERE g.project_id=$1 AND p.opened_at<=$2 AND (p.closed_at IS NULL OR p.closed_at>=$3)
      ORDER BY p.opened_at DESC LIMIT 400`,[project,moment,from])).rows;
    if(!rows.length)return {news:null,others:[]};
    const repos=[...new Set(rows.map(row=>row.repo as string))],short=new Map<string,string>();
    // A repository goes by its own name, or in full when two linked to the project share it.
    for(const repo of repos){const name=repo.split('/')[1]!;short.set(repo,repos.filter(other=>other.split('/')[1]===name).length>1?repo:name);}
    const kept=rows.map(row=>{
      const events=Array.isArray(row.events)?row.events as Event[]:null;
      const pull={state:row.state as string,draft:row.draft as boolean,opened_at:new Date(row.opened_at).toISOString(),closed_at:row.closed_at?new Date(row.closed_at).toISOString():null,
        merged_at:row.merged_at?new Date(row.merged_at).toISOString():null,events};
      return {row,at:pullAt(pull,moment)};
    }).filter(({at})=>at.state==='open'||at.state==='draft'||at.last>=from||(at.ended??'')>=from).sort((a,b)=>b.at.last.localeCompare(a.at.last));
    const own=(row:Record<string,unknown>)=>item?.kind==='pull_request'&&row.repo===item.repo&&Number(row.number)===item.number;
    const said=item?.kind==='pull_request'?item.news.flatMap(news=>[news.by,news.who]).filter((who):who is string=>!!who):[];
    const logins=[...new Set([...kept.flatMap(({row,at})=>[row.author as string,...at.waiting,...at.reviews.map(review=>review.by)]),...said].map(name=>name.toLowerCase()))];
    const names=new Map((await this.control.query('SELECT login,name FROM github_people WHERE login=ANY($1::text[])',[logins])).rows.map(row=>[row.login as string,row.name as string]));
    const person=(who:string)=>who.startsWith('team:')?'team '+who.slice(5):names.get(who.toLowerCase())?`${names.get(who.toLowerCase())} (${who})`:who;
    const seconds=(iso:string)=>Math.floor(Date.parse(iso)/1000);
    const entry=({row,at:state}:typeof kept[number])=>({repo:short.get(row.repo)!,number:Number(row.number),title:row.title as string,...(row.branch?{branch:row.branch as string}:{}),
      by:person(row.author as string),opened:shown(seconds(new Date(row.opened_at).toISOString())),state:state.state,
      ...(state.ended?{[state.state==='merged'?'merged':'closed']:shown(seconds(state.ended))}:{}),
      ...(state.waiting.length&&!state.ended?{review_from:state.waiting.map(person)}:{}),
      ...(state.reviews.length?{reviews:state.reviews.map(review=>({by:person(review.by),said:review.said.replace('_',' '),at:shown(seconds(review.at))}))}:{})});
    const mine=kept.find(one=>own(one.row)),others:Record<string,unknown>[]=[];let room=PULLS_ROOM;
    for(const one of kept) {
      if(one===mine)continue;
      if(others.length>=PULLS_SHOWN)break;
      const other=entry(one),size=JSON.stringify(other).length;
      if(size>room)break;
      room-=size;others.push(other);
    }
    const last=item?.news.at(-1)?.by;
    return {news:mine?{...entry(mine),new:item!.news.map(({what,by,who,at})=>({what:newsWords(what),
      ...(by?{by:person(by)}:{}),...(who?{from:person(who)}:{}),at:shown(seconds(at))}))}:null,...(last?{by:names.get(last.toLowerCase())||last}:{}),others};
  }

  /** How the reads of each linked repository stand, for the dashboard: pull requests kept, when last read, and why it stopped. */
  async status():Promise<Map<string,{pulls:number;read_at:string|null;filled:boolean;problem:string|null}>> {
    const rows=(await this.control.query(`SELECT r.repo,r.read_at,r.filled_at,r.problem,(SELECT count(*) FROM github_pulls p WHERE p.repo=r.repo)::int AS pulls FROM github_pull_reads r`)).rows;
    return new Map(rows.map(row=>[row.repo as string,{pulls:Number(row.pulls),read_at:row.read_at?new Date(row.read_at).toISOString():null,filled:row.filled_at!==null,problem:row.problem as string|null}]));
  }
}
