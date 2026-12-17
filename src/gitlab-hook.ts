/**
 * What one GitLab webhook call says, cut down to the few fixed fields Nocheh keeps (ADR-0400). This runs at the public
 * door, before anything goes inward: a push to a branch becomes one event (branch, who, how many commits, the head
 * commit's first line), a merge request becomes one (branch, number, title, state, address), and every other call,
 * a tag, a comment, a pipeline, a deleted branch, becomes none. No code, no file names, no e-mail address and no
 * commit message beyond its first line goes further. The time of an event is when the call came in.
 */
export type GitlabEvent=
  {kind:'push';branch:string;at:string;by:string|null;title:string|null;commits:number|null}
  |{kind:'merge_request';branch:string;at:string;by:string|null;title:string|null;id:number;state:'opened'|'merged'|'closed';url:string|null};

const HEADS='refs/heads/';
const record=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const text=(value:unknown,max:number):string|null=>{
  if(typeof value!=='string')return null;
  const line=[...(value.split('\n')[0]??'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim()].slice(0,max).join('');
  return line||null;
};
const STATES:Record<string,'opened'|'merged'|'closed'>={opened:'opened',locked:'opened',merged:'merged',closed:'closed'};

export function gitlabEvents(payload:unknown,now:number):GitlabEvent[] {
  const body=record(payload),at=new Date(now).toISOString();
  if(!body)return [];
  if(body.object_kind==='push') {
    const ref=typeof body.ref==='string'&&body.ref.startsWith(HEADS)?body.ref.slice(HEADS.length):null;
    // A deleted branch arrives as a push to nothing.
    if(!ref||ref.length>200||typeof body.after!=='string'||/^0+$/.test(body.after))return [];
    const commits=Array.isArray(body.commits)?body.commits.map(record).filter((item):item is Record<string,unknown>=>!!item):[];
    const head=commits.find(item=>item.id===body.after)??commits.at(-1);
    const count=body.total_commits_count;
    return [{kind:'push',branch:ref,at,by:text(body.user_name,120),title:text(head?.title??head?.message,300),
      commits:typeof count==='number'&&Number.isSafeInteger(count)&&count>=0?count:null}];
  }
  if(body.object_kind==='merge_request') {
    const merge=record(body.object_attributes),user=record(body.user);
    const state=typeof merge?.state==='string'?STATES[merge.state]:undefined,id=merge?.iid;
    if(!merge||!state||typeof id!=='number'||!Number.isSafeInteger(id)||id<=0||typeof merge.source_branch!=='string'||merge.source_branch.length>200)return [];
    return [{kind:'merge_request',branch:merge.source_branch,at,by:text(user?.name,120),title:text(merge.title,300),id,state,
      url:typeof merge.url==='string'&&merge.url.length<=500&&merge.url.startsWith('https://')?merge.url:null}];
  }
  return [];
}
