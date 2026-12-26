import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type IncomingHttpHeaders,type Server} from 'node:http';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gitlabEvents} from '../src/gitlab-hook.js';
import {HttpError} from '../src/http.js';
import {AppClient,DashboardClient,appTarget,miniAppServer} from '../src/mini-app.js';
import {memberAppServer} from '../src/stores/member-app.js';

// A project's GitLab webhook (ADR-0400): what one call is cut down to at the public door, what the door forwards, and
// what nocheh-app's listener hands the store. The store's own checks are in test/store-task-code.test.ts.

const NOW=Date.UTC(2031,0,6,9,0,0),AT='2031-01-06T09:00:00.000Z';
const PROJECT='a1'.repeat(32),SECRET='synthetic-hook-secret-0123456789';
const pushed={object_kind:'push',event_name:'push',before:'1'.repeat(40),after:'c'.repeat(40),ref:'refs/heads/feature/login',checkout_sha:'c'.repeat(40),
  user_name:'Sam Reed',user_username:'sam',user_email:'sam@example.com',project:{path_with_namespace:'shop/site',default_branch:'main',web_url:'https://gitlab.example/shop/site'},
  commits:[{id:'b'.repeat(40),message:'Start the form\n\nWith a long body.',title:'Start the form',timestamp:'2031-01-06T08:00:00+00:00',author:{name:'Sam Reed',email:'sam@example.com'},added:['src/secret-plan.ts']},
    {id:'c'.repeat(40),message:'Tidy the form\n\nSECRETBODY',title:'Tidy the form',url:'https://gitlab.example/shop/site/-/commit/'+'c'.repeat(40),timestamp:'2031-01-06T08:30:00+00:00',author:{name:'Sam Reed',email:'sam@example.com'},modified:['src/form.ts']}],
  total_commits_count:4};
const merged={object_kind:'merge_request',event_type:'merge_request',user:{name:'Mira Chen',username:'mira',email:'mira@example.com'},project:{path_with_namespace:'shop/site'},
  object_attributes:{iid:42,title:'Login page',state:'opened',source_branch:'feature/login',target_branch:'main',url:'https://gitlab.example/shop/site/-/merge_requests/42',
    action:'open',description:'SECRETBODY',updated_at:'2031-01-06T08:45:00.000Z'},changes:{},labels:[]};
// What the push becomes: its branch, who, and the first lines of the commits GitLab lists, the oldest first.
const cut={kind:'push',repo:'shop/site',branch:'feature/login',at:AT,by:'Sam Reed',title:'Tidy the form',commits:4,titles:['Start the form','Tidy the form'],
  url:'https://gitlab.example/shop/site/-/commit/'+'c'.repeat(40),created:false,main:false};
const listen=async(server:Server)=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+(server.address() as {port:number}).port;};

