/**
 * News of a project's code that starts reads of its task list (ADR-0458): a push to a branch and a merge request that
 * its GitLab reports (ADR-0400), and a pull request that Nocheh's GitHub App finds changed (ADR-0450). What it means for
 * a task is for the reader to judge, so nothing here says what a push or a merge does. Each group of the project reads it
 * once, with its own chat, as a row of task_reads beside the ones of its messages, so one queue reads both, one after
 * the other; `code` holds what the repository said, cut down to a few fixed fields, never code.
 *
 * People push several times in a row, and open a pull request and ask for its review in one go. So a read waits a little
 * for more news of the same branch or pull request, which joins it (`gathers`), until the read begins.
 */
import {randomBytes} from 'node:crypto';
import type pg from 'pg';
import {canonical,digest} from '../archive.js';
import {servedGroups} from '../spaces.js';
import {projectGroups} from './project-groups.js';

/** One thing that happened. A push says how many commits it brought and their first lines, the oldest first, and whether it
 *  made the branch (`created`); a review ask, or one taken back, says whose review (`who`). `by` is the name GitLab shows,
 *  or a login on GitHub. */
export type CodeNews={at:string;what:'pushed'|'opened'|'reopened'|'draft'|'ready'|'requested'|'unrequested'|'approved'|'unapproved'|'changes_requested'|'commented'|'merged'|'closed';
  by?:string;who?:string;commits?:number;titles?:string[];created?:true};
/** What a read is about: one branch pushed to, or one merge or pull request, with its news, the oldest first. `main`: the
 *  repository's main branch. `state` is a merge request's; a pull request's is read from what GitHub said last. */
export type CodeItem={kind:'push'|'merge_request'|'pull_request';repo:string;branch:string;main?:true;number?:number;title?:string;state?:'open'|'draft'|'merged'|'closed';
  url?:string;news:CodeNews[]};
/** What the history of a task keeps of the news that moved it. */
export type CodeSource={kind:CodeItem['kind'];repo:string;branch:string;number?:number;what:CodeNews['what'];url?:string};

/** A read waits this many minutes after the last news of its branch, merge or pull request, and at most CODE_MOST_MINUTES
 *  after the first. */
export const CODE_QUIET_MINUTES={push:3,merge_request:1,pull_request:1} as const,CODE_MOST_MINUTES=15;
/** One read holds at most this many pieces of news, the newest; one group gets at most this many reads of the code in a day. */
export const CODE_NEWS=20,CODE_READS_DAY=300;
/** Older news than this, found late, starts no read: the group has most likely moved on since. */
export const CODE_NEWS_DAYS=3;

/** The name a repository goes by in a question and in a task's history: its own, without the group or owner it is under. */
export const repoName=(repo:string):string=>repo.split('/').at(-1)||repo;
/** The news a task's history, and the owner's list of updates, name as where a change came from: the newest of its read. */
export const codeSource=(item:CodeItem):CodeSource=>({kind:item.kind,repo:repoName(item.repo),branch:item.branch,...(item.number?{number:item.number}:{}),
  what:item.news.at(-1)!.what,...(item.url?{url:item.url}:{})});

/** What happened, in the words a read is told it. */
const WHAT:Partial<Record<CodeNews['what'],string>>={draft:'made a draft',ready:'marked ready for review',requested:'review requested',unrequested:'review request taken back',
  unapproved:'approval taken back',changes_requested:'changes requested',commented:'review with comments only'};
export const newsWords=(what:CodeNews['what']):string=>WHAT[what]??what;

/**
 * Asks for a read of `project`'s task list about `item` for each of the project's groups, while auto update is on. A read
 * of the same branch or pull request that still waits takes the news in instead.
 */
export async function requestCodeRead(db:Pick<pg.PoolClient,'query'>,project:string,item:CodeItem):Promise<void> {
  const groups=await projectGroups(db,project,servedGroups());
  if(!groups.length)return;
  await db.query(`INSERT INTO task_reads AS r(event_id,project_id,group_id,code,gathers,next_at) SELECT v.id,$4,v.group_id,$5::jsonb,v.gathers,now()+make_interval(mins=>$6)
      FROM unnest($1::text[],$2::text[],$3::text[]) v(id,group_id,gathers)
      WHERE coalesce((SELECT (settings->>'auto_update')::boolean FROM owner_task_settings WHERE singleton),true)
        AND (SELECT count(*) FROM task_reads c WHERE c.project_id=$4 AND c.group_id=v.group_id AND c.code IS NOT NULL AND c.created_at>now()-interval '1 day')<$8
    ON CONFLICT(gathers) WHERE gathers IS NOT NULL DO UPDATE SET next_at=least(excluded.next_at,r.created_at+make_interval(mins=>$7)),updated_at=now(),
      code=excluded.code||jsonb_build_object('news',(SELECT jsonb_agg(news ORDER BY news->>'at',n) FROM (SELECT news,n
        FROM jsonb_array_elements((r.code->'news')||(excluded.code->'news')) WITH ORDINALITY held(news,n) ORDER BY news->>'at' DESC,n DESC LIMIT $9) newest))`,
    [groups.map(()=>randomBytes(32).toString('hex')),groups,groups.map(group=>digest(canonical(['task-code-read-v1',project,group,item.kind,item.repo,item.number??item.branch]))),
      project,JSON.stringify(item),CODE_QUIET_MINUTES[item.kind],CODE_MOST_MINUTES,CODE_READS_DAY,CODE_NEWS]);
}
