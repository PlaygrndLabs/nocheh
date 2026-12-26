import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import pg from 'pg';
import {canonical,digest,type Envelope} from '../src/archive.js';
import {keyPass} from './one-time-key-pass.js';
import type {Settings} from '../src/config.js';
import {connectStores,initializeStoreDatabases,type StorePools} from '../src/stores/connections.js';
import {fixtureServices,type FakeCall} from './fixture-agent.js';
import {chatRowForTest} from './fixture-seeded-chats.js';
import {HttpError} from '../src/http.js';
import {storageServer} from '../src/stores/server.js';
import {memoryStepFailed,memoryStepWorked} from '../src/stores/note-sources.js';
import {startStorageCapture} from '../src/stores/worker.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {recordScheduleDefinition} from '../src/stores/schedules.js';

test('separated application captures through control outages, exposes owner repositories and fences inactive restores',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();
  try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const connected=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-store-http-')),key='http:'+Date.now(),token=digest(key);
  let controlDown=false,archiveDown=false;
  const unavailable=(pool:pg.Pool,down:()=>boolean)=>new Proxy(pool,{get(target,key){
    const value=Reflect.get(target,key);if(typeof value!=='function')return value;
    return (...args:unknown[])=>{if(down()&&['query','connect'].includes(String(key)))return Promise.reject(Error('fixture database outage'));return value.apply(target,args);};
  }});
  const stores:StorePools={...connected,archive:unavailable(connected.archive,()=>archiveDown),control:unavailable(connected.control,()=>controlDown)};
  const policy={enabled:true,owner_id:'123',group_ids:['-42']};let nativeCalls=0;
  // A group with a known name for the recall labels, its own on every run so nothing else names it.
  const named='-'+Date.now()+'7',where=(space:unknown,owner=false,answer=false,group?:string)=>({space,owner,answer,...(group?{answer_group:group}:{})});
  const recalled=[{profile:'p-owner',...where('123',true),kind:'native_note',file:'MEMORY.md',text:'Juniper owner note',citations:[],
      note:{key:'d'.repeat(64),origins:[{by:'unknown'}],more:0,cites:[]}},
    {profile:'p-group',...where(named),kind:'native_note',file:'MEMORY.md',text:'Juniper group note',citations:[]},
    {profile:'p-topic',...where(named+'/topic/9'),kind:'native_session',session:'s1',text:'Juniper topic talk',role:'assistant'},
    {profile:'p-answer',...where('123',false,true,'“Synthetic Forum”'),kind:'native_session',session:'s2',text:'Juniper answer'},
    {profile:'p-answer-old',...where('123',false,true),kind:'native_session',session:'s3',text:'Juniper older answer'},
    {profile:'p-unknown',...where(null),kind:'native_note',file:'USER.md',text:'Juniper unknown',citations:[]}];
  const runtime:FakeCall=async(operation,input)=>{
    if(operation==='status')return {ok:true};
    if(operation==='telegram.status')return {ok:true,telegram:'connected',telegram_details:{state:'connected'}};
    if(operation==='guard.detect')return {literals:[]};
    if(operation==='prompts.defaults')return {defaults:{'reply.common':'Common','reply.owner':'Owner','reply.group':'Group','reply.private':'Private answer','reply.member':'Member','reply.member_read':'Member read','memory.limited':'Limited',
      'memory.evidence':'Evidence','memory.notes_review':'Review','guard.secret_check':'Secrets','sharing.group_filter':'Filter','images.read':'Images','tasks.auto_update':'Task updates','tasks.workflow':'Workflow','tasks.scan':'Scan','tasks.look':'Look','tasks.code':'Code','tasks.title':'Title','tasks.words':'Words','files.summarize':'Summaries','reply.scheduled':'Scheduled','reply.schedules':'Schedules','reply.member_schedules':'Member schedules','reply.owner_name':'Owner name {name}','reply.owner_aliases':'Owner aliases {name} {aliases}'}};
    if(operation.startsWith('persona.')||operation==='config.read'||operation==='schedules.manage')return {operation,input};
    if(operation==='telegram.notice')return {state:'done'};
    if(operation==='memory.read')return {scope:input.scope,profile:'p-owner',memories:[{name:'MEMORY.md',text:'Juniper',
      entries:[{target:'memory',text:'Juniper',key:'e'.repeat(64),origins:[{by:'unknown'}],more:0,cites:[]}]}],sessions:[]};
    if(operation==='memory.recall'){nativeCalls++;assert.equal(input.generation,(await services.guards.state()).generation);assert.equal(input.guard_epoch,(await services.guards.state()).epoch);return {hits:recalled,truncated:false,next_profile:null};}
    throw Error('unexpected external operation');
  };
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>policy,serviceToken:token,runtime,memoryEngine:honchoEngine(async()=>{throw Error('no native provider calls');})});
  const settings:Settings={service:'nocheh-app',host:'127.0.0.1',port:0,token,agentKey:digest('agent:'+token),databasePassword:'',storageLayout:'original-only-v1',dataDir:root,
    hermesUrl:'http://fixture',telegramUrl:'http://fixture',whatsappUrl:'http://fixture',honchoUrl:'http://fixture',honchoEnabled:false,memoryToken:'',memoryMeterUrl:'http://fixture',guardMode:'on',detectorVersion:'fixture',assistant:policy};
  await mkdir(join(root,'workflows'),{recursive:true});await writeFile(join(root,'workflows/inactive'),'fixture: no Inngest connection');
  await services.guards.reconcile();await services.guards.setMode('on');
  const worker=startStorageCapture(services,settings,25),server=storageServer(services,settings,runtime,worker.status,undefined,{'telegram.status':true});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');const base='http://127.0.0.1:'+address.port;
  const request=async(path:string,body?:unknown,status=200,credential=token)=>{
    const response=await fetch(base+path,{headers:{authorization:'Bearer '+credential},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    const result=await response.json() as any;assert.equal(response.status,status,JSON.stringify(result));return result;
  };
  const until=async(check:()=>Promise<boolean>)=>{for(let i=0;i<400;i++){if(await check())return;await new Promise(r=>setTimeout(r,25));}assert.fail('fixture progress timeout');};
  try {
    // Initial policy configuration changes the guard epoch. Let startup finish
    // before injecting outages or creating credentials bound to that epoch.
    await until(async()=>worker.status().guards==='ready');
    assert.deepEqual((await request('/health')).databases,{archive:'ready',derived:'ready',control:'ready'});
    const initialStatus=await request('/v1/status');
    assert.equal(initialStatus.guard_mode,'on');assert.equal(initialStatus.storage_layout,'original-only-v1');
    assert.equal(typeof initialStatus.archive.events,'number');assert.ok(Array.isArray(initialStatus.archive.artifacts));
    assert.deepEqual(initialStatus.chat_sends,{window_hours:24,sent:0,failed:0,uncertain:0,not_sent:0,problems:0,problem_kinds:{},last_problem_at:null,latest_problems:[]});
    // Today's memory steps Hermes can't see, which the owner's notice adds to its notes and memory lines (ADR-0257).
    const memoryDay=(status:any,kind:string)=>status.memory_problems.find((row:any)=>row.kind===kind)??{done:0,failed:0};
    const notesBefore=memoryDay(initialStatus,'notes');
    await memoryStepFailed(connected.control,'notes','test',new HttpError(500,'test_failure'));
    await memoryStepFailed(connected.control,'memory_read','test',new HttpError(500,'test_failure'));await memoryStepWorked(connected.control,'memory_read');
    const memoryStatus=await request('/v1/status'),notesAfter=memoryDay(memoryStatus,'notes');
    assert.ok(notesAfter.failed>notesBefore.failed);assert.match(notesAfter.day,/^\d{4}-\d{2}-\d{2}$/);
    assert.ok(memoryDay(memoryStatus,'memory_read').done>0,'a step that worked after a failure');
    assert.ok(memoryStatus.memory_problems.every((row:any)=>Object.keys(row).sort().join()==='day,done,failed,kind'),'counts only');
    // The worker takes the front door's send records; Health and the owner's list show what failed.
    const send={version:1,key:'send:telegram:4242:'+digest(key).slice(0,32),channel:'telegram',account:'4242',at:new Date().toISOString(),kind:'reaction',
      method:'setMessageReaction',chat:'-42',topic:null,message_id:5,detail:'👀',state:'failed',status:400,error_code:'no_permission',reference:null,ms:80};
    await mkdir(join(root,'spool/sends'),{recursive:true});await writeFile(join(root,'spool/sends',digest(send.key)+'.json'),canonical(send));
    await until(async()=>!(await readdir(join(root,'spool/sends'))).length);
    const sendStatus=(await request('/v1/status')).chat_sends;
    assert.equal(sendStatus.problems,1);assert.deepEqual(sendStatus.problem_kinds,{reaction:1});assert.equal(sendStatus.latest_problems[0].error_code,'no_permission');
    assert.deepEqual((await request('/v1/chat-sends?filter=problems')).records.map((row:any)=>[row.kind,row.detail,row.chat]),[['reaction','👀','-42']]);
    await request('/v1/chat-sends?limit=101',undefined,400);
    const runtimeStatus=await request('/v1/runtime');
    assert.equal(runtimeStatus.status.telegram,'connected');assert.equal(runtimeStatus.agent.id,'hermes');assert.equal(runtimeStatus.agent.capabilities.persona,true);
    // A signed pass whose one-time key was never minted reaches nothing (ADR-0305).
    await request('/v1/runtime',undefined,401,keyPass(token,'123',Date.now()+60000));
    const persona={action:'persona',scope:'default',role:'Fixture role',skills:[],revision:'r1'};
    assert.deepEqual(await request('/v1/agent/manage',persona),{operation:'persona.write',input:{scope:'default',role:'Fixture role',skills:[],revision:'r1'}});
    assert.equal((await request('/v1/agent/manage',{action:'persona',scope:'default'})).operation,'persona.read');
    assert.equal((await request('/v1/agent/manage',{action:'preferences',scope:'default'})).operation,'config.read');
    await request('/v1/agent/manage',{action:'unknown'},400);
    // The Notes page reads each note's source in the owner's words; what Hermes recorded stays behind (ADR-0257).
    assert.deepEqual((await request('/v1/agent/manage',{action:'memory',scope:'123'})).memories[0].entries,[{target:'memory',text:'Juniper',from:'unknown',label:'Source not recorded',day:null,originals:[]}]);
    // Hermes's lookup takes the agent login (or the admin bearer), never a pass, and a body not as Hermes writes it is refused.
    const lookup={notes:[{key:'e'.repeat(64),origins:[{by:'unknown'}],more:0,cites:[]}],space:'123'};
    assert.deepEqual(await request('/internal/notes/sources',lookup),{labels:{['e'.repeat(64)]:{from:'unknown',label:'source not recorded'}}});
    await request('/internal/notes/sources',lookup,401,keyPass(token,'123',Date.now()+60000));
    await request('/internal/notes/sources',{notes:[{key:'e'.repeat(64),origins:[{by:'owner'}]}]},400);
    const prompts=await request('/v1/prompts');
    assert.equal(prompts.defaults['reply.owner'],'Owner');assert.match(prompts.defaults['learning.interpret'],/\{trigger_id\}/);assert.deepEqual(prompts.texts,{});
    const saved=await request('/v1/prompts',{texts:{'reply.owner':' Answer in Persian. '},revision:prompts.revision});
    assert.deepEqual(saved.texts,{'reply.owner':'Answer in Persian.'});
    await request('/v1/prompts',{texts:{'reply.group':'Stale'},revision:prompts.revision},409);
    await request('/v1/prompts',{texts:{'learning.interpret':'No values'},revision:saved.revision},400);
    assert.deepEqual((await request('/v1/prompts',{texts:{'reply.owner':null},revision:saved.revision})).texts,{});
    assert.equal((await request('/v1/security/policy')).source,'owner security policy');
    await request('/v1/security/preview',{action_id:digest(key)},404);
    const unchanged=await services.guards.state();
    const project=await request('/v1/projects',{name:key,description:'HTTP rehearsal',state:'active',expected_revision:0,operation_id:key+':project'});
    assert.equal(project.name,key);
    // Hermes asks whether a chat's notes cross the epochs since; a project change keeps only the owner's chat's (ADR-0292).
    const across={generation:unchanged.generation,from:unchanged.epoch,to:(await services.guards.state()).epoch};
    assert.deepEqual(await request('/internal/notes/carry',{...across,owner:true}),{carry:true});
    assert.deepEqual(await request('/internal/notes/carry',{...across,owner:false}),{carry:false});
    assert.deepEqual(await request('/internal/notes/carry',{...across,owner:true},200,settings.agentKey),{carry:true},'Hermes asks with the agent login');
    await request('/internal/notes/carry',{...across,owner:true},401,keyPass(token,'123',Date.now()+60000));
    await request('/internal/notes/carry',{...across,owner:'yes'},400);
    const event:Envelope={version:1,key,origin:'live',bot_id:'fixture',kind:'telegram_update',scope:'123',source_id:String(Date.now()),revision:'1',occurred_at:null,text:'Original HTTP observation',
      payload:{message:{message_id:Date.now(),chat:{id:123,type:'private'},from:{id:123},text:'Original HTTP observation'}}};
    controlDown=true;archiveDown=true;
    await request('/health',undefined,503);
    await request('/v1/status',undefined,503);
    // A pass never ingests; while the control store is down its key cannot even be looked up, so it fails closed (ADR-0305).
    await request('/v1/ingest',event,503,keyPass(token,'123',Date.now()+60000));
    const accepted=await request('/v1/ingest',event,202);assert.equal(accepted.state,'spooled');
    // The dashboard chat page is off until Nocheh has its own chat page: browser input is refused even with the service
    // token, and nothing is spooled for it.
    const ownerProfile='nocheh-'+digest('123').slice(0,24);
    const browserInput={scope:'123',profile:ownerProfile,conversation:'http-'+Date.now(),id:'submission',text:'Original browser observation',files:[]};
    for(const credential of [token,keyPass(token,'123',Date.now()+60000)])
      assert.equal((await request('/v1/browser/input',browserInput,404,credential)).error,'browser_chat_off');
    const path=join(root,'spool/pending',digest(key)+'.json');assert.equal(JSON.parse(await readFile(path,'utf8')).text,event.text);
    assert.deepEqual((await readdir(join(root,'spool/pending'))).filter(name=>name.endsWith('.json')),[digest(key)+'.json'],'nothing is spooled for browser input');
    await request('/v1/ingest',event,202);
    await request('/v1/ingest',{...event,text:'Changed observation'},409);
    archiveDown=false;
    await until(async()=>!!(await connected.archive.query('SELECT 1 FROM events WHERE id=$1',[digest(key)])).rowCount);
    assert.ok((await readdir(join(root,'spool/pending'))).includes(digest(key)+'.json'),'control outage retains the spool after archive commit');
    controlDown=false;
    await until(async()=>!(await readdir(join(root,'spool/pending'))).includes(digest(key)+'.json'));
    assert.equal((await connected.archive.query('SELECT count(*)::int AS count FROM events WHERE id=$1',[digest(key)])).rows[0].count,1);
    assert.equal((await connected.control.query('SELECT state FROM source_intakes WHERE event_id=$1',[digest(key)])).rows[0].state,'ready');
    assert.equal((await request('/v1/status')).archive.events,initialStatus.archive.events+1,'overview counts original observations from archive storage');
    const captured=(await services.archive.captured(digest(key))).reference;
    const legacyRuntime={event:{...event,key:key+':legacy-runtime',origin:'generated',kind:'runtime_context'},received_at:'2026-09-01T00:00:00.000Z',artifacts:[],derived:[]};
    const legacyImported=await request('/v1/import',legacyRuntime);assert.equal(legacyImported.store,'derived');
    assert.equal((await request('/v1/imports/legacy/'+legacyImported.id)).records.length,1);
    assert.equal((await connected.archive.query('SELECT 1 FROM events WHERE id=$1',[legacyImported.id])).rowCount,0);
    const output=await services.derived.record({operation_id:key+':derivative',source:captured,kind:'extracted_text',content:Buffer.from('Synthetic derived reading'),producer:'fixture',producer_version:'1',configuration:{}});
    await services.guards.prepare(output,'fixture',services.detect);
    const finish=services.selections.finish.bind(services.selections);services.selections.finish=async()=>{throw Error('lost selection completion');};
    try{await assert.rejects(services.selections.activate(output,null,key+':selection'),/lost selection completion/);}finally{services.selections.finish=finish;}
    await until(async()=>!(await connected.control.query("SELECT 1 FROM guard_publications WHERE id=$1 AND state='pending'",[key+':selection'])).rowCount);
    assert.equal((await services.selections.current(captured.id,null,'extracted_text',await services.guards.state())).id,output.id,'worker repairs interrupted selection publication');
    await services.guards.prepare((await services.archive.captured(digest(key))).reference,'fixture',services.detect);
    const turnKey=(attempt:string,person='owner')=>({kind:'turn' as const,subject:digest(key),attempt,person});
    const binding=await services.guards.state(),credential=await services.prepared.audience.turn(token,{scope:null,space:'123'},digest(key),Date.now()+60000,turnKey('owner'));
    assert.equal((await request('/v1/memory/check',undefined,200,credential)).valid,true);
    const mismatched=await services.prepared.audience.turn(token,{scope:'-42',space:'-42'},digest(key),Date.now()+60000,turnKey('group'));
    assert.equal((await request('/v1/memory/check',undefined,200,mismatched)).valid,false);
    await request('/v1/status',undefined,403,credential);
    // A reply's key reaches the turn's routes only, never the owner's dashboard (ADR-0305).
    assert.equal((await request('/v1/runtime',undefined,403,credential)).error,'one_time_key_route_denied');
    await request('/v1/chat-sends',undefined,403,credential);
    assert.equal((await request('/v1/events/'+digest(key),undefined,200,credential)).event.text,event.text);
    // The owner's list and detail say who wrote it, whether its assistant copy is ready and its reply state.
    const ownerRead=await request('/v1/events/'+digest(key));
    assert.deepEqual(ownerRead.sender,{name:null,username:null,id:'123'});assert.equal(ownerRead.agent_copy.state,'ready');
    const scopedRead=await request('/v1/events/'+digest(key),undefined,200,credential);
    for(const field of ['sender','agent_copy','assistant_state','reply_messages'])assert.ok(!(field in scopedRead),field);
    // archive_read asks for the thread around a message (ADR-0261); the same read without it stays today's.
    const opened=await request('/v1/events/'+digest(key)+'?replies=3&chain=1',undefined,200,credential);
    assert.deepEqual([typeof opened.tag,opened.by,opened.replies],['string','file',{count:0,items:[]}],'its text was read from a file above');assert.ok(!('tag' in scopedRead));
    for(const asked of ['replies=11','chain=6','replies=-1','chain=x'])await request('/v1/events/'+digest(key)+'?'+asked,undefined,400,credential);
    const listed=(await request('/v1/data?scope=123')).records.find((row:any)=>row.id===digest(key));
    assert.deepEqual(listed.sender,ownerRead.sender);assert.deepEqual(listed.agent_copy,ownerRead.agent_copy);
    await request('/v1/runtime/profiles',undefined,403,credential);
    const profiles=await request('/v1/runtime/profiles');assert.ok(profiles.profiles.some((p:any)=>p.is_default));
    assert.equal((await request('/v1/runtime/profiles/resolve',{profile:'default'})).space,'123');
    // Hermes's own calls take the agent login, its own kind of caller (ADR-0295): it reads profiles and the chat list and
    // runs schedules and background runs (below), and nothing else. The owner's admin bearer still reaches every one.
    const agentKey=settings.agentKey,refused=(error:any)=>assert.equal(error.error,'agent_route_not_allowed');
    assert.deepEqual(await request('/v1/runtime/profiles',undefined,200,agentKey),profiles);
    assert.equal((await request('/v1/runtime/profiles/resolve',{profile:'default'},200,agentKey)).space,'123');
    refused(await request('/v1/runtime/profiles',{name:'Agent',state:'active',expected_revision:0,operation_id:'agent-save'},403,agentKey));
    assert.deepEqual(await request('/internal/chats',undefined,200,agentKey),await request('/internal/chats'));
    assert.deepEqual(await request('/internal/notes/sources',lookup,200,agentKey),await request('/internal/notes/sources',lookup));
    assert.deepEqual(await request('/internal/sources/retired',{event_ids:[digest(key)]},200,agentKey),await request('/internal/sources/retired',{event_ids:[digest(key)]}));
    for(const credential of [agentKey,token])
      assert.equal((await request('/v1/background/finish',{event_id:'f'.repeat(64),actor:'fixture'},403,credential)).error,'run_actor_mismatch');
    for(const [path,body] of [['/v1/status',undefined],['/v1/runtime',undefined],['/v1/agent/manage',{action:'persona',scope:'default'}],['/mcp',{}],
      ['/v1/background/cancel',{event_id:'f'.repeat(64)}],['/v1/memory/spaces',undefined],['/v1/ingest',{}],['/internal/chats/leave',{id:'a'.repeat(64),chat_id:'-1'}],
      ['/v1/scheduler/ownership',{}],['/v1/schedules/turn',{}],['/v1/data?scope=123',undefined],['/internal/chats?all=1',undefined],['/v1/browser/admit',{}]] as const)
      if(path.startsWith('/v1/browser/'))assert.equal((await request(path,body,404,agentKey)).error,'browser_chat_off');
      else refused(await request(path,body,403,agentKey));
    // Read as a pass, the agent login is none.
    assert.equal((await request('/v1/events/'+digest(key),undefined,403,agentKey)).error,'agent_route_not_allowed');
    // No browser run is admitted, claimed or delivered, so none can hand out a pass. A closed run's pass is checked on
    // the scheduled run below.
    for(const operation of ['admit','workflow-context','claim','prepare','heartbeat','finish','observe','undelivered','delivered'])
      assert.equal((await request('/v1/browser/'+operation,{...browserInput,event_id:digest(key)},404)).error,'browser_chat_off',operation);
    // Nocheh alone decides that a schedule is set or fired (ADR-0290): ownership, delivery and a schedule's message are its
    // own, Hermes's definition post is only a checkpoint without a press's grant, and a Run now needs the press's grant.
    await request('/v1/scheduler/ownership',{},403,credential);
    for(const operation of ['ownership','announce','delivery'])assert.equal((await request('/v1/scheduler/'+operation,{},404)).error,'not_found',operation);
    const scheduleOwner=await services.schedules.ownership(),scheduleJob='http-job-'+Date.now();
    const scheduleDefinition={profile:ownerProfile,name:'HTTP fixture',prompt:'Synthetic scheduled prompt',schedule:{kind:'interval',minutes:60},
      deliver:'local',repeat:null,enabled:true,removed:false,preferences:{},execution_version:'v1'};
    const scheduleBody={scope:'123',profile:ownerProfile,job_id:scheduleJob,definition:scheduleDefinition,workflow_cursor:digest(scheduleJob),workflow_sequence:1};
    assert.equal((await request('/v1/scheduler/definition',scheduleBody,403)).error,'schedule_definition_not_allowed');
    await recordScheduleDefinition(services.schedules,scheduleBody);
    assert.equal((await request('/v1/scheduler/definition',scheduleBody)).duplicate,true);
    assert.equal((await request('/v1/scheduler/definition',scheduleBody,200,agentKey)).duplicate,true,'Hermes’s checkpoint takes the agent login');
    const scheduleInput={scope:'123',space:'123',profile:ownerProfile,job_id:scheduleJob,id:'first',
      text:scheduleDefinition.prompt,files:[],definition:scheduleDefinition,job_revision:digest(canonical(scheduleDefinition)),
      scheduled_for:new Date().toISOString(),fire_reason:'manual',owner_epoch:scheduleOwner.epoch};
    assert.equal((await request('/v1/scheduler/input',scheduleInput,400)).error,'invalid_scheduled_fire');
    assert.equal((await request('/v1/scheduler/input',{...scheduleInput,request_id:'page-run-1'},403)).error,'fire_grant_run_now');
    assert.equal((await request('/v1/scheduler/input',{...scheduleInput,id:'catch-up',fire_reason:'catch_up'},403)).error,'schedule_catch_up_off');
    assert.equal((await request('/v1/scheduler/input',{...scheduleInput,id:'timed',fire_reason:'scheduled'},403)).error,'fire_grant_clock');
    // The owner's Run now on the Schedules page: Nocheh grants it for the page's request id, then asks Hermes.
    const manage={action:'schedules',operation:'run',profile:ownerProfile,job_id:scheduleJob,request_id:'page-run-1'};
    assert.deepEqual(await request('/v1/agent/manage',manage),{operation:'schedules.manage',input:{operation:'run',profile:ownerProfile,job_id:scheduleJob,request_id:'page-run-1'}});
    assert.deepEqual((await connected.control.query('SELECT kind,operation,person FROM schedule_grants WHERE request_id=$1',['page-run-1'])).rows,
      [{kind:'run_now',operation:'run',person:'owner'}]);
    await request('/v1/agent/manage',{...manage,operation:'pause',request_id:'page-edit-1'});
    assert.equal((await request('/v1/agent/manage',{...manage,operation:'resume',request_id:'page-edit-1'},409)).error,'schedule_request_conflict');
    assert.equal((await request('/v1/agent/manage',{...manage,operation:'create'},400)).error,'invalid_schedule_action');
    assert.equal((await request('/v1/agent/manage',{...manage,request_id:'../x'},400)).error,'invalid_schedule_action');
    assert.equal((await request('/v1/agent/manage',{...manage,job_id:'../x'},400)).error,'invalid_schedule_identity');
    const generated=await request('/v1/agent/manage',{action:'schedules',operation:'pause',profile:ownerProfile,job_id:scheduleJob});
    assert.match(generated.input.request_id,/^[a-f0-9]{32}$/);
    assert.equal((await request('/v1/agent/manage',{action:'schedules',operation:'list'})).operation,'schedules.manage');
    const scheduled=await request('/v1/scheduler/input',{...scheduleInput,request_id:'page-run-1'},200,agentKey);
    assert.equal(scheduled.state,'captured');
    assert.equal((await connected.control.query('SELECT fired_by FROM managed_runs WHERE event_id=$1',[scheduled.event_id])).rows[0].fired_by,'owner');
    assert.equal((await connected.archive.query('SELECT 1 FROM events WHERE id=$1',[scheduled.event_id])).rowCount,0);
    const scheduledContext=await request('/v1/scheduler/workflow-context',{event_id:scheduled.event_id,owner_epoch:scheduleOwner.epoch},200,agentKey);
    const scheduledClaim=await request('/v1/scheduler/claim',scheduledContext,200,agentKey);assert.equal(scheduledClaim.claimed,true);
    // Unarchived schedule fires pass the runtime's pre-run delivery check through their admitted run.
    assert.equal((await request('/v1/memory/check',undefined,200,scheduledClaim.archive_credential)).valid,true);
    const otherScope=await services.prepared.audience.turn(token,{scope:'-42',space:'-42',logical_profile:ownerProfile},scheduled.event_id,Date.now()+60000,
      {kind:'scheduled',subject:scheduled.event_id,attempt:'other',person:'owner'});
    assert.equal((await request('/v1/memory/check',undefined,200,otherScope)).valid,false);
    assert.equal((await request('/v1/scheduler/prepare',scheduledContext,200,agentKey)).files.length,0);
    await request('/v1/scheduler/finish',{event_id:scheduled.event_id,actor:scheduledContext.actor,state:'done',session:scheduledContext.conversation,text:'Scheduled result'},200,agentKey);
    assert.equal((await services.scheduled.delivery({event_id:scheduled.event_id})).state,'local');
    // The owner's own live turn may set schedules: Nocheh answers with the chat and profile they must name and keeps a turn
    // grant, and a definition posted as that turn is recorded as the owner's, with its message in the chat.
    const asking=await request('/v1/schedules/turn',{},200,credential);
    assert.deepEqual([asking.allowed,asking.profile,asking.scope],[true,ownerProfile,'123']);
    const askedJob='asked-'+Date.now(),asked={scope:'123',profile:ownerProfile,job_id:askedJob,workflow_cursor:digest(askedJob),workflow_sequence:1,
      definition:{...scheduleDefinition,deliver:'telegram',schedule:{kind:'cron',expr:'0 8 * * 1-5',display:'0 8 * * 1-5'},timezone:'UTC'},
      notice:{name:'HTTP fixture',schedule:'every weekday at 8am',timezone:'UTC',next_run_at:'2026-11-25T08:00:00Z'}};
    assert.equal((await request('/v1/schedules/turn/definition',asked,403)).error,'schedule_turn_required','never with the service token');
    assert.equal((await request('/v1/schedules/turn/definition',{...asked,scope:'-42'},403,credential)).error,'schedule_turn_not_allowed');
    const recorded=await request('/v1/schedules/turn/definition',asked,200,credential);
    assert.deepEqual([recorded.duplicate,recorded.created,recorded.notice],[false,true,'done']);
    assert.equal((await connected.control.query('SELECT created_by FROM workflow_schedules WHERE id=$1',[recorded.id])).rows[0].created_by,'owner');
    // A finished run's pass reads no more.
    await request('/v1/memory/check',undefined,409,scheduledClaim.archive_credential);

    // The group's name as the owner's refresh records it, on its chat row (ADR-0252).
    await chatRowForTest(connected.control,named,{title:'Synthetic Forum',is_forum:true});
    const recall=await request('/v1/memory/recall',{query:'observation',generation:'untrusted',guard_epoch:-1},200,credential);assert.equal(nativeCalls,1);
    // Each hit names its chat in words: the owner's label only for the owner's own chat, never for a private answer
    // or a chat Nocheh can't name, and no raw chat ID or profile metadata is passed on (ADR-0251).
    assert.deepEqual(recall.hits.map((hit:any)=>[hit.profile,hit.place]),[['p-owner','Your private chat'],['p-group','“Synthetic Forum”'],
      ['p-topic','“Synthetic Forum” › a topic'],['p-answer','Private answer asked in “Synthetic Forum”'],['p-answer-old','A private answer'],
      ['p-unknown','A chat Nocheh can’t name']]);
    assert.ok(!JSON.stringify(recall).includes(named));
    assert.ok(recall.hits.every((hit:any)=>['space','owner','answer','answer_group'].every(key=>!(key in hit))));
    assert.equal(recall.hits[1].text,'Juniper group note');
    // Each note says where it came from and each past conversation's row who wrote it, in fixed words (ADR-0257).
    assert.deepEqual(recall.hits.map((hit:any)=>hit.source??hit.role),[{from:'unknown',label:'source not recorded'},{from:'unknown',label:'source not recorded'},
      'Nocheh\'s reply','a message','a message',{from:'unknown',label:'source not recorded'}]);
    assert.ok(recall.hits.every((hit:any)=>!('note' in hit)));
    await connected.control.query('DELETE FROM telegram_chat_observations WHERE chat_id=$1',[named]);
    const proposal=await request('/v1/action-requests',{destination:'current',text:'Synthetic approval preview'},200,credential);
    const tool=await request('/v1/tools/propose',{kind:'shell',arguments:{command:'pwd'}},200,credential);
    assert.equal((await request('/v1/tools/actions/'+tool.id)).arguments.command,'pwd');
    assert.equal((await request('/v1/security/preview',{action_id:tool.id})).decision.outcome,'ask');
    await request('/v1/tools/decide',{id:tool.id,fingerprint:tool.fingerprint,decision:'approve'},403,credential);
    assert.equal((await request('/v1/tools/decide',{id:tool.id,fingerprint:tool.fingerprint,decision:'approve'})).state,'approved');
    const toolWorkflow=(await connected.control.query("SELECT * FROM workflow_registry WHERE family='tools' AND job_id=$1",[tool.id])).rows[0];
    await request('/v1/workflows/host/heartbeat',{});
    await request('/v1/workflows/host/claim',{workflow_id:toolWorkflow.id,dispatch:1,family:'tools',run_id:'fixture'},403,credential);
    const toolLease=await request('/v1/workflows/host/claim',{workflow_id:toolWorkflow.id,dispatch:1,family:'tools',run_id:'fixture'});
    const toolIdentity={id:tool.id,actor:'wf-'+toolWorkflow.id,workflow_id:toolWorkflow.id,workflow_token:toolLease.token};
    await request('/v1/tools/claim',toolIdentity,403,credential);
    assert.equal((await request('/v1/tools/claim',toolIdentity)).arguments.command,'pwd');
    assert.equal((await request('/v1/tools/start',toolIdentity)).started,true);
    assert.equal((await request('/v1/tools/start',toolIdentity)).started,false);
    await request('/v1/tools/finish',{id:tool.id,actor:toolIdentity.actor,state:'done',result:{stdout:'synthetic HTTP result'}});
    const operations=(await request('/v1/tools/actions',undefined,200,credential)).actions;
    assert.deepEqual(operations.filter((row:any)=>row.id===tool.id).map((row:any)=>[row.kind,row.state]),[['shell','done']],'the asking chat lists its operations');
    assert.ok(operations.every((row:any)=>!('arguments' in row)&&!('result' in row)),'by state only');
    assert.equal((await request('/v1/workflows/host/finish',{workflow_id:toolWorkflow.id,token:toolLease.token,result:{observed:true}})).state,'completed');
    assert.equal(proposal.state,'proposed');assert.equal((await request('/v1/tools/actions/'+proposal.id,undefined,200,credential)).arguments.text,'Synthetic approval preview');
    await request('/v1/tools/telegram-decision',{id:proposal.id,fingerprint:proposal.fingerprint,decision:'approve'},403,credential);
    assert.equal((await request('/v1/tools/telegram-decision',{id:proposal.id,fingerprint:proposal.fingerprint,decision:'approve'})).state,'approved');
    assert.ok((await request('/v1/tools/actions')).telegram.some((row:any)=>row.id===proposal.id));
    await request('/internal/actions/authorize',{id:proposal.id,destination:'123',text:'Synthetic approval preview'},401,credential);
    await request('/internal/actions/authorize',{id:proposal.id,destination:'123',text:'Synthetic approval preview'},403);
    await connected.control.query("UPDATE telegram_action_requests SET state='running' WHERE id=$1",[proposal.id]);
    assert.equal((await request('/internal/actions/authorize',{id:proposal.id,destination:'123',chat_id:'123',text:'Synthetic approval preview'})).valid,true);
    await request('/internal/actions/authorize',{id:proposal.id,destination:'123',chat_id:'123',text:'different message'},403);
    // The bot's last check before Nocheh leaves a group, behind the service token (store-chat-adds tests the rule).
    await request('/internal/chats/leave',{id:'a'.repeat(64),chat_id:'-1009999999999'},401,credential);
    assert.deepEqual(await request('/internal/chats/leave',{id:'a'.repeat(64),chat_id:'-1009999999999'}),{valid:false});
    await request('/internal/chats/leave',{id:'a'.repeat(64)},400);
    // The daily backup's clock: the owner's time zone, behind the service token only.
    assert.deepEqual(await request('/internal/owner-time-zone'),{time_zone:'UTC'});
    await request('/internal/owner-time-zone',undefined,401,credential);
    refused(await request('/internal/owner-time-zone',undefined,403,agentKey));
    assert.equal((await request('/v1/exports/sources?limit=1')).format,'nocheh-sources-v1');
    assert.ok(Array.isArray((await request('/v1/workflows?limit=1')).workflows));
    assert.ok(Array.isArray((await request('/v1/workflows/health')).workers));
    assert.ok(Array.isArray((await request('/v1/workflows/metrics?range=24h')).buckets));
    await request('/v1/workflows',undefined,403,credential);
    await request('/v1/workflows/migrations',{},409);
    await request('/v1/export',undefined,404);
    await services.guards.setMode('off');
    await request('/v1/memory/check',undefined,409,credential);assert.notEqual((await services.guards.state()).epoch,binding.epoch);
    const offCredential=await services.prepared.audience.turn(token,{scope:null,space:'123'},digest(key),Date.now()+60000,turnKey('off'));
    await request('/v1/memory/check',undefined,503,offCredential);
    settings.guardMode='off';
    assert.equal((await request('/v1/events/'+digest(key),undefined,200,offCredential)).representation,'original');
    await writeFile(join(root,'spool/.restore-inactive'),'inactive restored installation');
    await request('/v1/projects',undefined,503);await request('/v1/ingest',{...event,key:key+':inactive'},503);
    // Browser input is refused before the inactive fence, as everywhere.
    assert.equal((await request('/v1/browser/input',{...browserInput,id:'inactive'},404)).error,'browser_chat_off');
    await until(async()=>Object.values(worker.status()).every(value=>value==='inactive'));
    assert.equal((await request('/health')).inactive,true);
  }finally {
    controlDown=false;archiveDown=false;await worker.stop();
    await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});await connected.close();await rm(root,{recursive:true,force:true});
  }
});