test('a GitLab call is cut down to one event of a few fixed fields, and anything else to none',()=>{
  assert.deepEqual(gitlabEvents(pushed,NOW),[cut]);
  // The head commit is the one the push ends on, wherever it stands in the list; without it, the last one listed.
  assert.equal((gitlabEvents({...pushed,commits:[...pushed.commits].reverse()},NOW)[0] as any).title,'Tidy the form');
  assert.equal((gitlabEvents({...pushed,after:'d'.repeat(40)},NOW)[0] as any).title,'Tidy the form');
  assert.deepEqual(gitlabEvents({...pushed,commits:[{message:'  Only a  message\nand a body'}],total_commits_count:'4',user_name:7,project:null},NOW),
    [{kind:'push',repo:null,branch:'feature/login',at:AT,by:null,title:'Only a message',commits:null,titles:['Only a message'],url:null,created:false,main:false}]);
  // For the read of the task list (ADR-0458): the main branch, each commit once, at most the last twenty, each line cut.
  const main=gitlabEvents({...pushed,ref:'refs/heads/main',commits:Array.from({length:25},(_,index)=>({id:String(index),title:index>22?'Same words':'Step '+index+' '+'x'.repeat(300)}))},NOW)[0] as any;
  assert.deepEqual([main.main,main.titles.length,main.titles[0].slice(0,7),main.titles[0].length,main.titles.at(-1)],[true,19,'Step 5 ',200,'Same words']);
  // A push that makes the branch comes from nothing; with no commit of its own yet, it names none.
  const made=gitlabEvents({...pushed,before:'0'.repeat(40),commits:[],total_commits_count:0},NOW)[0] as any;
  assert.deepEqual([made.created,made.titles,made.commits,made.title],[true,[],0,null]);
  assert.deepEqual(gitlabEvents(merged,NOW),[{kind:'merge_request',repo:'shop/site',branch:'feature/login',at:AT,by:'Mira Chen',title:'Login page',id:42,state:'opened',
    url:'https://gitlab.example/shop/site/-/merge_requests/42',did:'opened',draft:false}]);
  // What was just done to a merge request; none for another update of it.
  const did=(action:unknown,changes:unknown={},more={})=>(gitlabEvents({...merged,object_attributes:{...merged.object_attributes,action,...more},changes},NOW)[0] as any).did;
  assert.deepEqual(['open','reopen','approval','approved','unapproval','unapproved','merge','close','update',7].map(action=>did(action)),
    ['opened','reopened','approved','approved','unapproved','unapproved','merged','closed',null,null]);
  assert.deepEqual([did('update',{draft:{previous:true,current:false}}),did('update',{draft:{previous:false,current:true}}),did('update',{title:{previous:'a',current:'b'}})],['ready','draft',null]);
  assert.equal((gitlabEvents({...merged,object_attributes:{...merged.object_attributes,draft:true}},NOW)[0] as any).draft,true);
  const state=(value:string)=>(gitlabEvents({...merged,object_attributes:{...merged.object_attributes,state:value}},NOW)[0] as any)?.state;
  assert.deepEqual(['opened','locked','merged','closed','draft'].map(state),['opened','opened','merged','closed',undefined]);
  assert.equal((gitlabEvents({...merged,object_attributes:{...merged.object_attributes,url:'http://plain.example/x'}},NOW)[0] as any).url,null);
  // Nothing of the rest goes further: no e-mail address, file name, commit body or description.
  const kept=JSON.stringify([...gitlabEvents(pushed,NOW),...gitlabEvents(merged,NOW)]);
  for(const word of ['example/shop/site"','sam@','mira@','secret-plan','SECRETBODY','form.ts'])assert.ok(!kept.includes(word),word);
  // A deleted branch, a tag, a comment, a pipeline, GitLab's other calls and anything that is not a call at all.
  for(const none of [{...pushed,after:'0'.repeat(40)},{...pushed,ref:'refs/tags/v1'},{...pushed,ref:7},{...pushed,ref:'refs/heads/'+'x'.repeat(201)},{object_kind:'tag_push',ref:'refs/tags/v1'},
    {object_kind:'note'},{object_kind:'pipeline'},{...merged,object_attributes:{...merged.object_attributes,iid:'42'}},{...merged,object_attributes:null},
    {...merged,object_attributes:{...merged.object_attributes,source_branch:null}},null,[],'push',7,{}])assert.deepEqual(gitlabEvents(none,NOW),[]);
});

test('the public door forwards a GitLab call as its few fields with the secret, and tells a caller nothing else',async()=>{
  const forwarded:{method:string;url:string;headers:IncomingHttpHeaders;body:string}[]=[];let answer=200,dashboardCalls=0;
  const app=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    forwarded.push({method:req.method!,url:req.url!,headers:req.headers,body});
    res.writeHead(answer,{'content-type':'application/json'});res.end(answer===200?'{"changed":1}':'{"error":"not_found"}');
  });
  const dashboard=createServer((req,res)=>{dashboardCalls++;res.writeHead(500);res.end();});
  const appBase=await listen(app),dashboardBase=await listen(dashboard),assets=await mkdtemp(join(tmpdir(),'nocheh-hook-'));
  const check={botId:'5550001',ownerId:'4242',key:generateKeyPairSync('ed25519').publicKey};
  const server=miniAppServer({check,assets,dashboard:new DashboardClient({host:'127.0.0.1',port:Number(new URL(dashboardBase).port)}),app:new AppClient(appTarget(appBase)!),now:()=>NOW});
  const base=await listen(server),path='/hooks/gitlab/'+PROJECT;
  const call=(where:string,body:unknown,headers:Record<string,string>={'x-gitlab-token':SECRET},method='POST')=>
    fetch(base+where,{method,headers:{'content-type':'application/json','x-gitlab-event':'Push Hook',...headers},...(method==='POST'?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});
  try {
    const done=await call(path,pushed);
    assert.deepEqual([done.status,await done.json(),done.headers.get('cache-control')],[200,{ok:true},'no-store']);
    assert.equal(forwarded.length,1);
    const sent=forwarded[0]!;
    assert.deepEqual([sent.method,sent.url,sent.headers['x-nocheh-hook-secret']],['POST','/v1/code-hooks/gitlab/'+PROJECT,SECRET]);
    assert.deepEqual(JSON.parse(sent.body),{events:[cut]});
    for(const header of ['x-gitlab-token','x-gitlab-event','authorization','cookie','x-telegram-init-data'])assert.equal(sent.headers[header],undefined,header);
    // GitLab's Test button, or a call about something Nocheh does not keep, is still checked inward, with no events.
    assert.equal((await call(path,{object_kind:'pipeline'})).status,200);
    assert.deepEqual(JSON.parse(forwarded[1]!.body),{events:[]});

    // Whatever nocheh-app refuses, a wrong secret or a project that is not connected, answers the same 404 outside.
    answer=404;
    let refused=await call(path,pushed);assert.deepEqual([refused.status,await refused.json()],[404,{error:'not_found'}]);
    answer=400;
    refused=await call(path,pushed);assert.deepEqual([refused.status,await refused.json()],[404,{error:'not_found'}]);
    // Only a failure of Nocheh's own answers 5xx, which GitLab counts against the webhook.
    answer=503;
    assert.equal((await call(path,pushed)).status,503);
    answer=200;
    // Nothing reaches nocheh-app without a project id and a secret of the right shape, by POST, with a JSON body.
    const before=forwarded.length;
    for(const [where,headers,method] of [[path,{},'POST'],[path,{'x-gitlab-token':'short'},'POST'],[path,{'x-gitlab-token':'has space '+SECRET},'POST'],[path+'?x=1',undefined,'POST'],
      ['/hooks/gitlab/'+'A1'.repeat(32),undefined,'POST'],['/hooks/gitlab/personal',undefined,'POST'],['/hooks/gitlab/'+PROJECT+'/x',undefined,'POST'],
      [path,undefined,'GET']] as const)
      assert.equal((await call(where,pushed,headers as Record<string,string>|undefined,method)).status,404,where+' '+method);
    assert.equal((await call('/hooks/github/'+PROJECT,pushed)).status,405,'no other host has a door');
    assert.equal((await call(path,'not json')).status,400);
    assert.equal((await call(path,'"'+'x'.repeat(2*1024*1024)+'"')).status,413);
    assert.equal(forwarded.length,before,'nothing refused at the door goes inward');
    assert.equal(dashboardCalls,0,'the dashboard is never asked');
    // Without the listener's address the door answers 503.
    const alone=miniAppServer({check,assets,dashboard:new DashboardClient({host:'127.0.0.1',port:1})}),aloneBase=await listen(alone);
    try{assert.equal((await fetch(aloneBase+path,{method:'POST',headers:{'x-gitlab-token':SECRET},body:'{}'})).status,503);}finally{alone.close();}
  } finally {server.close();app.close();dashboard.close();await rm(assets,{recursive:true,force:true});}
});

