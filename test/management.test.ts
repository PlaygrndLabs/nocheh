import {test} from 'node:test';
import assert from 'node:assert/strict';
import {operationBlocked,roomFor,uploadName} from '../src/management.js';
import {mkdtemp, mkdir, writeFile, readFile, rm, chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {createServer, get as httpGet} from 'node:http';
import {once} from 'node:events';
import {randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {OwnerLock,FREE_TRIES} from '../src/owner-lock.js';

test('upload paths cannot escape a job or use ambiguous directory components', () => {
  for (const path of ['/tmp/private','../private','export/../private','export\\private','a//b','a/./b','a\0b']) {
    assert.throws(() => uploadName(path), {code:'unsafe_upload_path'});
  }
  assert.equal(uploadName('Chat Export/photos/متن.jpg'), 'Chat Export/photos/متن.jpg');
});

test('an import must leave the disk above the health warning\'s line: a tenth of the disk or 5 GiB, whichever is more', () => {
  const GiB = 1024 ** 3;
  assert.equal(roomFor({free: 26 * GiB, total: 60 * GiB}, 4 * GiB), true);
  assert.equal(roomFor({free: 26 * GiB, total: 60 * GiB}, 20 * GiB), true, '6 GiB stays free');
  assert.equal(roomFor({free: 26 * GiB, total: 60 * GiB}, 20 * GiB + 1), false);
  assert.equal(roomFor({free: 6 * GiB, total: 20 * GiB}, GiB), true, 'a small disk keeps 5 GiB');
  assert.equal(roomFor({free: 6 * GiB, total: 20 * GiB}, GiB + 1), false);
});

test('owner HTTP: denied origins, durable upload/preview, cancelled import resumes with stable identities', {timeout:60000}, async () => {
  const state = await mkdtemp(join(tmpdir(), 'nocheh-management-'));
  const token = 'test-owner-token-'.repeat(4);
  const records = new Map<string, unknown>(); let uploads = 0, slow = false;
  const imports=new Map<string,any>(),confirmations:any[]=[];
  const reviews: any[] = [];
  const archive = createServer(async (req,res) => {
    let raw=''; for await(const chunk of req) raw+=chunk;
    const body=JSON.parse(raw || '{}');
    if(slow) await new Promise(r=>setTimeout(r,300));
    let result:unknown={};
    if(req.url?.startsWith('/v1/workflows/metrics?'))result={range:'7d',family:'browser',buckets:[],observed_at:'2026-09-16T12:00:00Z'};
    if(req.url?.startsWith('/v1/workflows?'))result={workflows:[{id:'a'.repeat(64),state:'waiting'}],next:null};
    if(req.url==='/v1/workflows/'+'a'.repeat(64)+'/retry')result={id:'a'.repeat(64),revision:body.revision+1};
    if(req.url==='/v1/memory/longterm')result={connection:{attached:true,verified:true}};
    if(req.url==='/v1/workflows/imports/confirm'){
      confirmations.push(body);const previous=imports.get(body.id);
      const job={...previous,state:'queued',completed:previous?.completed??0,duplicates:previous?.duplicates??0};
      imports.set(body.id,job);result={owned:true,job};
    }
    if(req.url==='/v1/workflows/imports/cancel'){const job=imports.get(body.id);job.state='cancelled';result={owned:true,job};}
    if(req.method==='GET'&&req.url?.startsWith('/v1/workflows/imports/'))result={owned:true,owner:'inngest',job:imports.get(req.url.split('/').at(-1)!)};
    if(req.url==='/v1/off-record/remove')result={gone:[]};
    if(req.url==='/v1/import') {const duplicate=records.has(body.event.key);records.set(body.event.key,body);result={duplicate};}
    else if(req.url?.endsWith('/retirement'))result={retired:body.retired??false,revision:body.expected_revision??0};
    else if(req.url==='/v1/memory/reviews') reviews.push(body);
    else if(req.url?.endsWith('/bytes')) uploads++;
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));
  });
  archive.listen(0,'127.0.0.1'); await once(archive,'listening');
  const archivePort=(archive.address() as {port:number}).port;
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=(probe.address() as {port:number}).port; await new Promise<void>(r=>probe.close(()=>r()));
  let child:ChildProcess|undefined;
  const base=`http://127.0.0.1:${port}/api/plugins/nocheh`;
  const headers={'X-Hermes-Session-Token':token,'Content-Type':'application/json'};
  const request=async(path:string,body?:unknown)=>{
    const response=await fetch(base+path,{headers,...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    const value=await response.json() as any; assert.ok(response.ok,JSON.stringify(value)); return value;
  };
  const wait=async(check:()=>Promise<boolean>)=>{for(let i=0;i<300;i++){if(await check())return;await new Promise(r=>setTimeout(r,30));}throw new Error('timed out');};
  const start=async()=>{
    child=spawn(process.execPath,[resolve('dist/src/management.js')],{env:{...process.env,NOCHEH_STATE_DIR:state,NOCHEH_DASHBOARD_PORT:String(port)},stdio:'ignore'});
    await wait(async()=>{try{return (await fetch(base+'/health',{headers})).ok;}catch{return false;}});
  };
  const stop=async()=>{if(child&&child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done;}};
  try {
    const setup=spawnSync('python3',['-c',"import sys; from pathlib import Path; from tools.operations.installation.configuration import initialize,write_env,env_path; s=Path(sys.argv[1]); v=initialize(s); v['NOCHEH_PORT']=sys.argv[2]; v['TELEGRAM_BOT_TOKEN']='5550001:'+'A'*35; v['TELEGRAM_OWNER_ID']='4242'; write_env(env_path(s),v)",state,String(archivePort)],{cwd:resolve('.')});
    assert.equal(setup.status,0,setup.stderr.toString());
    const budgetSetup=spawnSync('python3',['-c',"import sys; from pathlib import Path; from services.honcho.meter import Ledger; p=Path(sys.argv[1])/'honcho/ledger/budget.sqlite'; p.parent.mkdir(parents=True,exist_ok=True); Ledger(p).enable_monthly()",state],{cwd:resolve('.')});
    assert.equal(budgetSetup.status,0,budgetSetup.stderr.toString());
    await mkdir(join(state,'admin/dashboard'),{recursive:true});await writeFile(join(state,'admin/dashboard/token'),token);
    await start();
    assert.equal((await fetch(base+'/settings')).status,401);
    assert.equal((await fetch(base+'/honcho/budget')).status,401);
    assert.equal((await fetch(base+'/honcho/budget',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
    assert.equal((await fetch(base+'/settings',{headers:{...headers,Origin:'https://untrusted.example'}})).status,403);
    assert.equal((await fetch(base+'/settings',{headers:{...headers,'Sec-Fetch-Site':'cross-site'}})).status,403);
    // A tab opened from another site, such as Notion sending the browser back, gets only a page that
    // opens the same address again from the dashboard; anything else from another site stays refused.
    // fetch() always sends its own Sec-Fetch-Mode, so these use a plain request as a browser tab would.
    const opened={'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'};
    const open=(path:string,extra:Record<string,string>={})=>new Promise<{status:number;frame:string|undefined;body:string}>((done,fail)=>
      httpGet({host:'127.0.0.1',port,path,headers:{...opened,...extra}},res=>{let body='';res.setEncoding('utf8');res.on('data',part=>body+=part);
        res.on('end',()=>done({status:res.statusCode??0,frame:res.headers['x-frame-options'] as string|undefined,body}));}).on('error',fail));
    const reopen=await open('/?connect=notion&code=c&state=s');
    assert.equal(reopen.status,200);assert.equal(reopen.frame,'DENY');
    assert.equal(reopen.body,'<!doctype html><meta charset="utf-8"><title>Nocheh</title><script>location.replace(location.href)</script>');
    // GitHub sends the browser back to its own return page, which opens the same way.
    const github=await open('/connect/github?code=c&state=s');
    assert.equal(github.status,200);assert.equal(github.body,reopen.body);
    assert.equal((await open('/connect/other')).status,403);
    assert.equal((await open('/',{'Sec-Fetch-Dest':'iframe'})).status,403);
    assert.equal((await open('/',{'Sec-Fetch-Mode':'cors'})).status,403);
    assert.equal((await open('/api/plugins/nocheh/settings',headers)).status,403);
    assert.equal((await open('/',{Host:'evil.example'})).status,403);
    const health=await fetch(base+'/health',{headers});assert.match(health.headers.get('set-cookie')??'',/HttpOnly; SameSite=Strict/);
    assert.equal((await fetch(base+'/settings',{headers:{Cookie:'nocheh_download='+token}})).status,401,'download cookies cannot administer settings');
    const settings=await request('/settings');assert.ok(!JSON.stringify(settings).includes('test-owner-token'));
    const initialBudget=await request('/honcho/budget');assert.equal(initialBudget.limit_usd,5);assert.ok(!('calls' in initialBudget));
    const budgetOperation=randomUUID();
    const changedBudget=await request('/honcho/budget',{limit_cents:700,expected_revision:0,operation_id:budgetOperation});
    assert.equal(changedBudget.limit_usd,7);
    assert.equal((await request('/honcho/budget',{limit_cents:700,expected_revision:0,operation_id:budgetOperation})).revision,1);
    const staleBudget=await fetch(base+'/honcho/budget',{method:'POST',headers,body:JSON.stringify({limit_cents:800,expected_revision:0,operation_id:randomUUID()})});
    assert.equal(staleBudget.status,409);
    const retirement='/sources/'+'a'.repeat(64)+'/retirement';
    assert.equal((await request(retirement)).retired,false);
    assert.equal((await request(retirement,{retired:true,expected_revision:0,operation_id:'owner-test'})).retired,true);
    assert.equal((await fetch(base+'/workflows')).status,401);
    assert.equal((await fetch(base+'/workflows/metrics?range=7d&family=browser')).status,401);
    assert.equal((await fetch(base+'/workflows/metrics?range=7d',{headers:{...headers,Origin:'https://untrusted.example'}})).status,403);
    const metrics=await request('/workflows/metrics?range=7d&family=browser');assert.equal(metrics.family,'browser');assert.equal(metrics.range,'7d');
    const aliasMetrics=await fetch(base.replace('/api/plugins/nocheh','/api/nocheh')+'/workflows/metrics?range=7d&family=browser',{headers});assert.deepEqual(await aliasMetrics.json(),metrics);
    assert.equal((await fetch(base+'/workflows',{headers:{...headers,Origin:'https://untrusted.example'}})).status,403);
    assert.equal((await request('/workflows?limit=1')).workflows[0].state,'waiting');
    // Signed out, the page opens on its sign-in screen: first creating the owner's password.
    const login=base.replace('/api/plugins/nocheh','/api/nocheh/login'),page=base.replace('/api/plugins/nocheh','/');
    const signedOut=await fetch(page);assert.equal(signedOut.headers.get('set-cookie'),null);
    const signedOutPage=await signedOut.text();assert.match(signedOutPage,/window.__NOCHEH_LOGIN__="create"/);assert.doesNotMatch(signedOutPage,/__NOCHEH_CSRF__/);
    assert.equal((await fetch(base+'/settings',{headers:{Cookie:'nocheh_session='+'a'.repeat(43)}})).status,401);
    const created=await fetch(login,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"password":"river-lamp-42"}'});
    assert.equal(created.status,200);assert.match(created.headers.get('set-cookie')??'',/^nocheh_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000$/);
    const wrong=await fetch(login,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"password":"guess-guess"}'});
    assert.equal(wrong.status,401);assert.equal(wrong.headers.get('set-cookie'),null);
    // The browser's own wrong passwords pause it; the owner's ./bin/nocheh dashboard --clear-pause ends the pause.
    for(let miss=2;miss<=FREE_TRIES;miss++)assert.equal((await fetch(login,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"password":"guess-guess"}'})).status,miss<FREE_TRIES?401:429);
    assert.equal((await fetch(login,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"password":"river-lamp-42"}'})).status,429);
    assert.equal(typeof (await (await fetch(login)).json() as any).paused_until,'number');
    assert.deepEqual((await request('/owner-lock')).pauses.map((pause:any)=>pause.who),['browser']);
    assert.deepEqual(await request('/owner-lock/clear-pause',{}),{cleared:1});
    assert.deepEqual(await (await fetch(login)).json(),{state:'sign_in',paused_until:null});
    // The dashboard checks a phone's Telegram launch data again before any password: without it, or forged, no try counts.
    const miniSignIn=base.replace('/api/plugins/nocheh','/api/nocheh/mini-app/sign-in');
    const phoneTry=(launch?:string)=>fetch(miniSignIn,{method:'POST',headers:{'Content-Type':'application/json',...(launch?{'X-Telegram-Init-Data':launch}:{})},body:'{"password":"guess-guess"}'});
    const missing=await phoneTry();assert.equal(missing.status,401);assert.deepEqual(await missing.json(),{error:'telegram_launch_required'});
    const fields={auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:4242,first_name:'Owner'})};
    const signed='5550001:WebAppData\n'+Object.entries(fields).sort(([a],[b])=>a<b?-1:1).map(([k,v])=>k+'='+v).join('\n');
    const forged=new URLSearchParams({...fields,hash:'0'.repeat(64),signature:sign(null,Buffer.from(signed),generateKeyPairSync('ed25519').privateKey).toString('base64url')}).toString();
    for(let attempt=0;attempt<=FREE_TRIES;attempt++){const answer=await phoneTry(forged);assert.equal(answer.status,401);assert.deepEqual(await answer.json(),{error:'telegram_launch_invalid'});}
    assert.deepEqual((await request('/owner-lock')).pauses,[],'refused launch data never reaches the password count');
    const signedIn=await fetch(login,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"password":"river-lamp-42"}'});
    const sessionCookie=signedIn.headers.get('set-cookie')!.split(';')[0]!;
    const root=await fetch(page,{headers:{Cookie:sessionCookie}});
    const csrf=/window.__NOCHEH_CSRF__="([^"]+)"/.exec(await root.text())![1]!;
    // A phone's session reaches only the mini app's routes. Only Telegram can sign launch data the dashboard accepts,
    // so this phone signs in through the password lock directly.
    const phone=(await new OwnerLock(join(state,'admin/owner-lock.json')).signIn('river-lamp-42','phone:4242')).token;
    assert.equal((await fetch(base+'/owner-lock/clear-pause',{method:'POST',headers:{'X-Nocheh-Mini-Session':phone}})).status,404);
    assert.equal((await fetch(base+'/settings/apply',{method:'POST',headers:{'X-Nocheh-Mini-Session':phone}})).status,404);
    assert.equal((await fetch(base+'/owner-lock',{headers:{'X-Nocheh-Mini-Session':phone}})).status,404);
    assert.equal((await fetch(base+'/status',{headers:{'X-Nocheh-Mini-Session':'b'.repeat(43)}})).status,401);
    assert.equal((await fetch(base+'/owner-lock/clear-pause',{method:'POST',headers:{Cookie:sessionCookie,'X-Nocheh-CSRF':csrf,'Content-Type':'application/json'},body:'{}'})).status,404,'only the installation token clears a pause');
    const controlPath='/workflows/'+'a'.repeat(64)+'/retry';
    assert.equal((await fetch(base+controlPath,{method:'POST',headers:{Cookie:sessionCookie,'Content-Type':'application/json'},body:'{"revision":1}'})).status,403);
    assert.equal((await fetch(base+controlPath,{method:'POST',headers:{Cookie:sessionCookie,'X-Nocheh-CSRF':csrf,Origin:'https://untrusted.example'},body:'{"revision":1}'})).status,403);
    const controlled=await fetch(base+controlPath,{method:'POST',headers:{Cookie:sessionCookie,'X-Nocheh-CSRF':csrf,'Content-Type':'application/json'},body:'{"revision":1}'});assert.equal(controlled.status,200);assert.equal((await controlled.json() as any).revision,2);
    const inspection=base.replace('/api/plugins/nocheh','/inngest');
    assert.equal((await fetch(inspection+'/runs')).status,401);
    assert.equal((await fetch(inspection+'/v0/gql',{method:'POST',headers:{Cookie:sessionCookie},body:'{}'})).status,403);
    assert.equal((await fetch(inspection+'/runs',{headers:{Cookie:sessionCookie,Origin:'https://untrusted.example'}})).status,403);
    const job=await request('/jobs',{});
    const document={id:77,type:'private_group',name:'Synthetic export',messages:Array.from({length:12},(_,id)=>({id,type:'message',text:'Exact متن  '+id}))};
    // A large file arrives in pieces; a piece out of order is refused.
    const serialized=Buffer.from(JSON.stringify(document)),half=Math.floor(serialized.length/2);
    assert.equal((await fetch(base+'/jobs/'+job.id+'/upload?name=result.json&offset=0&more=1',{method:'PUT',headers,body:serialized.subarray(0,half)})).status,200);
    assert.equal((await fetch(base+'/jobs/'+job.id+'/upload?name=result.json&offset=1',{method:'PUT',headers,body:serialized.subarray(half)})).status,409);
    const put=await fetch(base+'/jobs/'+job.id+'/upload?name=result.json&offset='+half,{method:'PUT',headers,body:serialized.subarray(half)});assert.equal(put.status,200);
    assert.equal((await put.json() as any).bytes,serialized.length);
    const bad=await fetch(base+'/jobs/'+job.id+'/upload?name=..%2Fescape',{method:'PUT',headers,body:'x'});assert.equal(bad.status,400);
    const preview=await request('/jobs/'+job.id+'/preview',{});assert.equal(preview.preview.messages,12);
    // The owner's chosen size is checked before any upload: over the 4 GB limit, or not a size, is refused (ADR-0352).
    for(const [bytes,status] of [[4*1024**3+1,413],[-1,400],['1',400]] as const)
      assert.equal((await fetch(base+'/jobs',{method:'POST',headers,body:JSON.stringify({bytes})})).status,status);
    // A file the dashboard left out as over 50 MB is named with the preview, and the preview counts it.
    const withVideo=await request('/jobs',{bytes:1000});
    const video={...document,messages:[...document.messages,{id:12,type:'message',text:'Long video',file:'video_files/long.mp4'}]};
    await fetch(base+'/jobs/'+withVideo.id+'/upload?name=Export%2Fresult.json',{method:'PUT',headers,body:JSON.stringify(video)});
    for(const left_out of [[{name:'../escape.mp4',size:60*1024**2}],[{name:'Export/video_files/long.mp4',size:1024}],{}])
      assert.equal((await fetch(base+'/jobs/'+withVideo.id+'/preview',{method:'POST',headers,body:JSON.stringify({left_out})})).status,400);
    const counted=await request('/jobs/'+withVideo.id+'/preview',{left_out:[{name:'Export/video_files/long.mp4',size:60*1024**2}]});
    assert.equal(counted.preview.too_large_files,1);assert.equal(counted.preview.missing_files,0);
    assert.deepEqual(counted.preview.too_large,[{name:'video_files/long.mp4',size:60*1024**2}]);
    const unreadable=await request('/jobs',{});
    await fetch(base+'/jobs/'+unreadable.id+'/upload?name=result.json',{method:'PUT',headers,body:JSON.stringify({chats:{list:[]}})});
    const refused=await fetch(base+'/jobs/'+unreadable.id+'/preview',{method:'POST',headers,body:'{}'});
    assert.equal(refused.status,400);assert.equal((await refused.json() as any).error,'empty_export');
    const failedPreview=await request('/jobs/'+unreadable.id);assert.equal(failedPreview.state,'preview_failed');assert.equal(failedPreview.error,'empty_export');
    slow=true; await request('/jobs/'+job.id+'/start',{mapping:{}});
    assert.equal((await request('/jobs/'+job.id)).state,'running');
    assert.equal(confirmations[0].review_approved,false);assert.equal(confirmations[0].total,12);
    assert.equal((await fetch(base+'/operations',{method:'POST',headers,body:JSON.stringify({action:'shell'})})).status,400);
    await request('/jobs/'+job.id+'/cancel',{});
    assert.equal((await request('/jobs/'+job.id)).state,'cancelled');
    await stop();slow=false;await start();
    assert.deepEqual(await (await fetch(login,{headers:{Cookie:sessionCookie}})).json(),{state:'signed_in',paused_until:null},'a restart keeps the browser signed in');
    assert.equal((await fetch(base+'/jobs/'+job.id+'/start',{method:'POST',headers,body:JSON.stringify({mapping:{},review_approved:true})})).status,409);
    await request('/jobs/'+job.id+'/start',{mapping:{}});
    imports.set(job.id,{state:'completed',completed:12,duplicates:0});
    await wait(async()=>(await request('/jobs/'+job.id)).state==='complete');
    const finished=await request('/jobs/'+job.id);
    assert.equal(finished.completed,12);assert.equal(finished.result.telegram_replies,0);
    assert.equal(finished.review_approved,false);assert.equal(reviews.length,0,'an import alone never queues learning');
    assert.equal(records.size,0);assert.equal(uploads,0,'the dashboard never executes imports directly');
    assert.equal(confirmations.length,2);assert.equal(confirmations[0].configuration_hash,confirmations[1].configuration_hash);
    assert.equal(confirmations[1].resume,true);
    // A written import's uploaded copy is gone: the archive holds the export and its files (ADR-0352). Its record stays.
    await assert.rejects(readFile(join(state,'admin/jobs',job.id,'upload/result.json')),{code:'ENOENT'});
    assert.equal(JSON.parse(await readFile(join(state,'admin/jobs',job.id,'job.json'),'utf8')).preview.messages,12);
    assert.equal((await fetch(base+'/exports/'+job.id+'/download',{headers})).status,409);
    assert.equal((await fetch(base+'/exports/'+job.id+'/download',{headers:{Cookie:'nocheh_download='+token}})).status,409);
    assert.equal((await fetch(base+'/exports/'+job.id+'/download',{headers:{Cookie:'nocheh_download=wrong'}})).status,401);
    assert.equal((await fetch(base+'/exports/'+job.id+'/download',{headers:{Cookie:'nocheh_download='+token,Origin:'https://untrusted.example'}})).status,403);
    const approved=await request('/jobs',{});
    await fetch(base+'/jobs/'+approved.id+'/upload?name=result.json',{method:'PUT',headers,body:JSON.stringify(document)});
    await request('/jobs/'+approved.id+'/preview',{});
    await request('/jobs/'+approved.id+'/start',{mapping:{},review_approved:true});
    assert.ok((await readFile(join(state,'admin/jobs',approved.id,'upload/result.json'),'utf8')).includes('Exact متن  0'),'a running import keeps its upload');
    imports.set(approved.id,{state:'completed',completed:12,duplicates:12});
    await wait(async()=>(await request('/jobs/'+approved.id)).state==='complete');
    assert.equal(confirmations.at(-1).review_approved,true);assert.equal(reviews.length,0,'learning is admitted by the import workflow');
    // The hashtags changed after the check: the import never starts, so its upload goes and it can't be resumed (ADR-0455).
    const outdated=await request('/jobs',{});
    await fetch(base+'/jobs/'+outdated.id+'/upload?name=result.json',{method:'PUT',headers,body:JSON.stringify(document)});
    await request('/jobs/'+outdated.id+'/preview',{});await request('/jobs/'+outdated.id+'/start',{mapping:{}});
    imports.set(outdated.id,{state:'failed',failure_code:'off_record_tags_differ',completed:0,duplicates:0});
    assert.equal((await request('/jobs/'+outdated.id)).error,'off_record_tags_differ');
    await assert.rejects(readFile(join(state,'admin/jobs',outdated.id,'upload/result.json')),{code:'ENOENT'});
    const resumed=await fetch(base+'/jobs/'+outdated.id+'/start',{method:'POST',headers,body:JSON.stringify({mapping:{}})});
    assert.deepEqual([resumed.status,await resumed.json()],[409,{error:'job_not_ready'}]);
    await stop();await start();
    assert.equal((await request('/jobs/'+approved.id)).review_approved,true);
    const invalid=await request('/operations',{action:'restore',options:{backup:'../escape',port:19543}});
    await wait(async()=>(await request('/jobs/'+invalid.id)).state==='failed');
    assert.equal((await request('/jobs/'+invalid.id)).error,'invalid_operation_id');
  } finally {await stop();await new Promise<void>(r=>archive.close(()=>r()));await rm(state,{recursive:true,force:true});}
});

test('a backup, restore or restart waits for a GitHub copy or refresh, and nothing else blocks on it',()=>{
  const free={busy:false,active:0,locked:new Set<string>()};
  assert.equal(operationBlocked(free),false);
  assert.equal(operationBlocked({...free,locked:new Set(['writer-start','notion-connection'])}),false);
  assert.equal(operationBlocked({...free,locked:new Set(['github-connection'])}),true);
  assert.equal(operationBlocked({...free,busy:true}),true);assert.equal(operationBlocked({...free,active:1}),true);
});

test('owner HTTP: GitHub copies run one at a time, Connect, Remove and Disconnect never wait for one, and a backup waits',{timeout:60000},async()=>{
  const state=await mkdtemp(join(tmpdir(),'nocheh-management-github-')),token='test-owner-token-'.repeat(4);
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=(probe.address() as {port:number}).port;await new Promise<void>(r=>probe.close(()=>r()));
  // The stub interpreter holds a copy until the test lets it go; every other operation goes to the real management module.
  const stub=join(state,'python-stub'),release=join(state,'release'),seen=join(state,'seen');
  await writeFile(stub,['#!/usr/bin/env python3','import json, os, subprocess, sys, time',
    'raw=sys.stdin.buffer.read();operation=json.loads(raw).get("operation")',
    `with open(${JSON.stringify(seen)},"a") as log: log.write(str(operation)+"\\n")`,
    'if operation=="github.copy":',
    `    while not os.path.exists(${JSON.stringify(release)}): time.sleep(0.05)`,
    '    print(json.dumps({"result":{"state":"current"}}),flush=True);sys.exit(0)',
    'sys.exit(subprocess.run(["python3","-m","tools.runtime.management"],input=raw).returncode)',''].join('\n'));
  await chmod(stub,0o700);
  let child:ChildProcess|undefined;
  const base=`http://127.0.0.1:${port}/api/plugins/nocheh`,headers={'X-Hermes-Session-Token':token,'Content-Type':'application/json'};
  const post=async(path:string,body:unknown={})=>{const response=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as any};};
  const operations=async()=>(await readFile(seen,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  try {
    const setup=spawnSync('python3',['-c',"import sys; from pathlib import Path; from tools.operations.installation.configuration import initialize,write_env,env_path; s=Path(sys.argv[1]); v=initialize(s); write_env(env_path(s),v)",state],{cwd:resolve('.')});
    assert.equal(setup.status,0,setup.stderr.toString());
    await mkdir(join(state,'admin/dashboard'),{recursive:true});await writeFile(join(state,'admin/dashboard/token'),token);
    child=spawn(process.execPath,[resolve('dist/src/management.js')],{env:{...process.env,NOCHEH_STATE_DIR:state,NOCHEH_DASHBOARD_PORT:String(port),NOCHEH_PYTHON:stub},stdio:'ignore'});
    for(let i=0;;i++){try{if((await fetch(base+'/health',{headers})).ok)break;}catch{}if(i>300)throw Error('timed out');await new Promise(r=>setTimeout(r,30));}
    const copying=post('/connections/github/copy',{repo:'example-org/widgets'});
    for(let i=0;!(await operations()).includes('github.copy');i++){if(i>300)throw Error('the copy never started');await new Promise(r=>setTimeout(r,30));}
    assert.deepEqual(await post('/connections/github/copy',{repo:'example-org/widgets'}),{status:409,body:{error:'job_busy'}},'one copy at a time');
    assert.deepEqual(await post('/connections/github/list'),{status:409,body:{error:'job_busy'}});
    // Connecting, Remove and Disconnect reach github.py at once, whatever it answers here.
    const bodies:Record<string,unknown>={start:{redirect:'http://localhost:'+port+'/connect/github'},finish:{code:'code',state:'state'},remove:{repo:'example-org/widgets'},disconnect:{}};
    for(const action of ['start','finish','remove','disconnect']) {
      const answer=await post('/connections/github/'+action,bodies[action]);
      assert.ok(!['job_busy','wait_for_active_jobs'].includes(answer.body.error),action+': '+JSON.stringify(answer));
      assert.ok((await operations()).includes('github.'+action),action);
    }
    assert.deepEqual(await post('/operations',{action:'backup'}),{status:409,body:{error:'wait_for_active_jobs'}},'no backup stops the app under a copy');
    assert.ok(!(await operations()).includes('operations.run'));
    await writeFile(release,'');
    assert.deepEqual(await copying,{status:200,body:{state:'current'}});
    assert.notEqual((await post('/connections/github/list')).body.error,'job_busy','the lock is free again');
    // GitHub's way back keeps only its own values, in their own shapes, and needs no session.
    const back=await fetch(`http://127.0.0.1:${port}/connect/github?code=abc123&state=s-1_x&installation_id=77&setup_action=install&next=https://elsewhere.example`,{redirect:'manual'});
    assert.equal(back.status,302);
    assert.equal(back.headers.get('location'),'/?connect=github&code=abc123&state=s-1_x&installation_id=77&setup_action=install');
    const odd=await fetch(`http://127.0.0.1:${port}/connect/github?code=a%2Fb&setup_action=delete&installation_id=x`,{redirect:'manual'});
    assert.equal(odd.headers.get('location'),'/?connect=github');
  } finally {
    if(child&&child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done;}
    await rm(state,{recursive:true,force:true});
  }
});