test('actual application and security entrypoints start with domain credentials and remain inactive after restore',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:90000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'nocheh-entrypoint-')),token=digest('entrypoint-fixture');
  await mkdir(join(root,'spool'),{recursive:true});await writeFile(join(root,'spool/.restore-inactive'),'synthetic inactive restore');
  const env={...process.env,PGPASSWORD:'',PGPASSWORD_FILE:'',INNGEST_POSTGRES_PASSWORD:'',INNGEST_POSTGRES_PASSWORD_FILE:'',
    NOCHEH_ARCHIVE_PASSWORD:digest('archive-fixture'),NOCHEH_DERIVED_PASSWORD:digest('derived-fixture'),NOCHEH_CONTROL_PASSWORD:digest('control-fixture'),
    NOCHEH_STORAGE_LAYOUT:'original-only-v1',NOCHEH_DATA_DIR:root,SERVICE_TOKEN:token,AGENT_KEY:digest('entrypoint-agent'),PORT:'0',HOST:'127.0.0.1',TELEGRAM_ENABLED:'false',GUARD_MODE:'on'};
  try {for(const entry of ['main','security/main']) {
    const child=spawn(process.execPath,['dist/src/'+entry+'.js'],{env,stdio:['ignore','pipe','pipe']});
    let output='',error='',code:number|null=null;child.stdout.on('data',chunk=>{output+=String(chunk);});child.stderr.on('data',chunk=>{error+=String(chunk);});child.on('exit',value=>{code=value;});
    try {
      let port=entry==='security/main'?8786:0,ready=false;
      for(let i=0;i<400;i++) {
        assert.equal(code,null,'entrypoint exited: '+error);
        if(!port){const line=output.split('\n').find(line=>line.includes('"event":"ready"'));if(line)port=JSON.parse(line).port;}
        if(port)try {const response=await fetch('http://127.0.0.1:'+port+'/health');if(response.ok){ready=true;break;}}catch{}
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      assert.ok(ready,'entrypoint health unavailable: '+error);
      const response=await fetch('http://127.0.0.1:'+port+'/v1/security/policy',{headers:{authorization:'Bearer '+token}});
      assert.equal(response.status,503);assert.equal((await response.json() as any).error,'restored_installation_inactive');
    }finally {
      if(child.exitCode===null){const exit=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill('SIGTERM');await exit;}
    }
  }}finally{await rm(root,{recursive:true,force:true});}
});