test('nocheh-app hands a forwarded call to the store with its secret, and says only a fixed code when the store refuses',async()=>{
  const calls:unknown[][]=[];let failure:Error|null=null;
  const code={hook:async(...args:unknown[])=>{calls.push(args);if(failure)throw failure;return {changed:2};}};
  const none=async()=>{throw Error('not expected');};
  const server=memberAppServer({control:{} as never,tasks:{} as never,messages:{} as never,policy:()=>({owner_id:'4242'}) as never,call:none as never,code:code as never},
    {botId:'5550001',key:generateKeyPairSync('ed25519').publicKey});
  const bare=memberAppServer({control:{} as never,tasks:{} as never,messages:{} as never,policy:()=>({owner_id:'4242'}) as never,call:none as never},{botId:'5550001',key:generateKeyPairSync('ed25519').publicKey});
  const base=await listen(server),bareBase=await listen(bare),path='/v1/code-hooks/gitlab/'+PROJECT;
  const post=(where:string,body:string,headers:Record<string,string>={'x-nocheh-hook-secret':SECRET})=>fetch(where,{method:'POST',headers,body});
  try {
    const done=await post(base+path,JSON.stringify({events:[{kind:'push'}]}));
    assert.deepEqual([done.status,await done.json()],[200,{changed:2}]);
    assert.deepEqual(calls,[[PROJECT,SECRET,{events:[{kind:'push'}]}]]);
    // The store decides: here the secret is only passed on, missing or not.
    await post(base+path,'{}',{});
    assert.deepEqual(calls[1],[PROJECT,undefined,{}]);
    failure=new HttpError(404,'not_found');
    const refused=await post(base+path,'{}');assert.deepEqual([refused.status,await refused.json()],[404,{error:'not_found'}]);
    failure=null;
    const before=calls.length;
    assert.equal((await post(base+path,'not json')).status,400);
    assert.equal((await post(base+path,'{}',{'x-nocheh-hook-secret':SECRET,authorization:'Bearer x'})).status,400,'no bearer is ever read on this listener');
    for(const where of [path+'?x=1','/v1/code-hooks/gitlab/personal','/v1/code-hooks/gitlab/'+PROJECT+'/x','/v1/code-hooks/other/'+PROJECT])assert.equal((await post(base+where,'{}')).status,404,where);
    assert.equal((await fetch(base+path,{headers:{'x-nocheh-hook-secret':SECRET}})).status,404,'POST only');
    assert.equal((await post(bareBase+path,'{}')).status,404,'a listener with no code store takes no call');
    assert.equal(calls.length,before);
  } finally {server.close();bare.close();}
});
