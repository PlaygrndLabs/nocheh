/**
 * What one GitLab webhook call says, cut down to the few fixed fields Nocheh keeps (ADR-0400). This runs at the public
 * door, before anything goes inward: a push to a branch becomes one event (branch, who, how many commits, the head
 * commit's first line), a merge request becomes one (branch, number, title, state, address), and every other call,
 * a tag, a comment, a pipeline, a deleted branch, becomes none. No code, no file names, no e-mail address and no
 * commit message beyond its first line goes further. The time of an event is when the call came in.
 *
 * For the reads of the task list a call starts (ADR-0458), an event also names its repository, a push the first line of
 * each commit it lists (GitLab lists the last twenty), its head commit's address, whether it made the branch and whether
 * that is the main branch, and a merge request what was just done to it and whether it is a draft.
 */
export type GitlabEvent={repo:string|null;branch:string;at:string;by:string|null;title:string|null;url:string|null}&(
  {kind:'push';commits:number|null;titles:string[];created:boolean;main:boolean}
  |{kind:'merge_request';id:number;state:'opened'|'merged'|'closed';did:GitlabDid|null;draft:boolean});
/** What was just done to a merge request; null for any other update of it, such as a new label or a new commit, which its
 *  branch's push says. */
export type GitlabDid='opened'|'reopened'|'draft'|'ready'|'approved'|'unapproved'|'merged'|'closed';

const HEADS='refs/heads/';
const record=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const text=(value:unknown,max:number):string|null=>{
  if(typeof value!=='string')return null;
  const line=[...(value.split('\n')[0]??'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim()].slice(0,max).join('');
  return line||null;
};
const STATES:Record<string,'opened'|'merged'|'closed'>={opened:'opened',locked:'opened',merged:'merged',closed:'closed'};
const DID:Record<string,GitlabDid>={open:'opened',reopen:'reopened',approval:'approved',approved:'approved',unapproval:'unapproved',unapproved:'unapproved',merge:'merged',close:'closed'};
const link=(value:unknown):string|null=>typeof value==='string'&&value.length<=500&&value.startsWith('https://')?value:null;
/** GitLab lists at most this many commits of a push. */
const TITLES=20;

export function gitlabEvents(payload:unknown,now:number):GitlabEvent[] {
  const body=record(payload),at=new Date(now).toISOString();
  if(!body)return [];
  const project=record(body.project),repo=text(project?.path_with_namespace,200);
  if(body.object_kind==='push') {
    const ref=typeof body.ref==='string'&&body.ref.startsWith(HEADS)?body.ref.slice(HEADS.length):null;
    // A deleted branch arrives as a push to nothing.
    if(!ref||ref.length>200||typeof body.after!=='string'||/^0+$/.test(body.after))return [];
    const commits=Array.isArray(body.commits)?body.commits.map(record).filter((item):item is Record<string,unknown>=>!!item):[];
    const head=commits.find(item=>item.id===body.after)??commits.at(-1);
    const count=body.total_commits_count,titles=commits.slice(-TITLES).map(item=>text(item.title??item.message,200)).filter((title):title is string=>!!title);
    return [{kind:'push',repo,branch:ref,at,by:text(body.user_name,120),title:text(head?.title??head?.message,300),
      commits:typeof count==='number'&&Number.isSafeInteger(count)&&count>=0?count:null,titles:[...new Set(titles)],url:link(head?.url),
      created:typeof body.before==='string'&&/^0+$/.test(body.before),main:project?.default_branch===ref}];
  }
  if(body.object_kind==='merge_request') {
    const merge=record(body.object_attributes),user=record(body.user);
    const state=typeof merge?.state==='string'?STATES[merge.state]:undefined,id=merge?.iid;
    if(!merge||!state||typeof id!=='number'||!Number.isSafeInteger(id)||id<=0||typeof merge.source_branch!=='string'||merge.source_branch.length>200)return [];
    // One made a draft, or ready, arrives as an update that says so of its draft mark.
    const mark=merge.action==='update'?record(record(body.changes)?.draft):null,marked=mark&&mark.previous!==mark.current?mark.current===true?'draft':mark.current===false?'ready':null:null;
    return [{kind:'merge_request',repo,branch:merge.source_branch,at,by:text(user?.name,120),title:text(merge.title,300),id,state,url:link(merge.url),
      did:marked??(typeof merge.action==='string'?DID[merge.action]??null:null),draft:merge.draft===true}];
  }
  return [];
}
