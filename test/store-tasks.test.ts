import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {chatRowForTest} from './fixture-seeded-chats.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {groupSpace,groupSpaces,readSet} from '../src/spaces.js';
import {accountIdFor,installChatsForTest} from '../src/chats.js';
import {HttpError} from '../src/http.js';
import {legacyChats,legacyDirectory} from './fixture-groups.js';
import {families} from './fixture-families.js';
import {installMembersForTest,memberIdFor} from '../src/members.js';
import {grantMembers} from './fixture-member-grants.js';

// Who writes in a group besides the owner is a member (step 3): these tests' people are members with every permission
// and no group switch, so they talk in every group served; the returned function also puts the chats back.
const asMembers=(restore:()=>void,people:readonly string[]=['456','457','458'])=>{
  const accounts=people.map(id=>accountIdFor('telegram',id));
  const back=installMembersForTest({members:accounts.map(account=>({id:memberIdFor(account),state:'active' as const,group_talk:true,group_jobs:true,
    group_post_other:true,group_tools:true,tasks:'write' as const,private_chat:true})),accounts:accounts.map(account=>({account_id:account,member_id:memberIdFor(account)})),
    chats:[],presence:[],owner_account:accountIdFor('telegram','123')});
  return ()=>{back();restore();};
};
const states=(counts:any)=>({open:counts.open,done:counts.done,dropped:counts.dropped});

test('the owner keeps task lists from the dashboard and their private chat; an unassigned group reaches none',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-tasks-')),key='tasks:'+Date.now(),group='-'+Date.now();
  const owner:Reader={admin:true,scope:null};
  // The chats this test uses, as the seeder makes their rows (ADR-0252): the owner's chat and the groups served.
  const restore=asMembers(installChatsForTest(legacyDirectory([group,group+'/topic/7','456'],{owner:'123',served:[group]})));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=0;
  const capture=async(scope:string,from:number,text:string)=>{
    const label=String(++serial),value:Envelope={version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope,source_id:label,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:serial,date:1700000000,chat:{id:Number(scope),type:scope==='123'?'private':'supergroup',is_forum:false},from:{id:from},text}}};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const actor=async(source:string,scope:string|null,space:string):Promise<Reader>=>{
    const binding=await s.guards.state();return {admin:false,scope,space,turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query('DELETE FROM owner_tasks');
    const turn=await capture('123',123,'Remind me to renew the passport by Friday');
    const chat=await actor(turn.id,null,'123');
    const added=await s.tasks.chatCreate(chat,{title:' Renew the passport ',due_on:'2030-01-04'});
    assert.equal(added.title,'Renew the passport');assert.equal(added.origin,'chat');assert.equal(added.project_id,null,'a task is personal unless tied to a project');assert.equal(added.source_event,turn.id,'a chat task links the message that asked for it');
    assert.equal((await s.tasks.chatCreate(chat,{title:' Renew the passport ',due_on:'2030-01-04'})).id,added.id,'a repeated tool call in one turn makes no duplicate');

    const fromGroup=await actor((await capture(group,123,'Remind me in the group')).id,group,group);
    await assert.rejects(s.tasks.chatCreate(fromGroup,{title:'Group task'}),{status:403},'a group with no project reaches no task list, even when the owner writes');
    await assert.rejects(s.tasks.chatList(fromGroup),{status:403});
    await assert.rejects(s.tasks.list({admin:false,scope:null}),{status:403},'the dashboard routes need the owner');

    const typed=await s.tasks.create(owner,{operation_id:key+':typed',title:'Call the bank',notes:'Ask about the card'});
    assert.deepEqual(await s.tasks.create(owner,{operation_id:key+':typed',title:'Call the bank',notes:'Ask about the card'}),typed,'a retried save is idempotent');
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':typed',title:'Something else'}),{code:'task_operation_conflict'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':blank',title:'   '}),{code:'task_title_required'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':due',title:'Bad date',due_on:'next friday'}),{code:'invalid_task_due'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':day',title:'No such day',due_on:'2030-02-30'}),{code:'invalid_task_due'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':extra',title:'Extra',owner:'someone'}),{code:'unknown_task_field'});

    let open=await s.tasks.list(owner);
    assert.deepEqual(open.tasks.map((task:any)=>task.id),[added.id,typed.id],'tasks with a due date come first');
    assert.deepEqual(states(open.counts),{open:2,done:0,dropped:0});

    const done=await s.tasks.chatUpdate(chat,added.id,{expected_revision:added.revision,state:'done'});
    assert.equal(done.state,'done');assert.ok(done.done_at);assert.equal(done.revision,added.revision+1);
    await assert.rejects(s.tasks.update(owner,added.id,{operation_id:key+':stale',expected_revision:added.revision,title:'Stale'}),{code:'task_revision_conflict'});
    const reopened=await s.tasks.update(owner,added.id,{operation_id:key+':reopen',expected_revision:done.revision,state:'open',due_on:null});
    assert.equal(reopened.done_at,null);assert.equal(reopened.due_on,null,'clearing the due date is a change');assert.equal(reopened.title,'Renew the passport');
    await assert.rejects(s.tasks.update(owner,digest('missing'),{operation_id:key+':missing',expected_revision:1,state:'done'}),{status:404});
    await assert.rejects(s.tasks.update(owner,added.id,{operation_id:key+':empty',expected_revision:reopened.revision}),{code:'task_change_required'});

    await s.tasks.update(owner,typed.id,{operation_id:key+':drop',expected_revision:typed.revision,state:'dropped'});
    open=await s.tasks.list(owner);
    assert.deepEqual(open.tasks.map((task:any)=>task.id),[added.id]);assert.deepEqual(states(open.counts),{open:1,done:0,dropped:1});
    assert.equal((await s.tasks.list(owner,{state:'all'})).tasks.length,2);
    const first=await s.tasks.list(owner,{state:'all',limit:'1'});
    assert.equal(first.next,'1');assert.equal((await s.tasks.list(owner,{state:'all',limit:'1',after:first.next!})).tasks.length,1);
    await assert.rejects(s.tasks.list(owner,{state:'later'}),{code:'invalid_task_state'});

    // Personal tasks and each project's tasks are separate lists; tags, a group and people label a task within its list.
    await stores.control.query('DELETE FROM owner_tasks');
    const launch=digest(key+':launch'),house=digest(key+':house'),retired=digest(key+':retired');
    for(const [id,name,state] of [[launch,'Launch','active'],[house,'House','active'],[retired,'Retired','archived']])
      await stores.control.query('INSERT INTO projects(id,name,state,revision) VALUES($1,$2,$3,1)',[id,name,state]);
    await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[group,launch]);
    const sara=digest(key+':sara'),omid=digest(key+':omid'),gone=digest(key+':gone');
    for(const [id,name,state] of [[sara,'Sara','active'],[omid,'Omid','active'],[gone,'Gone','rejected']])
      await stores.control.query("INSERT INTO memory_entities(id,kind,name,state) VALUES($1,'person',$2,$3)",[id,name,state]);
    const health=await s.tasks.create(owner,{operation_id:key+':health',title:'Book a checkup',tags:['  Health  ','health','Family']});
    assert.deepEqual(health.tags,['Health','Family'],'a tag is kept once whatever its case');assert.equal(health.project_id,null);
    const site=await s.tasks.create(owner,{operation_id:key+':site',title:'Publish the site',scope:launch,tags:['Web'],group:group+'/topic/7',people:[sara,omid]});
    assert.equal(site.group_id,group+'/topic/7');assert.deepEqual(site.people,[{id:omid,name:'Omid'},{id:sara,name:'Sara'}]);
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':ghost',title:'Ghost',people:[gone]}),{code:'task_person_not_found'},'only known, active people are linked');
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':tags',title:'Tags',tags:'Health'}),{code:'invalid_task_tags'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':long',title:'Long',tags:['x'.repeat(41)]}),{code:'invalid_task_tag'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':topic',title:'Topic',group:group+'/topic/x'}),{code:'invalid_space'});
    // The owner's private chat reaches every list; a task for a project's list waits for the owner's card (ADR-0243).
    const asked=await s.tasks.chatCreate(chat,{title:'Fix the roof',scope:house});
    assert.deepEqual([asked.state,asked.action,asked.project_id],['proposed','add',house],'a task for a project\'s list waits for the owner\'s card');
    assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM owner_tasks WHERE title=$1',['Fix the roof'])).rows[0].count,0,'nothing is written before the owner approves');
    const {fingerprint}=(await stores.control.query('SELECT fingerprint FROM owner_task_requests WHERE id=$1',[asked.request_id])).rows[0];
    const approved=await s.tasks.decide(owner,{id:asked.request_id,fingerprint,decision:'approve'});
    assert.equal(approved.state,'done');
    await assert.rejects(s.tasks.decide(owner,{id:asked.request_id,fingerprint,decision:'deny'}),{code:'action_already_decided'});
    const roof=await s.tasks.get(owner,approved.task_id!);
    assert.deepEqual([roof.project_id,roof.created_by,roof.origin,roof.source_event],[house,{kind:'owner'},'chat',turn.id],'approved, it is the owner\'s own task from their private chat');
    assert.equal((await s.tasks.chatCreate(chat,{title:'Fix the roof',scope:house})).id,roof.id,'the same call again in that turn returns the task');
    // A scan of a project's past messages always waits for the owner's card, which says what it reads (ADR-0414).
    const plan=async()=>({groups:[group],messages:120,windows:3});
    const scan=await s.tasks.chatScan(chat,{scope:house,since:'2030-01-01'},plan);
    assert.deepEqual([scan.state,scan.action,scan.messages,scan.model_calls],['proposed','scan',120,15]);
    assert.equal((await s.tasks.chatScan(chat,{scope:house,since:'2030-01-01'},plan)).request_id,scan.request_id,'the same call in one turn reuses its request');
    await assert.rejects(s.tasks.chatScan(chat,{scope:house,since:'January'},plan),{code:'invalid_task_scan'});
    await assert.rejects(s.tasks.chatScan(fromGroup,{scope:house},plan),{status:403},'only the owner\'s private chat asks for one');
    await assert.rejects(s.tasks.chatScan(chat,{scope:house},async()=>({groups:[],messages:0,windows:0})),{code:'task_scan_no_groups'});
    const scanCard=await s.tasks.request(owner,scan.request_id,async place=>'Group '+place);
    assert.deepEqual([scanCard.change,scanCard.private,scanCard.fields.Messages,scanCard.fields['Model calls'],scanCard.fields.Since,scanCard.chats],['scan','scan',120,'15, then up to 5 for each task still open','2030-01-01',[group]]);
    assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM task_scans WHERE id=$1',[scan.request_id])).rows[0].count,0,'nothing runs before the owner approves');
    const scanPrint=(await stores.control.query('SELECT fingerprint FROM owner_task_requests WHERE id=$1',[scan.request_id])).rows[0].fingerprint;
    assert.deepEqual(await s.tasks.decide(owner,{id:scan.request_id,fingerprint:scanPrint,decision:'approve'}),{id:scan.request_id,state:'done',scan:true});
    const started=(await stores.control.query('SELECT project_id,groups,state,since FROM task_scans WHERE id=$1',[scan.request_id])).rows[0];
    assert.deepEqual([started.project_id,started.groups,started.state,new Date(started.since).toISOString()],[house,[group],'running','2030-01-01T00:00:00.000Z']);
    assert.equal((await s.tasks.chatScan(chat,{scope:house,since:'2030-01-01'},plan)).state,'done');
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':old',title:'Old',scope:retired}),{code:'task_project_archived'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':none',title:'None',scope:digest('none')}),{code:'task_project_not_found'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':bad',title:'Bad',scope:'house'}),{code:'invalid_task_scope'});
    const listed=await s.tasks.list(owner,{scope:'personal'});
    assert.deepEqual(listed.tasks.map((task:any)=>task.id),[health.id]);assert.deepEqual(listed.tags,[{name:'Family',open:1},{name:'Health',open:1}]);
    // The shared fixture may hold other tests' projects; only this test's are compared.
    assert.deepEqual(listed.scopes.filter((row:any)=>['personal',house,launch,retired].includes(row.id)).map((row:any)=>[row.id,row.name,row.open]),[['personal',null,1],[house,'House',1],[launch,'Launch',1]],'archived projects with no tasks are not offered');
    assert.deepEqual((await s.tasks.list(owner,{scope:launch})).tasks.map((task:any)=>task.id),[site.id]);
    assert.deepEqual((await s.tasks.list(owner,{tag:'HEALTH'})).tasks.map((task:any)=>task.id),[health.id]);
    assert.deepEqual((await s.tasks.list(owner,{group})).tasks.map((task:any)=>task.id),[site.id],'a group finds the tasks of its topics too');
    assert.deepEqual((await s.tasks.list(owner,{person:sara})).tasks.map((task:any)=>task.id),[site.id]);
    assert.equal((await s.tasks.list(owner)).tasks.length,3,'all lists together by default');

    // A chat that belongs to a project reaches that project's own list and nothing else.
    const member=await actor((await capture(group,456,'Add a task to write the launch post')).id,group,group);
    const seen=await s.tasks.chatList(member);
    assert.deepEqual(seen.tasks.map((task:any)=>task.id),[site.id]);
    assert.deepEqual(seen.scopes.map((row:any)=>row.id),[launch],'no other list or project is named');
    assert.deepEqual(seen.tags,[{name:'Web',open:1}]);
    await assert.rejects(s.tasks.chatList(member,{scope:'personal'}),{code:'task_scope_denied'});
    const post=await s.tasks.chatCreate(member,{title:'Write the launch post'});
    assert.equal(post.project_id,launch,'a task added in a project chat joins that project');assert.equal(post.group_id,group,'and points to the group it was asked in');
    await assert.rejects(s.tasks.chatCreate(member,{title:'Sneak',scope:house}),{code:'task_scope_denied'});
    await assert.rejects(s.tasks.chatUpdate(member,health.id,{expected_revision:health.revision,state:'done'}),{status:404},'a personal task is not found from a project chat');
    await assert.rejects(s.tasks.chatUpdate(member,site.id,{expected_revision:site.revision,scope:house}),{code:'task_scope_denied'});
    assert.equal((await s.tasks.chatUpdate(member,site.id,{expected_revision:site.revision,state:'done'})).state,'done');
    const moved=await s.tasks.update(owner,roof.id,{operation_id:key+':move',expected_revision:roof.revision,scope:'personal',tags:['Home'],people:[sara]});
    assert.deepEqual([moved.project_id,moved.tags,moved.people],[null,['Home'],[{id:sara,name:'Sara'}]],'the owner moves a task between lists');
    const cleared=await s.tasks.update(owner,site.id,{operation_id:key+':clear',expected_revision:site.revision+1,group:null,people:[],tags:[]});
    assert.deepEqual([cleared.group_id,cleared.people,cleared.tags],[null,[],[]],'links and tags can be cleared');
  }finally{restore();await stores.close();await rm(root,{recursive:true,force:true});}
});

test('tasks carry statuses, priority, dates, repeats, subtasks, links, columns, comments, history, reminders, archive and trash',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-tasks-')),key='tasks-full:'+Date.now(),group='-'+Date.now();
  const owner:Reader={admin:true,scope:null};
  const notices:any[]=[];let telegram:'done'|'not_started'|'ambiguous'='done';
  // The chats this test uses, as the seeder makes their rows (ADR-0252): the owner's chat and the groups served.
  const restore=asMembers(installChatsForTest(legacyDirectory([group,group+'/topic/7'],{owner:'123',served:[group]})));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.notice'){notices.push(input);return {state:telegram};}
      throw Error('runtime_not_expected');
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=0;
  const capture=async(scope:string,from:number,text:string,name='Owner')=>{
    const label=String(++serial),value:Envelope={version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope,source_id:label,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:serial,date:1700000000,chat:{id:Number(scope),type:scope==='123'?'private':'supergroup',is_forum:false},from:{id:from,first_name:name},text}}};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const actor=async(source:string,scope:string|null,space:string):Promise<Reader>=>{
    const binding=await s.guards.state();return {admin:false,scope,space,turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  let op=0;const next=()=>key+':'+(++op);
  const add=(body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:next(),...body});
  const edit=(task:any,body:Record<string,unknown>)=>s.tasks.update(owner,task.id,{operation_id:next(),expected_revision:task.revision,...body});
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query('DELETE FROM owner_tasks');await stores.control.query("UPDATE owner_task_settings SET settings='{}'::jsonb");

    // Statuses and priority names are the owner's; each kind of state keeps at least one status.
    let settings=await s.tasks.settings(owner);
    assert.deepEqual(settings.statuses.map((status:any)=>[status.id,status.category]),[['todo','not_started'],['doing','active'],['waiting','active'],['done','done'],['dropped','cancelled']]);
    assert.equal(settings.time_zone,'UTC');
    const task=await add({title:'Write the report',status:'in progress',priority:'High',start_on:'2030-01-02',due_on:'2030-01-04',due_time:'09:30'});
    assert.deepEqual([task.status,task.state,task.priority,task.start_on,task.due_on,task.due_time],['doing','open',3,'2030-01-02','2030-01-04','09:30'],'a status and priority can be given by name');
    await assert.rejects(add({title:'Bad status',status:'someday'}),{code:'invalid_task_status'});
    await assert.rejects(add({title:'Time alone',due_time:'09:00'}),{code:'task_due_time_needs_day'});
    await assert.rejects(add({title:'Backwards',start_on:'2030-01-05',due_on:'2030-01-04'}),{code:'task_start_after_due'});
    await assert.rejects(add({title:'Bad time',due_on:'2030-01-04',due_time:'25:00'}),{code:'invalid_task_time'});
    const done=await edit(task,{state:'done'});
    assert.deepEqual([done.status,done.state,done.finished_by],['done','done',{kind:'owner'}],'finishing picks the first done status');
    const back=await edit(done,{status:'waiting'});
    assert.deepEqual([back.state,back.done_at,back.finished_by],['open',null,null]);
    assert.equal((await edit(back,{status:'waiting'})).revision,back.revision,'an edit that changes nothing keeps the revision');
    await assert.rejects(s.tasks.saveSettings(owner,{revision:settings.revision,statuses:settings.statuses.filter((status:any)=>status.category!=='cancelled')}),{code:'task_status_category_required'});
    settings=await s.tasks.saveSettings(owner,{revision:settings.revision,statuses:[{id:'todo',name:'Inbox',category:'not_started',color:'neutral'},
      {id:'doing',name:'Doing',category:'active',color:'info'},{id:'done',name:'Done',category:'done',color:'good'},{id:'dropped',name:'Dropped',category:'cancelled',color:'bad'}],
      priorities:['None','Low','Normal','Important','Now'].map((name,level)=>({level,name,color:'neutral'})),
      properties:[{id:'effort',name:'Effort',type:'number'},{id:'area',name:'Area',type:'select',options:[{id:'home',name:'Home'},{id:'work',name:'Work'}]},
        {id:'link',name:'Link',type:'url'}],time_zone:'Asia/Kolkata'});
    await assert.rejects(s.tasks.saveSettings(owner,{revision:'0',time_zone:'UTC'}),{code:'configuration_conflict'});
    await assert.rejects(s.tasks.saveSettings(owner,{revision:settings.revision,time_zone:'Mars/Base'}),{code:'invalid_task_time_zone'});
    // The time zone alone, from Settings › General (ADR-0312): everything else stays as saved, the revision too, so an
    // edit open in Settings › Tasks still saves, and it keeps the time zone.
    const zoned=await s.tasks.saveTimeZone(owner,{time_zone:'Europe/Lisbon'});
    assert.equal(zoned.time_zone,'Europe/Lisbon');assert.deepEqual(zoned.statuses,settings.statuses);assert.equal(zoned.revision,settings.revision);
    const kept=await s.tasks.saveSettings(owner,{revision:settings.revision,priorities:settings.priorities});
    assert.equal(kept.time_zone,'Europe/Lisbon');
    await assert.rejects(s.tasks.saveTimeZone(owner,{time_zone:'Mars/Base'}),{code:'invalid_task_time_zone'});
    await assert.rejects(s.tasks.saveTimeZone(owner,{time_zone:'UTC',statuses:[]}),{code:'unknown_task_setting'});
    settings=await s.tasks.saveTimeZone(owner,{time_zone:'Asia/Kolkata'});
    const moved=(await s.tasks.get(owner,task.id));
    assert.equal(moved.status,'doing','a removed status sends its tasks to the first status of the same kind');
    assert.equal((await add({title:'Now',priority:'now'})).priority,4,'renamed priorities are understood by name');

    // The owner's own columns, by name or ID; a removed choice leaves the tasks that used it.
    const columns=await edit(moved,{properties:{Effort:3,area:'Work',Link:'https://example.com/report'}});
    assert.deepEqual(columns.properties,{area:'work',effort:3,link:'https://example.com/report'});
    await assert.rejects(edit(columns,{properties:{Effort:'three'}}),{code:'invalid_task_property_value'});
    await assert.rejects(edit(columns,{properties:{Colour:'red'}}),{code:'unknown_task_property'});
    await assert.rejects(edit(columns,{properties:{Link:'javascript:alert(1)'}}),{code:'invalid_task_url'});
    const cleared=await edit(columns,{properties:{Effort:null}});
    assert.deepEqual(cleared.properties,{area:'work',link:'https://example.com/report'});
    settings=await s.tasks.saveSettings(owner,{revision:settings.revision,properties:[{id:'area',name:'Area',type:'select',options:[{id:'home',name:'Home'}]}]});
    assert.deepEqual((await s.tasks.get(owner,task.id)).properties,{},'removing a column or a choice clears it from tasks');

    // Subtasks live in their parent's list; moving the parent moves them, and a task cannot sit under itself.
    const launch=digest(key+':launch'),house=digest(key+':house');
    for(const [id,name] of [[launch,'Launch'],[house,'House']])await stores.control.query("INSERT INTO projects(id,name,state,revision) VALUES($1,$2,'active',1)",[id,name]);
    await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[group,launch]);
    const site=await add({title:'Build the site',scope:launch});
    const page=await add({title:'Write the about page',parent:site.id});
    assert.deepEqual([page.parent_id,page.project_id],[site.id,launch],'a subtask joins its parent\'s list');
    const copy=await add({title:'Proofread',parent:page.id});
    await assert.rejects(add({title:'Elsewhere',parent:site.id,scope:house}),{code:'task_parent_other_list'});
    const current=await s.tasks.get(owner,site.id);
    await assert.rejects(edit(current,{parent:copy.id}),{code:'task_parent_cycle'});
    assert.deepEqual(current.subtasks.map((item:any)=>item.id),[page.id]);assert.deepEqual(current.subtasks[0].subtasks,{open:1,total:1});
    await edit(current,{scope:house});
    assert.equal((await s.tasks.get(owner,copy.id)).project_id,house,'moving a task moves everything under it');
    assert.deepEqual((await s.tasks.list(owner,{scope:house,parent:'top'})).tasks.map((item:any)=>item.id),[site.id]);

    // Links: waiting on a task, related and duplicate; a project chat never sees a task in another list.
    const blocker=await add({title:'Buy the domain',scope:launch});
    const waiting=await add({title:'Publish',scope:launch,blocked_by:[blocker.id],related:[site.id]});
    assert.deepEqual(waiting.blocked_by.map((item:any)=>item.title),['Buy the domain']);
    const detail=await s.tasks.get(owner,blocker.id);
    assert.deepEqual(detail.blocking.map((item:any)=>item.id),[waiting.id]);
    assert.deepEqual((await s.tasks.get(owner,site.id)).related.map((item:any)=>item.id),[waiting.id],'a related task shows from both sides');
    await assert.rejects(add({title:'Self',blocked_by:[digest('missing')]}),{status:404});
    const member=await actor((await capture(group,456,'What is left for the launch?','Sara')).id,group,group);
    assert.deepEqual((await s.tasks.chatGet(member,waiting.id)).related,[],'a link to another list is hidden in a project chat');
    await assert.rejects(s.tasks.chatGet(member,site.id),{status:404});
    await assert.rejects(s.tasks.chatCreate(member,{title:'Sneak',blocked_by:[site.id]}),{status:404});
    await assert.rejects(s.tasks.chatCreate(member,{title:'Peek',attachments:[{kind:'message',id:digest('x')}]}),{code:'task_attachment_denied'});

    // Who does a task and who it is about are separate; people come from Memory › People.
    const sara=digest(key+':sara'),omid=digest(key+':omid');
    for(const [id,name] of [[sara,'Sara'],[omid,'Omid']])await stores.control.query("INSERT INTO memory_entities(id,kind,name,state) VALUES($1,'person',$2,'active')",[id,name]);
    const shared=await edit(waiting,{assignees:[sara],people:[omid],attachments:[{kind:'link',url:'https://example.com/brief',title:'Brief'},{kind:'message',id:digest('m')}]});
    assert.deepEqual([shared.assignees,shared.people],[[{id:sara,name:'Sara'}],[{id:omid,name:'Omid'}]]);
    assert.deepEqual(shared.attachments.map((item:any)=>item.kind),['link','message']);
    assert.deepEqual((await s.tasks.list(owner,{person:sara})).tasks.map((item:any)=>item.id),[waiting.id],'a person filter finds the tasks they do');

    // A project chat records who asked and comments as that person; the history shows every change.
    const added=await s.tasks.chatCreate(member,{title:'Check the copy',priority:2});
    assert.deepEqual(added.created_by,{kind:'member',name:'Sara'});assert.equal(added.project_id,launch);
    const talk=await s.tasks.chatComment(member,added.id,{text:'Waiting for the final text'});
    assert.deepEqual(talk.comments.map((item:any)=>[item.body,item.author]),[['Waiting for the final text',{kind:'member',name:'Sara'}]]);
    const remark=await s.tasks.comment(owner,added.id,{operation_id:next(),text:'Thanks'});
    assert.equal(remark.comments.length,2);
    assert.equal((await s.tasks.comment(owner,added.id,{operation_id:next(),remove:remark.comments[1].id})).comments.length,1);
    await assert.rejects(s.tasks.comment(owner,added.id,{operation_id:next(),text:'  '}),{code:'task_comment_required'});
    const history=(await s.tasks.get(owner,task.id)).activity;
    assert.ok(history.some((item:any)=>item.changes.status_id?.to==='done'),'a status change is in the history');
    assert.ok(history.some((item:any)=>item.changes.created),'and so is the task being made');

    // Today and Upcoming follow the owner's time zone.
    await stores.control.query('DELETE FROM owner_tasks');
    const today=(await stores.control.query(`SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day`)).rows[0].day as string;
    const shift=(days:number)=>new Date(Date.parse(today+'T00:00:00Z')+days*864e5).toISOString().slice(0,10);
    const late=await add({title:'Late',due_on:shift(-2)}),now=await add({title:'Today',start_on:today}),soon=await add({title:'Soon',due_on:shift(3)});
    await add({title:'Later',due_on:shift(30)});await add({title:'Someday'});
    let list=await s.tasks.list(owner,{when:'today'});
    assert.deepEqual(list.tasks.map((item:any)=>item.id),[late.id,now.id]);assert.equal(list.today,today);
    assert.deepEqual((await s.tasks.list(owner,{when:'upcoming'})).tasks.map((item:any)=>item.id),[soon.id]);
    assert.deepEqual([list.counts.today,list.counts.upcoming,list.counts.open],[2,1,5]);

    // A repeating task makes its next one when it is finished, with its dates and reminders moved on.
    const weekly=await add({title:'Water the plants',due_on:shift(1),start_on:shift(0),repeat:{every:1,unit:'week'},reminders:[shift(1)+'T08:00'],tags:['Home'],people:[omid]});
    assert.deepEqual(weekly.reminders.map((item:any)=>[item.at,item.state]),[[new Date(Date.parse(shift(1)+'T08:00:00+05:30')).toISOString(),'pending']],'a reminder without an offset is in the owner\'s time zone');
    await assert.rejects(edit(weekly,{reminders:['2001-01-01T08:00Z']}),{code:'task_reminder_past'});
    await assert.rejects(add({title:'Bad repeat',repeat:{every:0,unit:'week'}}),{code:'invalid_task_repeat'});
    const finished=await edit(weekly,{state:'done'});
    assert.ok(finished.repeated_to);
    const following=await s.tasks.get(owner,finished.repeated_to);
    assert.deepEqual([following.state,following.status,following.start_on,following.due_on,following.tags,following.people.map((item:any)=>item.id),following.origin],
      ['open','todo',shift(7),shift(8),['Home'],[omid],'repeat']);
    assert.deepEqual(following.reminders.map((item:any)=>item.at),[new Date(Date.parse(shift(8)+'T08:00:00+05:30')).toISOString()]);
    const again=await edit(await edit(finished,{state:'open'}),{state:'done'});
    assert.equal(again.repeated_to,finished.repeated_to,'finishing it again makes no second copy');
    const {nextRepeat}=await import('../src/stores/task-settings.js');
    assert.equal(nextRepeat('2030-01-31',{every:1,unit:'month',from:'due'}),'2030-02-28','a month later stops at the end of a shorter month');
    assert.equal(nextRepeat('2030-01-07',{every:1,unit:'week',weekdays:[1,4],from:'due'}),'2030-01-10','weekly on chosen days goes to the next chosen day');
    assert.equal(nextRepeat('2030-01-10',{every:2,unit:'week',weekdays:[1,4],from:'due'}),'2030-01-21','and skips the weeks in between');

    // Due reminders go to the owner's private chat once; a finished task's reminder is skipped.
    await stores.control.query("UPDATE owner_task_reminders SET remind_at=now()-interval '1 minute' WHERE task_id=$1",[following.id]);
    const quiet=await add({title:'Quiet',reminders:[new Date(Date.now()+120000).toISOString()]});
    await stores.control.query("UPDATE owner_task_reminders SET remind_at=now()-interval '1 minute' WHERE task_id=$1",[quiet.id]);
    await edit(quiet,{state:'dropped'});
    telegram='not_started';
    assert.equal(await s.tasks.remind(),1,'only the skipped reminder is handled while Telegram is not connected');
    telegram='done';
    assert.equal(await s.tasks.remind(),1);
    assert.equal(notices.length,2,'the same reminder is offered again after Telegram was not connected');
    // Sent as a reminder, which memory keeps but does not learn (ADR-0256).
    assert.deepEqual(notices.at(-1),{id:notices[0].id,chat_id:'123',send_class:'reminder',text:`⏰ Water the plants\n📅 ${new Date(shift(8)+'T12:00:00Z').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})}`});
    assert.equal(await s.tasks.remind(),0,'a sent reminder is not sent again');
    // It is still open and repeats weekly, so it gets its next reminder a week on, at the same time of day (ADR-0322).
    const next7=(await s.tasks.get(owner,following.id)).reminders;
    assert.deepEqual(next7.map((item:any)=>item.state),['sent','pending']);
    assert.equal(Date.parse(next7[1].at)-Date.parse(next7[0].at),7*864e5);
    assert.deepEqual((await s.tasks.get(owner,quiet.id)).reminders.map((item:any)=>item.state),['skipped']);

    // Archive hides finished work; trash hides a task and everything under it until it is restored or deleted for good.
    const parent=await add({title:'Clean the garage'}),child=await add({title:'Sort the boxes',parent:parent.id});
    assert.equal((await s.tasks.archiveFinished(owner,{operation_id:next()})).archived,2,'the finished weekly task and the dropped one');
    list=await s.tasks.list(owner,{state:'all'});
    assert.ok(!list.tasks.some((item:any)=>item.state!=='open'));assert.equal(list.counts.archive,2);
    assert.equal((await s.tasks.list(owner,{state:'all',in:'archive'})).tasks.length,2);
    // A subtask archived on its own is listed in the archive, as its task is not there; with its task there, only the task.
    const filed=await edit(await edit(child,{state:'done'}),{archived:true}),top={state:'all',in:'archive',parent:'top'};
    const alone=await s.tasks.list(owner,top);
    assert.equal(alone.counts.archive,3);assert.ok(alone.tasks.some((item:any)=>item.id===child.id));
    const away=await edit(await s.tasks.get(owner,parent.id),{archived:true}),both=await s.tasks.list(owner,top);
    assert.equal(both.counts.archive,3);assert.ok(both.tasks.some((item:any)=>item.id===parent.id)&&!both.tasks.some((item:any)=>item.id===child.id));
    await edit(await s.tasks.get(owner,away.id),{archived:false});await edit(await s.tasks.get(owner,filed.id),{state:'open'});
    const trashed=await edit(await s.tasks.get(owner,parent.id),{trashed:true});
    assert.ok(trashed.deleted_at);
    assert.deepEqual((await s.tasks.list(owner,{in:'trash'})).tasks.map((item:any)=>item.id).sort(),[child.id,parent.id].sort(),'trashing a task trashes its subtasks');
    await assert.rejects(edit(trashed,{title:'Edit in trash'}),{code:'task_in_trash'});
    await assert.rejects(s.tasks.remove(owner,now.id),{code:'task_not_in_trash'});
    const restored=await edit(trashed,{trashed:false});
    assert.equal((await s.tasks.get(owner,child.id)).deleted_at,null,'restoring brings the subtasks back');
    await s.tasks.remove(owner,(await edit(restored,{trashed:true})).id);
    await assert.rejects(s.tasks.get(owner,child.id),{status:404},'deleting for good removes the subtasks too');

    // Outside IDs wait for a later sync; manual order sticks.
    const synced=await edit(now,{external:{notion:'page-123'},position:0.5});
    assert.deepEqual(synced.external,{notion:'page-123'});
    await assert.rejects(edit(synced,{external:{'Bad Name':'x'}}),{code:'invalid_task_external'});
    assert.equal((await s.tasks.list(owner,{sort:'manual'})).tasks[0].id,now.id);
    await assert.rejects(s.tasks.chatUpdate(member,now.id,{expected_revision:synced.revision,external:{}}),{code:'unknown_task_field'},'the assistant cannot set outside IDs');
  }finally{restore();await stores.close();await rm(root,{recursive:true,force:true});}
});

test('an open repeating task reminds at every repeat until it is done, with no extra task copies',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-tasks-')),key='tasks-repeat:'+Date.now(),group='-'+Date.now();
  const owner:Reader={admin:true,scope:null};
  const notices:any[]=[];
  const restore=asMembers(installChatsForTest(legacyDirectory([group],{owner:'123',served:[group]})));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.notice'){notices.push(input);return {state:'done'};}
      throw Error('runtime_not_expected');
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let op=0;const next=()=>key+':'+(++op);
  const add=(body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:next(),...body});
  const edit=async(id:string,body:Record<string,unknown>)=>s.tasks.update(owner,id,{operation_id:next(),expected_revision:(await s.tasks.get(owner,id)).revision,...body});
  const rows=async(task:string)=>(await stores.control.query(`SELECT id,remind_at,state,repeat_of FROM owner_task_reminders WHERE task_id=$1 ORDER BY remind_at,id`,[task])).rows;
  const move=(id:string,by:string)=>stores.control.query(`UPDATE owner_task_reminders SET remind_at=now()-$2::interval WHERE id=$1`,[id,by]);
  const day=864e5;
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query('DELETE FROM owner_tasks');await stores.control.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await s.tasks.saveTimeZone(owner,{time_zone:'Asia/Tokyo'});
    const today=(await stores.control.query(`SELECT to_char(now() AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS day`)).rows[0].day as string;
    const pay=await add({title:'Pay the rent',due_on:today,repeat:{every:1,unit:'day'},reminders:[new Date(Date.now()+120000).toISOString()]});
    // Its reminder went out a day late, after a long sleep: it is sent once, and the next one is the first daily time
    // still ahead, so two never come at once.
    const [first]=await rows(pay.id);await move(first.id,'25 hours');
    assert.equal(await s.tasks.remind(),1);assert.equal(notices.length,1);
    let kept=await rows(pay.id);
    assert.deepEqual(kept.map(item=>[item.state,item.repeat_of]),[['sent',null],['pending',first.id]]);
    assert.equal(kept[1].remind_at.getTime()-kept[0].remind_at.getTime(),2*day,'the same time of day, the day after tomorrow\'s missed one');
    assert.equal(await s.tasks.remind(),0);assert.equal((await rows(pay.id)).length,2,'one next reminder, made once');
    // It comes due while the task is still open: sent, and the one after it is a day on. No task copy is made.
    await move(kept[1].id,'1 minute');
    assert.equal(await s.tasks.remind(),1);assert.equal(notices.length,2);
    kept=await rows(pay.id);
    assert.deepEqual(kept.map(item=>[item.state,item.repeat_of]),[['sent',null],['sent',first.id],['pending',kept[1].id]]);
    assert.equal(kept[2].remind_at.getTime()-kept[1].remind_at.getTime(),day);
    assert.equal((await stores.control.query('SELECT count(*)::int AS n FROM owner_tasks')).rows[0].n,1);
    // Finished late: the next task takes only the reminder it was given, moved on to the first daily time still ahead;
    // the one Nocheh added stays behind and is skipped when it comes due.
    const copy=(await edit(pay.id,{state:'done'})).repeated_to as string;
    const moved=await rows(copy);
    assert.deepEqual(moved.map(item=>[item.state,item.repeat_of]),[['pending',null]]);
    assert.equal(moved[0].remind_at.getTime()-kept[0].remind_at.getTime(),2*day);
    await move(kept[2].id,'1 minute');
    assert.equal(await s.tasks.remind(),1,'skipped');assert.equal(notices.length,2);
    assert.deepEqual((await rows(pay.id)).map(item=>item.state),['sent','sent','skipped']);
    // The next task reminds again until it is done; once it no longer repeats, the reminder Nocheh added is skipped.
    await move(moved[0].id,'1 minute');
    assert.equal(await s.tasks.remind(),1);assert.equal(notices.length,3);
    const again=await rows(copy);assert.deepEqual(again.map(item=>item.state),['sent','pending']);
    await edit(copy,{repeat:null});await move(again[1].id,'1 minute');
    assert.equal(await s.tasks.remind(),1,'skipped');assert.equal(notices.length,3);
    assert.deepEqual((await rows(copy)).map(item=>item.state),['sent','skipped']);
  }finally{restore();await stores.close();await rm(root,{recursive:true,force:true});}
});

test('a reminder says who set it and where; people\'s reminders due together go as one message per group, at most every 10 minutes',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-tasks-')),key='tasks-remind:'+Date.now();
  const group='-'+Date.now(),topic=group+'/topic/7',work='-2'+Date.now(),owner:Reader={admin:true,scope:null};
  const notices:any[]=[];let telegram:'done'|'not_started'|'ambiguous'|number='done';
  // The chats this test uses, as the seeder makes their rows, with the names Telegram gave them (ADR-0252).
  const seeded=legacyChats([group,topic,work],{owner:'123',served:[group,work]}),titles:Record<string,string>={[group]:'Family',[topic]:'Plans',[work]:'Work'};
  const restore=installChatsForTest({...seeded,chats:seeded.chats.map(chat=>({...chat,title:titles[chat.id]??chat.title??null}))});
  // Sara (who writes in the topic) and Omid are members in Family, Pat in Work (step 3).
  const policy={enabled:true,owner_id:'123',group_ids:[group,work]};
  const people=grantMembers({[group]:{granted:['456','457']},[work]:{granted:['458']}},{owner:'123'});
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>policy,
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.notice'){
        // Like Telegram, the fake refuses a message with half a character in it; here it also refuses anything named Refused.
        const text=String(input.text);
        if(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)||text.includes('Refused'))throw new HttpError(400,'invalid_notice');
        notices.push(input);
        if(typeof telegram==='number')throw new HttpError(telegram,'telegram_unavailable');
        return {state:telegram};
      }
      throw Error('runtime_not_expected');
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=0;
  const capture=async(scope:string,from:Record<string,unknown>,thread?:number)=>{
    const label=String(++serial),value:Envelope={version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope,source_id:label,revision:'1',occurred_at:null,
      text:'Remind me',payload:{message:{message_id:serial,date:1700000000,chat:{id:Number(scope),type:scope==='123'?'private':'supergroup',is_forum:thread!==undefined},from,
        text:'Remind me',...(thread===undefined?{}:{message_thread_id:thread,is_topic_message:true})}}};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const actor=async(source:string,scope:string,space:string):Promise<Reader>=>{
    const binding=await s.guards.state();return {admin:false,scope,space,turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  // A new turn each time: Sara writes in the topic, Omid and the owner in the group, Pat in Work.
  const sara=async()=>actor((await capture(group,{id:456,first_name:'Sara'},7)).id,group,topic);
  const omid=async()=>actor((await capture(group,{id:457,first_name:'Omid'})).id,group,group);
  const pat=async()=>actor((await capture(work,{id:458,first_name:'Pat'})).id,work,work);
  const ownerThere=async()=>actor((await capture(group,{id:123,first_name:'Owner'})).id,group,group);
  let op=0;const next=()=>key+':'+(++op);
  const add=(body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:next(),...body});
  const edit=async(id:string,body:Record<string,unknown>)=>s.tasks.update(owner,id,{operation_id:next(),expected_revision:(await s.tasks.get(owner,id)).revision,...body});
  const says=async(who:Reader,id:string,body:Record<string,unknown>)=>s.tasks.chatUpdate(who,id,{expected_revision:(await s.tasks.get(owner,id)).revision,...body});
  const reminders=async(id:string)=>(await s.tasks.get(owner,id)).reminders as {at:string;state:string;set_by:string;source:string|null}[];
  const soon=(minutes:number)=>new Date(Date.now()+minutes*60000).toISOString();
  // A task's reminders still to come are due: a day earlier, in the same order.
  const backdate=(id:string)=>stores.control.query("UPDATE owner_task_reminders SET remind_at=remind_at-interval '1 day' WHERE task_id=$1 AND state='pending'",[id]);
  // Every group's last merged message went out more than 10 minutes ago.
  const later=()=>stores.control.query("UPDATE owner_task_reminder_batches SET created_at=created_at-interval '11 minutes',sent_at=sent_at-interval '11 minutes'");
  const batches=async(state:string)=>(await stores.control.query('SELECT id,message,tries FROM owner_task_reminder_batches WHERE group_id=$1 AND state=$2 ORDER BY created_at',[group,state])).rows;
  /** “name”, isolated, as code quotes a name. */
  const q=(name:string)=>'\u2068\u201c'+name+'\u201d\u2069',family='group '+q('Family'),plans=family+' \u203a topic '+q('Plans');
  const allowed=(name:string)=>q(name)+', a member',setBy=(who:string,place:string)=>'\u{1f464} Set by '+who+' in '+place+'\n';
  const body=(title:string,list:string)=>'\u23f0 '+title+'\n\u{1f4c1} '+list;
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query('DELETE FROM owner_tasks');await stores.control.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await stores.control.query('DELETE FROM owner_task_reminder_batches');
    const launch=digest(key+':launch'),office=digest(key+':office');
    for(const [id,name] of [[launch,'Launch'],[office,'Office']])await stores.control.query("INSERT INTO projects(id,name,state,revision) VALUES($1,$2,'active',1)",[id,name]);
    for(const [space,project] of [[group,launch],[work,office]])
      await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[space,project]);
    const saraAccount=accountIdFor('telegram','456'),omidAccount=accountIdFor('telegram','457');

    // a. The owner sets A and Sara, in the topic, adds B: the owner sees who set each and where; the group sees only
    // whether the owner or a person did.
    const hall=await add({title:'Book the hall',scope:launch}),[A,B,C,D]=[10,20,30,40].map(soon) as [string,string,string,string];
    await edit(hall.id,{reminders:[A]});
    // A chat's time carries its offset (ADR-0336): one without is refused, never read in a zone the agent did not mean.
    await assert.rejects(says(await sara(),hall.id,{reminders:[A,B.slice(0,16)]}),{code:'invalid_task_reminder'});
    const nineAhead=(at:string)=>new Date(Date.parse(at)+9*3600000).toISOString().slice(0,23)+'+09:00';
    const added=await says(await sara(),hall.id,{reminders:[A,nineAhead(B)]});
    assert.deepEqual([added.reminders,added.reminders_kept],[[{at:A,state:'pending',set_by:'owner'},{at:B,state:'pending',set_by:'person'}],undefined]);
    assert.deepEqual((await reminders(hall.id)).map(item=>[item.at,item.set_by,item.source]),[[A,'owner',null],[B,'person',setBy(allowed('Sara'),plans).trimEnd()]]);
    assert.deepEqual((await stores.control.query("SELECT set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id FROM owner_task_reminders WHERE task_id=$1 AND set_by='person'",[hall.id])).rows,
      [{set_by_account_id:saraAccount,set_by_name:'Sara',set_in_chat_id:topic,set_in_group_id:group}],'its account, the name Telegram showed, the topic and its group');

    // b. A person's list never removes the owner's reminders, and says they stay.
    const left=await says(await sara(),hall.id,{reminders:[B]});
    assert.deepEqual([left.reminders_kept,left.note],[[A],'The owner\'s reminders stay; only the owner can remove them.']);
    assert.deepEqual((await reminders(hall.id)).map(item=>item.at),[A,B]);

    // c. Anyone allowed may remove a person's reminder, as before; the owner's list keeps who set the ones it lists.
    await says(await omid(),hall.id,{reminders:[A]});
    assert.deepEqual((await reminders(hall.id)).map(item=>item.at),[A]);
    await says(await sara(),hall.id,{reminders:[A,B]});
    await edit(hall.id,{reminders:[A,B,C]});
    assert.deepEqual((await reminders(hall.id)).map(item=>item.set_by),['owner','person','owner']);

    // d. Each editor keeps at most 10 reminders to come; a list holds at most the ones to come plus 10.
    const more=Array.from({length:10},(_,i)=>soon(100+i));
    await assert.rejects(says(await sara(),hall.id,{reminders:[A,B,C,...more]}),{code:'task_reminder_limit'});
    assert.equal((await edit(hall.id,{reminders:[A,B,C,...more.slice(0,8)]})).reminders.length,11,'the owner\'s 10 and Sara\'s one');
    await assert.rejects(edit(hall.id,{reminders:Array.from({length:22},(_,i)=>soon(200+i))}),{code:'task_reminder_limit'});
    await assert.rejects(edit(hall.id,{reminders:'tomorrow'}),{code:'invalid_task_reminders'});
    await assert.rejects(edit(hall.id,{reminders:['next friday']}),{code:'invalid_task_reminder'});
    await assert.rejects(edit(hall.id,{reminders:['2030-02-30T08:00']}),{code:'invalid_task_reminder'});
    await edit(hall.id,{reminders:[A,B,C]});

    // e. Due: the owner's reminders go one message each, exactly as before; people's in Family go as one message.
    await says(await omid(),hall.id,{reminders:[A,B,C,D]});
    await backdate(hall.id);
    assert.equal(await s.tasks.remind(),4);
    assert.deepEqual(notices.map(item=>item.text),[body('Book the hall','Launch'),body('Book the hall','Launch'),
      '\u{1f514} 2 reminders set in '+family+'\n\n'+setBy(allowed('Sara'),plans)+body('Book the hall','Launch')+'\n\n'+setBy(allowed('Omid'),family)+body('Book the hall','Launch')]);
    assert.ok(notices.every(item=>item.chat_id==='123'&&item.send_class==='reminder'),'all to the owner\'s private chat, as reminders');
    assert.deepEqual((await reminders(hall.id)).map(item=>item.state),['sent','sent','sent','sent']);

    // f. The group's turn: Sara's next reminder waits while the owner's goes at once; 10 minutes later hers goes alone.
    notices.length=0;
    const E=soon(50);
    await says(await sara(),hall.id,{reminders:[E]});await edit(hall.id,{reminders:[E,soon(51)]});await backdate(hall.id);
    assert.equal(await s.tasks.remind(),1,'a reminder waiting for its group\'s turn counts none');
    assert.deepEqual(notices.map(item=>item.text),[body('Book the hall','Launch')]);
    assert.deepEqual((await reminders(hall.id)).filter(item=>item.state==='pending').map(item=>item.set_by),['person']);
    await later();
    assert.equal(await s.tasks.remind(),1);
    assert.equal(notices.at(-1).text,setBy(allowed('Sara'),plans)+body('Book the hall','Launch'),'one reminder alone has no header');

    // g. Telegram not connected: the reminders wait again and the message takes no turn; the next pass sends it at once.
    await later();notices.length=0;
    await says(await sara(),hall.id,{reminders:[soon(52)]});await backdate(hall.id);
    telegram='not_started';
    assert.equal(await s.tasks.remind(),0);
    assert.deepEqual([(await reminders(hall.id)).filter(item=>item.state==='pending').length,await batches('sending')],[1,[]]);
    telegram='done';
    assert.equal(await s.tasks.remind(),1);
    assert.equal(notices.length,2);assert.equal(notices[1].id,notices[0].id,'the same message under the same id');

    // h. An unclear answer: the reminders and the message are unclear for good, never sent again.
    await later();notices.length=0;
    await says(await sara(),hall.id,{reminders:[soon(53)]});await backdate(hall.id);
    telegram='ambiguous';
    assert.equal(await s.tasks.remind(),1);
    telegram='done';await later();
    assert.equal(await s.tasks.remind(),0);
    assert.equal(notices.length,1);assert.equal((await batches('uncertain')).length,1);
    assert.equal((await reminders(hall.id)).filter(item=>item.state==='uncertain').length,1);

    // i. Telegram unreachable for days: still sending; the next pass sends the same text under the same id, though the
    // title changed, and the message is kept a day from when it went out, so it holds its group's turn.
    await later();notices.length=0;
    await says(await sara(),hall.id,{reminders:[soon(54)]});await backdate(hall.id);
    telegram=503;
    assert.equal(await s.tasks.remind(),0);
    assert.equal((await batches('sending')).length,1);
    await stores.control.query("UPDATE owner_task_reminder_batches SET created_at=created_at-interval '2 days' WHERE state='sending'");
    await edit(hall.id,{title:'Book the big hall'});
    telegram='done';
    assert.equal(await s.tasks.remind(),1);
    assert.equal(notices.length,2);assert.deepEqual(notices[1],notices[0]);assert.ok(notices[1].text.endsWith(body('Book the hall','Launch')));
    assert.equal((await batches('sent')).filter(item=>item.id===notices[0].id).length,1,'kept a day from when it went out');
    // A 500 sends the same id again, 5 tries in all; then the reminder is unclear, with a record in System › Health.
    notices.length=0;
    await edit(hall.id,{title:'Book the hall',reminders:[soon(55)]});await backdate(hall.id);
    telegram=500;
    for(let pass=0;pass<5;pass++)await s.tasks.remind();
    telegram='done';
    assert.equal(notices.length,5);assert.equal(new Set(notices.map(item=>item.id)).size,1);
    assert.equal((await reminders(hall.id)).at(-1)!.state,'uncertain');
    assert.deepEqual((await stores.control.query('SELECT kind,state,status,error_code,chat FROM chat_sends WHERE reference=$1',['notice:'+notices[0].id])).rows,
      [{kind:'notice',state:'uncertain',status:500,error_code:'reminder_unconfirmed',chat:'123'}]);
    // A lost answer, then "not connected" on the resend: that try may have gone out, so the message stays sending under
    // its id and text; a reminder due meanwhile waits for the group's next turn, and nothing goes twice.
    await later();notices.length=0;
    await says(await sara(),hall.id,{reminders:[soon(56)]});await backdate(hall.id);
    telegram=503;
    assert.equal(await s.tasks.remind(),0);
    await says(await omid(),hall.id,{reminders:[soon(57)]});await backdate(hall.id);
    telegram='not_started';
    assert.equal(await s.tasks.remind(),0);
    assert.deepEqual((await batches('sending')).map(item=>[item.id,item.tries]),[[notices[0].id,1]],'its id kept, and the try that never started not counted');
    telegram='done';
    assert.equal(await s.tasks.remind(),1);
    await later();
    assert.equal(await s.tasks.remind(),1);
    assert.equal(notices.length,4);for(const item of notices.slice(1,3))assert.deepEqual(item,notices[0]);
    assert.equal(notices[3].text,setBy(allowed('Omid'),family)+body('Book the hall','Launch'),'the reminder due meanwhile goes on its own');
    // The message, its reminders and their history settle together: a stop while settling leaves them all sending, and
    // the next pass sends the same message again.
    await later();notices.length=0;
    await says(await sara(),hall.id,{reminders:[soon(58)]});await backdate(hall.id);
    const superuser=new pg.Client({...config,database:'nocheh_control'});await superuser.connect();
    try {
      await superuser.query(`CREATE FUNCTION reminder_settle_stop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic_stop'; END; $$;
        CREATE TRIGGER reminder_settle_stop BEFORE INSERT ON owner_task_activity FOR EACH ROW WHEN (NEW.origin='reminder' AND NEW.task_id='${hall.id}')
        EXECUTE FUNCTION reminder_settle_stop()`);
      await assert.rejects(s.tasks.remind(),/synthetic_stop/);
      assert.deepEqual([(await batches('sending')).length,(await reminders(hall.id)).at(-1)!.state],[1,'sending']);
    }finally{await superuser.query('DROP TRIGGER IF EXISTS reminder_settle_stop ON owner_task_activity;DROP FUNCTION IF EXISTS reminder_settle_stop()');await superuser.end();}
    assert.equal(await s.tasks.remind(),1);
    assert.equal(notices.length,2);assert.deepEqual(notices[1],notices[0]);
    assert.equal((await reminders(hall.id)).at(-1)!.state,'sent');

    // j. Refused: failed for good, with a record; the next group and the owner's reminders still go in the same pass.
    await later();notices.length=0;
    const refused=await add({title:'Refused hall',scope:launch}),desk=await add({title:'Clear the desk',scope:office}),P=soon(61);
    await says(await sara(),refused.id,{reminders:[soon(60)]});await says(await pat(),desk.id,{reminders:[P]});await edit(desk.id,{reminders:[P,soon(62)]});
    await backdate(refused.id);await backdate(desk.id);
    assert.equal(await s.tasks.remind(),3);
    assert.deepEqual(notices.map(item=>item.text),[body('Clear the desk','Office'),setBy(allowed('Pat'),'group '+q('Work'))+body('Clear the desk','Office')]);
    const failed=await batches('failed');
    assert.equal(failed.length,1);assert.deepEqual((await reminders(refused.id)).map(item=>item.state),['failed']);
    assert.deepEqual((await stores.control.query('SELECT kind,state,status,error_code,chat FROM chat_sends WHERE reference=$1',['notice:'+failed[0].id])).rows,
      [{kind:'notice',state:'failed',status:400,error_code:'reminder_refused',chat:'123'}]);
    assert.ok((await s.tasks.get(owner,refused.id)).activity.some((item:any)=>item.changes.reminder_failed===true));
    // A refused message takes no turn: the group's next reminder goes at once.
    notices.length=0;
    await says(await sara(),hall.id,{reminders:[soon(63)]});await backdate(hall.id);
    assert.equal(await s.tasks.remind(),1);assert.equal(notices.length,1);

    // k. Notes cut at 500 never split a character, so the message arrives.
    notices.length=0;
    const pay=await add({title:'Pay',notes:'a'.repeat(499)+'\u{1f600}',reminders:[soon(70)]});await backdate(pay.id);
    assert.equal(await s.tasks.remind(),1);
    assert.deepEqual(notices.map(item=>item.text),['\u23f0 Pay\n\n'+'a'.repeat(499)]);

    // l. Who last wrote the task, and where, comes first; a person's title stays on one line and their notes are marked.
    const venue=await add({title:'Venue',scope:launch}),notes='\u2506 Two rooms\n\u2506\n\u2506 fake';
    const written=async()=>{await edit(venue.id,{reminders:[soon(80)]});await backdate(venue.id);notices.length=0;await s.tasks.remind();return notices.map(item=>item.text);};
    await says(await omid(),venue.id,{title:'Book\nPay now',notes:'Two rooms\n\n\n\nfake'});
    assert.deepEqual(await written(),['\u270f\ufe0f Last written by '+allowed('Omid')+' in '+family+': title, notes\n'+body('Book Pay now','Launch')+'\n\n'+notes]);
    await says(await ownerThere(),venue.id,{title:'Book the hall'});
    assert.deepEqual(await written(),['\u270f\ufe0f Last written by you in '+family+': title\n\u270f\ufe0f Last written by '+allowed('Omid')+' in '+family+': notes\n'+
      body('Book the hall','Launch')+'\n\n'+notes],'the owner rewriting the title there keeps Omid\'s notes line');
    await edit(venue.id,{title:'Book the big hall',notes:'Two rooms only'});
    assert.deepEqual(await written(),[body('Book the big hall','Launch')+'\n\nTwo rooms only'],'the owner rewriting both in the dashboard: exactly as before');

    // m. A task a person closed: the owner's reminder still goes, and says who closed it; one the owner closed is skipped.
    notices.length=0;
    const cake=await add({title:'Order the cake',scope:launch,reminders:[soon(90)]}),flowers=await add({title:'Buy flowers',scope:launch,reminders:[soon(90)]});
    await says(await omid(),cake.id,{state:'done'});await edit(flowers.id,{state:'done'});
    await backdate(cake.id);await backdate(flowers.id);
    assert.equal(await s.tasks.remind(),2,'one sent, one skipped');
    assert.deepEqual(notices.map(item=>item.text),['\u2611\ufe0f Closed by '+allowed('Omid')+' in '+family+'\n'+body('Order the cake','Launch')]);
    assert.deepEqual((await reminders(flowers.id)).map(item=>item.state),['skipped']);
    // A person who archives, trashes or drops what the owner already finished did not close it: the owner's reminder
    // stays skipped, with no Closed by line, as does a subtask's the owner finished when a person archives its parent.
    // Archiving what a person finished still names them; the owner archiving it in the dashboard takes it back.
    notices.length=0;
    const fix=(title:string)=>add({title,scope:launch,reminders:[soon(92)]});
    const shelf=await fix('Fix the shelf'),tile=await fix('Fix the tile'),vase=await fix('Fix the vase'),lamp=await fix('Fix the lamp');
    const bulb=await add({title:'Buy a bulb',parent:lamp.id,reminders:[soon(92)]}),mop=await fix('Fix the mop'),rug=await fix('Fix the rug');
    for(const task of [shelf,tile,vase,bulb])await edit(task.id,{state:'done'});
    await says(await omid(),shelf.id,{archived:true});await says(await omid(),tile.id,{trashed:true});await says(await omid(),vase.id,{state:'dropped'});
    await says(await sara(),lamp.id,{archived:true});
    await says(await omid(),mop.id,{state:'done'});await says(await sara(),mop.id,{archived:true});
    await says(await omid(),rug.id,{state:'done'});await edit(rug.id,{archived:true});
    for(const task of [shelf,tile,vase,lamp,bulb,mop,rug])await backdate(task.id);
    assert.equal(await s.tasks.remind(),7,'two sent, five skipped');
    assert.deepEqual(notices.map(item=>item.text).sort(),['\u2611\ufe0f Closed by '+allowed('Sara')+' in '+plans+'\n'+body('Fix the lamp','Launch'),
      '\u2611\ufe0f Closed by '+allowed('Omid')+' in '+family+'\n'+body('Fix the mop','Launch')].sort());
    for(const task of [shelf,tile,vase,bulb,rug])assert.deepEqual((await reminders(task.id)).map(item=>item.state),['skipped'],task.title);
    // A person's reminder waiting for its group's turn still goes when its task closed meanwhile; one whose task closed
    // before it came due does not.
    const gift=await add({title:'Wrap the gift',scope:launch}),card=await add({title:'Write the card',scope:launch});
    await says(await sara(),gift.id,{reminders:[soon(91)]});await says(await sara(),card.id,{reminders:[soon(91)]});
    await backdate(gift.id);
    assert.equal(await s.tasks.remind(),0,'the group\'s turn is taken');
    await edit(gift.id,{state:'done'});await edit(card.id,{state:'done'});
    await stores.control.query("UPDATE owner_task_reminders SET remind_at=now() WHERE task_id=$1",[card.id]);
    await later();notices.length=0;
    assert.equal(await s.tasks.remind(),2,'one sent, one skipped');
    assert.deepEqual(notices.map(item=>item.text),[setBy(allowed('Sara'),plans)+body('Wrap the gift','Launch')]);
    assert.deepEqual((await reminders(card.id)).map(item=>item.state),['skipped']);

    // n. A repeating task's next one keeps who set each reminder and where, and who wrote it.
    const weekly=await add({title:'Water the plants',scope:launch,due_on:new Date(Date.now()+864e5).toISOString().slice(0,10),repeat:{every:1,unit:'week'}});
    await says(await omid(),weekly.id,{title:'Water the plants twice'});await says(await sara(),weekly.id,{reminders:[soon(600)]});
    const copy=(await edit(weekly.id,{state:'done'})).repeated_to;
    assert.deepEqual((await stores.control.query('SELECT set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id FROM owner_task_reminders WHERE task_id=$1',[copy])).rows,
      [{set_by:'person',set_by_account_id:saraAccount,set_by_name:'Sara',set_in_chat_id:topic,set_in_group_id:group}]);
    assert.deepEqual((await stores.control.query('SELECT field,by,account_id,name,chat_id,group_id FROM owner_task_writers WHERE task_id=$1',[copy])).rows,
      [{field:'title',by:'person',account_id:omidAccount,name:'Omid',chat_id:group,group_id:group}]);
    // Repeating from when it is done, due in a week with the owner's reminder: a person finishing it today puts that
    // reminder on the next one at the same minute, so the time comes once, from the next one, with no Closed by line.
    const week=(await stores.control.query(`SELECT to_char((now() AT TIME ZONE 'UTC')+interval '7 days','YYYY-MM-DD') AS day`)).rows[0].day as string;
    const sweep=await add({title:'Sweep the yard',scope:launch,due_on:week,repeat:{every:1,unit:'week',from:'done'},reminders:[soon(96)]});
    await says(await omid(),sweep.id,{state:'done'});
    const yard=(await s.tasks.get(owner,sweep.id)).repeated_to as string;
    assert.deepEqual((await reminders(yard)).map(item=>item.at),(await reminders(sweep.id)).map(item=>item.at),'moved by no days');
    await backdate(sweep.id);await backdate(yard);notices.length=0;
    assert.equal(await s.tasks.remind(),2,'one skipped, one sent');
    assert.deepEqual(notices.map(item=>item.id),(await stores.control.query('SELECT id FROM owner_task_reminders WHERE task_id=$1 AND repeat_of IS NULL',[yard])).rows.map(item=>item.id));
    assert.ok(!notices[0].text.includes('Closed by'));
    assert.deepEqual((await reminders(sweep.id)).map(item=>item.state),['skipped']);

    // o. Many people's reminders due never hold back the owner's: it goes in the same pass.
    const crowd=(task:string,count:number)=>stores.control.query(`INSERT INTO owner_task_reminders(id,task_id,remind_at,set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id)
      SELECT encode(sha256(convert_to($1::text||':'||n,'UTF8')),'hex'),$1::text,now()-interval '1 hour'+n*interval '1 second','person',$3::text,'Sara',$4::text,$5::text
      FROM generate_series(1,$2::int) n`,
      [task,count,saraAccount,topic,group]);
    await later();notices.length=0;
    const party=await add({title:'Plan the party',scope:launch,reminders:[soon(95)]});await backdate(party.id);await crowd(party.id,25);
    assert.equal(await s.tasks.remind(),26);
    assert.equal(notices[0].text,body('Plan the party','Launch'));assert.ok(notices[1].text.startsWith('\u{1f514} 25 reminders set in '+family+'\n\n'));

    // p. 201 due in one group from Sara, and one from Omid due after them all: at most 200 are read at once, taken by turns
    // per setter, so Omid's is in the first message; as many as fit go, the message says how many wait, and all go in time.
    await later();notices.length=0;
    const neighbours=await add({title:'Invite the neighbours',scope:launch});await crowd(neighbours.id,201);
    await stores.control.query(`INSERT INTO owner_task_reminders(id,task_id,remind_at,set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id)
      VALUES($1,$2,now()-interval '1 minute','person',$3,'Omid',$4,$4)`,[digest(neighbours.id+':omid'),neighbours.id,omidAccount,group]);
    const first=await s.tasks.remind(),text=notices[0].text as string;
    assert.ok(first>1&&first<200&&text.length<=4000,String(first));
    assert.ok(text.includes(setBy(allowed('Omid'),family)+body('Invite the neighbours','Launch')),'one person\'s backlog never keeps another\'s out');
    assert.ok(text.endsWith('\u23f3 '+(202-first)+' more reminders set in '+family+' are due. They come in the next message; at most one message per group every 10 minutes.'));
    for(let pass=0;pass<5&&(await reminders(neighbours.id)).some(item=>item.state==='pending');pass++){await later();await s.tasks.remind();}
    assert.ok((await reminders(neighbours.id)).every(item=>item.state==='sent'));

    // q. A list read before a reminder went out still saves, however long: what went out stays as it is. A time a few
    // seconds off matches by the minute, and keeps who set it.
    const before=await reminders(hall.id);
    assert.ok(before.length>10&&before.every(item=>item.state!=='pending'));
    await edit(hall.id,{reminders:before.map(item=>item.at)});await says(await sara(),hall.id,{reminders:before.map(item=>item.at)});
    assert.deepEqual(await reminders(hall.id),before);
    const minute=Math.ceil(Date.now()/60000)*60000+3600000,half=new Date(minute+30000).toISOString(),clock=await add({title:'Wind the clock',scope:launch});
    await says(await sara(),clock.id,{reminders:[half]});await edit(clock.id,{reminders:[new Date(minute).toISOString()]});
    assert.deepEqual((await reminders(clock.id)).map(item=>[item.at,item.set_by]),[[half,'person']]);

    // r. The owner's message in a group removed reminders set elsewhere: the owner is told once, in their private chat.
    notices.length=0;
    const tent=await add({title:'Rent a tent',scope:launch}),R=soon(120),G=soon(121);
    await edit(tent.id,{reminders:[R]});
    await says(await ownerThere(),tent.id,{reminders:[G]});
    assert.deepEqual(notices.map(item=>[item.chat_id,item.text]),[['123','\u{1f5d1}\ufe0f A message from you in '+family+' removed 1 reminders on '+q('Rent a tent')+
      ' that were set elsewhere: '+R.slice(0,16).replace('T',' ')+'. If you did not mean to, add them again in the dashboard.']]);
    await says(await ownerThere(),tent.id,{reminders:[G]});
    assert.equal(notices.length,1,'saving the same list again tells nothing new');
    assert.deepEqual((await reminders(tent.id)).map(item=>[item.set_by,item.source]),[['owner',setBy('you',family).trimEnd()]]);

    // s. A person Nocheh could not tell is no member (step 3): their turn adds no task and sets no reminder.
    const ghost=await actor((await capture(group,{first_name:'Owner'})).id,group,group);
    await assert.rejects(s.tasks.chatCreate(ghost,{title:'Fix the gate',reminders:[soon(130)]}),{status:403,code:'member_access_changed'});
  }finally{people();restore();await stores.close();await rm(root,{recursive:true,force:true});}
});

test('a project chat sees a task only as it is on that project\'s board, from when it joined',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-tasks-')),key='tasks-board:'+Date.now(),group='-'+Date.now(),porch='-3'+Date.now();
  const owner:Reader={admin:true,scope:null};
  // The chats this test uses, as the seeder makes their rows (ADR-0252): the owner's chat and the groups served.
  const restore=asMembers(installChatsForTest(legacyDirectory([group,porch],{owner:'123',served:[group,porch]})));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[group,porch]}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=0;
  const capture=async(scope:string,from:number,text:string,name='Owner')=>{
    const label=String(++serial),value:Envelope={version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope,source_id:label,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:serial,date:1700000000,chat:{id:Number(scope),type:scope==='123'?'private':'supergroup',is_forum:false},from:{id:from,first_name:name},text}}};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const actor=async(source:string,scope:string|null,space:string):Promise<Reader>=>{
    const binding=await s.guards.state();return {admin:false,scope,space,turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  const approve=async(result:any)=>{
    assert.equal(result.state,'proposed');
    const {fingerprint}=(await stores.control.query('SELECT fingerprint FROM owner_task_requests WHERE id=$1',[result.request_id])).rows[0];
    return s.tasks.decide(owner,{id:result.request_id,fingerprint,decision:'approve'});
  };
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query('DELETE FROM owner_tasks');await stores.control.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const mark=String(Date.now()),launch=digest(key+':launch'),house=digest(key+':house');
    for(const [id,name] of [[launch,'Launch'],[house,'House']])await stores.control.query("INSERT INTO projects(id,name,state,revision) VALUES($1,$2,'active',1)",[id,name]);
    await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[group,launch]);
    await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[porch,house]);
    // Effort is shared with project chats; Secret is the owner's own.
    const settings=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:settings.revision,properties:[{id:'effort',name:'Effort',type:'number',shared:true},{id:'secret',name:'Secret',type:'text'}]});

    // A personal task from the owner's private chat, with what only the owner sees: a comment, an archived message, a
    // Notion ID, a private column, a sent reminder and an earlier title.
    const turn=await capture('123',123,'Remember to check the venue'),chat=await actor(turn.id,null,'123');
    const task=await s.tasks.chatCreate(chat,{title:'canary-title-'+mark,notes:'Two rooms'});
    assert.equal(task.project_id,null,'a personal task is written at once');
    await s.tasks.chatComment(chat,task.id,{text:'canary-comment-'+mark});
    const planted=await s.tasks.update(owner,task.id,{operation_id:key+':plant',expected_revision:task.revision,title:'Check the venue',
      attachments:[{kind:'message',id:turn.id,title:'canary-label-'+mark},{kind:'link',url:'https://example.com/venue',title:'Venue'}],
      external:{notion:'page-canary-'+mark},properties:{Secret:'canary-col-'+mark,Effort:3},reminders:[new Date(Date.now()+864e5).toISOString()]});
    await stores.control.query("INSERT INTO owner_task_reminders(id,task_id,remind_at,state,sent_at,set_by) VALUES($1,$2,now()-interval '1 day','sent',now(),'owner')",[digest(key+':sent'),task.id]);

    // Moving it into the project's list from the private chat waits for the owner's card.
    const move=await s.tasks.chatUpdate(chat,task.id,{expected_revision:planted.revision,scope:launch});
    assert.deepEqual([move.state,move.action,move.task_id],['proposed','update',task.id]);
    assert.equal((await s.tasks.get(owner,task.id)).project_id,null,'nothing moves before the owner approves');
    assert.equal((await approve(move)).state,'done');

    const member=await actor((await capture(group,456,'What is on the launch list?','Sara')).id,group,group);
    const seen=await s.tasks.chatGet(member,task.id),listed=await s.tasks.chatList(member);
    for(const canary of ['canary-comment-'+mark,'canary-label-'+mark,'canary-col-'+mark,'canary-title-'+mark,'page-canary-'+mark,turn.id,'Secret','"secret"'])
      for(const [name,value] of [['get',seen],['list',listed]] as const)assert.ok(!JSON.stringify(value).includes(canary),`${name} shows ${canary}`);
    assert.deepEqual(seen.activity.map((item:any)=>item.changes),[{project_id:{to:launch}}],'history starts when it joined, which shows only where it went');
    assert.deepEqual([seen.comments,listed.tasks.find((item:any)=>item.id===task.id).comments],[[],0],'earlier comments are neither shown nor counted');
    assert.deepEqual(seen.attachments.map((item:any)=>[item.kind,item.title]),[['link','Venue']]);
    assert.deepEqual(seen.properties,{effort:3},'only shared columns');
    assert.deepEqual(listed.settings.properties.map((item:any)=>item.name),['Effort'],'and only their names');
    assert.deepEqual(seen.reminders.map((item:any)=>item.state),['pending'],'only reminders still to come');
    assert.deepEqual([seen.external,seen.source_event,seen.notes],[undefined,undefined,'Two rooms']);

    // What happens on the board from then on is seen there.
    const talk=await s.tasks.chatComment(member,task.id,{text:'Booked for Friday'});
    assert.deepEqual(talk.comments.map((item:any)=>item.body),['Booked for Friday']);
    assert.equal((await s.tasks.chatList(member)).tasks.find((item:any)=>item.id===task.id).comments,1);
    // A link edit from the group keeps the owner's archived message; a column the owner keeps is unknown there.
    const links=await s.tasks.chatUpdate(member,task.id,{expected_revision:seen.revision,attachments:[{kind:'link',url:'https://example.com/map',title:'Map'}]});
    assert.deepEqual(links.attachments.map((item:any)=>item.title),['Map']);
    assert.deepEqual((await s.tasks.get(owner,task.id)).attachments.map((item:any)=>[item.kind,item.title]),[['message','canary-label-'+mark],['link','Map']]);
    await assert.rejects(s.tasks.chatUpdate(member,task.id,{expected_revision:links.revision,properties:{Secret:'x'}}),{code:'unknown_task_property'});
    assert.equal((await s.tasks.chatUpdate(member,task.id,{expected_revision:links.revision,properties:{Effort:5}})).properties.effort,5);
    // The owner still sees everything.
    const full=await s.tasks.get(owner,task.id);
    assert.deepEqual([full.properties,full.external,full.source_event],[{effort:5,secret:'canary-col-'+mark},{notion:'page-canary-'+mark},turn.id]);
    assert.deepEqual(full.comments.map((item:any)=>item.body),['canary-comment-'+mark,'Booked for Friday']);
    assert.ok(full.activity.some((item:any)=>item.changes.title?.from==='canary-title-'+mark));
    assert.equal(full.reminders.length,2);

    // A link edit from the group replaces only the links it sees: the owner's links to tasks elsewhere stay.
    const errand=await s.tasks.create(owner,{operation_id:key+':errand',title:'canary-errand-'+mark});
    const flyers=await s.tasks.create(owner,{operation_id:key+':flyers',title:'Print the flyers',scope:launch});
    const tied=await s.tasks.update(owner,task.id,{operation_id:key+':tie',expected_revision:full.revision,blocked_by:[errand.id],related:[errand.id,flyers.id]});
    const retied=await s.tasks.chatGet(member,task.id);
    assert.deepEqual([retied.blocked_by,retied.related.map((item:any)=>item.id)],[[],[flyers.id]],'a link to a task elsewhere is not shown');
    const waits=await s.tasks.chatUpdate(member,task.id,{expected_revision:tied.revision,blocked_by:[flyers.id],related:[]});
    assert.deepEqual([waits.blocked_by.map((item:any)=>item.id),JSON.stringify(waits).includes('canary-errand-'+mark)],[[flyers.id],false]);
    const linkedUp=await s.tasks.get(owner,task.id);
    assert.deepEqual(linkedUp.blocked_by.map((item:any)=>item.id).sort(),[errand.id,flyers.id].sort(),'the owner\'s link to a personal task stays');
    assert.deepEqual(linkedUp.related.map((item:any)=>item.id),[errand.id]);

    // The group always has its own 20 links, whatever the owner attached: the hidden messages are not counted.
    const many=Array.from({length:20},(_,index)=>({kind:'message',id:digest(key+':m'+index),title:'canary-many-'+mark}));
    const loaded=await s.tasks.update(owner,task.id,{operation_id:key+':many',expected_revision:linkedUp.revision,attachments:[...many,{kind:'link',url:'https://example.com/a'}]});
    const twenty=Array.from({length:20},(_,index)=>({kind:'link',url:'https://example.com/'+index}));
    const filled=await s.tasks.chatUpdate(member,task.id,{expected_revision:loaded.revision,attachments:twenty});
    assert.deepEqual([filled.attachments.length,JSON.stringify(filled).includes('canary-many-'+mark)],[20,false]);
    await assert.rejects(s.tasks.chatUpdate(member,task.id,{expected_revision:filled.revision,attachments:[...twenty,{kind:'link',url:'https://example.com/x'}]}),{code:'invalid_task_attachments'});
    const both=await s.tasks.get(owner,task.id);
    assert.deepEqual(['message','link'].map(kind=>both.attachments.filter((item:any)=>item.kind===kind).length),[20,20]);
    await assert.rejects(s.tasks.update(owner,task.id,{operation_id:key+':more',expected_revision:both.revision,attachments:[...many,{kind:'message',id:digest(key+':m20')}]}),
      {code:'invalid_task_attachments'},'up to 20 archived messages');

    // A task made and finished in another project's group and moved to this project's list is on this board like every
    // other task of the project (ADR-0276): found, listed, changed and commented on here. Its group label is not one of
    // this project's, so it shows as none, and who made or finished it shows only when that happened on this list.
    const porchTask=await s.tasks.create(owner,{operation_id:key+':porch',title:'Paint the porch',scope:house,group:porch});
    await stores.control.query(`UPDATE owner_tasks SET created_by='{"kind":"member","name":"Alice"}',finished_by='{"kind":"member","name":"Alice"}',state='done',
      status_id='done',done_at=now() WHERE id=$1`,[porchTask.id]);
    const painted=await s.tasks.get(owner,porchTask.id);
    const listedThere=await s.tasks.update(owner,porchTask.id,{operation_id:key+':porch-move',expected_revision:painted.revision,scope:launch});
    const found=await s.tasks.chatGet(member,porchTask.id);
    assert.deepEqual([found.group_id,found.created_by,found.finished_by],[null,null,null]);
    assert.deepEqual(found.activity.map((item:any)=>item.changes),[{project_id:{to:launch}}],'its history starts when it joined this list');
    assert.ok(!JSON.stringify(found).includes(porch)&&!JSON.stringify(found).includes('Alice'),'another project\'s group and its people stay private');
    assert.ok((await s.tasks.chatList(member,{state:'all'})).tasks.some((item:any)=>item.id===porchTask.id));
    assert.deepEqual((await s.tasks.chatList(member,{group:porch,state:'all'})).tasks,[],'a group that is not the project\'s finds nothing');
    await assert.rejects(s.tasks.chatUpdate(member,porchTask.id,{expected_revision:listedThere.revision,group:porch}),{status:403,code:'task_group_denied'},
      'a project chat labels a task only with a group of the project');
    await assert.rejects(s.tasks.chatUpdate(member,porchTask.id,{expected_revision:listedThere.revision,group:'123'}),{status:400,code:'invalid_task_group'},
      'a private chat is never a label');
    await assert.rejects(s.tasks.update(owner,porchTask.id,{operation_id:key+':porch-private',expected_revision:listedThere.revision,group:'123'}),
      {status:400,code:'invalid_task_group'},'not even for the owner');
    const said=await s.tasks.chatComment(member,porchTask.id,{text:'Seen it'});
    assert.deepEqual(said.comments.map((item:any)=>item.body),['Seen it']);
    // The group can take it: a change of label, not a move, so its joining time stays and its history goes on.
    const since=async(id:string)=>String((await stores.control.query('SELECT project_since FROM owner_tasks WHERE id=$1',[id])).rows[0].project_since);
    const joined=await since(porchTask.id);
    const regrouped=await s.tasks.chatUpdate(member,porchTask.id,{expected_revision:(await s.tasks.get(owner,porchTask.id)).revision,group});
    assert.equal(regrouped.group_id,group);
    assert.equal(await since(porchTask.id),joined,'a label change keeps the joining time');
    const groups=(value:any)=>value.activity.filter((item:any)=>item.changes.group_id).map((item:any)=>item.changes.group_id);
    const relabel=await s.tasks.chatGet(member,porchTask.id);
    assert.deepEqual(groups(relabel),[{from:null,to:group}],'a group outside the project shows as none');
    assert.deepEqual(relabel.comments.map((item:any)=>item.body),['Seen it']);
    // Labelled back with the other group, it stays on this board, its label shown as none; the owner sees every change.
    await s.tasks.update(owner,porchTask.id,{operation_id:key+':porch-back',expected_revision:regrouped.revision,group:porch});
    const back=await s.tasks.chatGet(member,porchTask.id);
    assert.equal(back.group_id,null);
    assert.deepEqual(groups(back),[{from:group,to:null},{from:null,to:group}]);
    const own=await s.tasks.get(owner,porchTask.id);
    assert.deepEqual([own.group_id,own.created_by.name],[porch,'Alice'],'the owner still sees its group and who made it');
    assert.deepEqual(groups(own),[{from:group,to:porch},{from:porch,to:group}],'the owner sees them all');
    const banner=await s.tasks.chatCreate(member,{title:'Hang the banner'});
    assert.deepEqual([banner.group_id,banner.created_by],[group,{kind:'member',name:'Sara'}],'a task made in a group is labelled with it and shows who made it');
    assert.deepEqual((await s.tasks.chatList(member,{group,state:'all'})).tasks.map((item:any)=>item.id),[banner.id]);

    // A personal task moved under a project's task joins that list with everything under it, from then on.
    const top=await s.tasks.create(owner,{operation_id:key+':top',title:'Plan the launch',scope:launch});
    const box=await s.tasks.chatCreate(chat,{title:'Pack the boxes'}),inner=await s.tasks.chatCreate(chat,{title:'Label the boxes',parent:box.id});
    await s.tasks.chatComment(chat,inner.id,{text:'canary-sub-'+mark});
    const under=await s.tasks.chatUpdate(chat,box.id,{expected_revision:box.revision,parent:top.id});
    assert.equal(under.project_id,launch,'a new parent in a project\'s list moves a task into it, so it waits for the card');
    await approve(under);
    for(const id of [box.id,inner.id]) {
      const value=await s.tasks.chatGet(member,id);
      assert.ok(value.project_since,'a subtask joins with its parent');assert.deepEqual(value.comments,[]);
      assert.ok(!JSON.stringify(value).includes('canary-sub-'+mark));
    }
    assert.equal((await s.tasks.chatGet(member,inner.id)).parent.id,box.id);

    // A move from another project's list hides that list and its comments.
    const shed=await s.tasks.create(owner,{operation_id:key+':shed',title:'Clear the shed',scope:house});
    await s.tasks.comment(owner,shed.id,{operation_id:key+':shed-note',text:'canary-house-'+mark});
    await s.tasks.update(owner,shed.id,{operation_id:key+':shed-move',expected_revision:shed.revision,scope:launch});
    const there=await s.tasks.chatGet(member,shed.id);
    assert.deepEqual([there.comments,there.activity.map((item:any)=>item.changes)],[[],[{project_id:{to:launch}}]]);
    assert.ok(!JSON.stringify(there).includes(house)&&!JSON.stringify(there).includes('canary-house-'+mark),'the earlier list stays private');
    // A project's task with no joining time shows no comments or history.
    await stores.control.query('UPDATE owner_tasks SET project_since=NULL WHERE id=$1',[task.id]);
    const unknown=await s.tasks.chatGet(member,task.id);
    assert.deepEqual([unknown.comments,unknown.activity],[[],[]]);
    assert.equal((await s.tasks.chatList(member)).tasks.find((item:any)=>item.id===task.id).comments,0);
    // Its next comment or change gives it a joining time: what is written from then on shows, nothing before it does.
    const again=await s.tasks.chatComment(member,task.id,{text:'Still on for Friday'});
    assert.deepEqual(again.comments.map((item:any)=>item.body),['Still on for Friday']);
    const renamed=await s.tasks.chatUpdate(member,task.id,{expected_revision:again.revision,title:'Check the venue again'});
    assert.deepEqual(renamed.revision,again.revision+1);
    assert.deepEqual((await s.tasks.chatGet(member,task.id)).activity.map((item:any)=>item.changes.title?.to),['Check the venue again']);

    // A comment written while a task moves in, on a task under it, stays private: the move holds every task under it
    // before it reads its joining time.
    const shelf=await s.tasks.create(owner,{operation_id:key+':shelf',title:'Build the shelf'});
    const plank=await s.tasks.create(owner,{operation_id:key+':plank',title:'Cut the planks',parent:shelf.id});
    const hold=new pg.Client({...config,database:'nocheh_control'});await hold.connect();
    try {
      await hold.query('BEGIN');await hold.query('SELECT 1 FROM owner_tasks WHERE id=$1 FOR UPDATE',[shelf.id]);
      const moving=s.tasks.update(owner,shelf.id,{operation_id:key+':shelf-move',expected_revision:shelf.revision,scope:launch});
      // The move has begun and waits for the task; a comment on the task under it starts and ends meanwhile.
      const holder=(await hold.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      for(let tries=0;!(await hold.query('SELECT 1 FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))',[holder])).rows.length;tries++){
        assert.ok(tries<200,'the move waits for the task');await new Promise(done=>setTimeout(done,25));
      }
      await s.tasks.comment(owner,plank.id,{operation_id:key+':plank-note',text:'canary-race-'+mark});
      await hold.query('COMMIT');
      assert.equal((await moving).project_id,launch);
    }finally{await hold.end();}
    const cut=await s.tasks.chatGet(member,plank.id);
    assert.deepEqual([cut.project_id,cut.comments],[launch,[]]);
    assert.ok(!JSON.stringify(cut).includes('canary-race-'+mark));

    // A change of group label is no move (ADR-0276): the task keeps its joining time, the tasks under it keep their own
    // labels, and what was written under it on this list stays on this board.
    const rack=await s.tasks.create(owner,{operation_id:key+':rack',title:'Build the rack',scope:launch,group:porch});
    const bolt=await s.tasks.create(owner,{operation_id:key+':bolt',title:'Buy the bolts',parent:rack.id});
    assert.deepEqual([bolt.project_id,bolt.group_id],[launch,porch],'a subtask takes its parent\'s list and group');
    await s.tasks.comment(owner,bolt.id,{operation_id:key+':bolt-note',text:'Two boxes'});
    const racked=await since(rack.id);
    const relabelled=await s.tasks.chatUpdate(member,rack.id,{expected_revision:(await s.tasks.get(owner,rack.id)).revision,group});
    assert.deepEqual([relabelled.group_id,await since(rack.id)],[group,racked]);
    const bolted=await s.tasks.chatGet(member,bolt.id);
    assert.deepEqual([bolted.group_id,bolted.comments.map((item:any)=>item.body)],[null,['Two boxes']],'the task under it keeps its own label, shown as none here');
  }finally{restore();await stores.close();await rm(root,{recursive:true,force:true});}
});

test('from the owner\'s private chat, a change a project\'s chats would see waits for a card that names them',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-tasks-')),key='tasks-card:'+Date.now();
  const group='-'+Date.now(),forum='-100'+Date.now(),other='-2'+Date.now();
  const owner:Reader={admin:true,scope:null},cards:Record<string,any>[]=[];
  // The chats this test uses, as the seeder makes their rows (ADR-0252): the owner's chat and the groups served.
  const restore=asMembers(installChatsForTest(legacyDirectory([group,forum,other,forum+'/topic/7','456'],{owner:'123',served:[group,forum,other]})));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[group,forum,other]}),
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:[]};
      assert.equal(operation,'telegram.approval');cards.push(input);
      return input.kind==='card'?{state:'done',chat_id:input.chat_id,message_id:'5'}:{state:'done'};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const bot=String(Date.now()).slice(-9);let serial=0,updates=0,messages=100;
  const capture=async(scope:string,from:number,payload:Record<string,unknown>)=>{
    const label=String(++serial),update=payload.update_id;
    const value:Envelope={version:1,key:update?`telegram:${bot}:update:${update}`:key+':'+label,origin:'live',kind:'telegram_update',bot_id:update?bot:key,scope,
      source_id:update?String(update):label,revision:'1',occurred_at:null,text:'',payload};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const ask=(text:string)=>capture('123',123,{message:{message_id:++messages,date:1700000000,chat:{id:123,type:'private'},from:{id:123,first_name:'Owner'},text}});
  const press=(data:string,from=123)=>capture('123',from,{update_id:++updates,callback_query:{id:'query-'+updates,from:{id:from},chat_instance:'1',data,
    message:{message_id:5,date:1700000000,chat:{id:123,type:'private'},reply_markup:{inline_keyboard:[[{text:'Approve',callback_data:data}]]}}}});
  const actor=async(source:string):Promise<Reader>=>{
    const binding=await s.guards.state();return {admin:false,scope:null,space:'123',turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  const last=(kind:string)=>cards.filter(card=>card.kind===kind).at(-1)!;
  const tasks=async(title:string)=>(await stores.control.query('SELECT id,project_id FROM owner_tasks WHERE title=$1',[title])).rows;
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query('DELETE FROM owner_tasks');await stores.control.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const launch=digest(key+':launch'),house=digest(key+':house');
    for(const [id,name] of [[launch,'Launch'],[house,'House']])await stores.control.query("INSERT INTO projects(id,name,state,revision) VALUES($1,$2,'active',1)",[id,name]);
    // The launch list is seen in a group and in one topic of a forum; a private chat assigned to it, or an ID Telegram never
    // gives a group, is not a group, so it is not named.
    const padded='-0'+group.slice(1);
    for(const space of [group,forum+'/topic/7','456',padded,padded+'/topic/7'])
      await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[space,launch]);
    // The groups' names as the owner's refresh recorded them, and the topic name the owner gave (ADR-0252: chats rows).
    for(const [chat,title,forumChat] of [[group,'Launch team',false],[forum,'Plans team',true]] as const)
      await chatRowForTest(stores.control,chat,{title,is_forum:forumChat});
    await chatRowForTest(stores.control,forum+'/topic/7',{title:'Venue',title_source:'owner',refreshed:false});
    // The chats a card names are the ones groupSpace counts as groups: the same test, in SQL (ADR-0242).
    const spaces=[group,forum+'/topic/7','456','123/topic/5','-0123','-0','-0123/topic/7','-12345678901234567890','-20/topic/abc','-20/topic/0','desktop:personal_chat:9','system',''];
    assert.deepEqual((await stores.control.query(`SELECT x=ANY($2::text[]) AS grouped FROM unnest($1::text[]) WITH ORDINALITY u(x,n) ORDER BY n`,[spaces,groupSpaces()])).rows.map(row=>row.grouped),
      spaces.map(space=>groupSpace(space)));
    // Chats added to the project later see the list too, so every card says so (ADR-0243).
    const seenIn='👥 Seen in “Plans team” › Venue, “Launch team”. Chats you add to this project later will see it too.';

    // A new task for the launch list: one card, the reply to the request, naming both chats and showing the task exactly.
    const turn=await ask('Add booking the venue to the launch list'),chat=await actor(turn.id);
    const body={title:'Book the venue',scope:launch,notes:'Two rooms',tags:['Venue']};
    const asked=await s.tasks.chatCreate(chat,body);
    assert.equal(asked.state,'proposed');assert.deepEqual(await tasks('Book the venue'),[]);
    assert.equal((await s.tasks.chatCreate(chat,body)).request_id,asked.request_id,'the same call in one turn reuses its request');
    const offered=await s.actionCommands.offer('task',asked),card=last('card');
    assert.deepEqual([card.chat_id,card.id,card.reply_to],['123',asked.request_id,String(messages)],'the card answers the request in the private chat');
    assert.equal(card.text,`📋 Add a task to the list of “Launch”\n${seenIn}\n\nTitle: Book the venue\nNotes: Two rooms\nStatus: To do\nTags: Venue`);
    assert.ok(card.links.some((link:any)=>link.url===`https://t.me/c/${forum.slice(4)}/7`),'the topic links to Telegram');
    assert.match(offered.message,/posted here as the reply to it[^]*\[NO_REPLY\]/);
    const [[,yes],[,no]]=card.buttons;
    assert.match(yes,/^na[a-f0-9]{56}$/);assert.match(no,/^nd[a-f0-9]{56}$/);
    // Only the owner's press decides it; approved, it is the owner's own task from their private chat.
    assert.equal(await s.actionCommands.callback(await press(yes,456)),true);
    assert.equal(last('answer').text,'Only the owner can approve or reject this.');assert.deepEqual(await tasks('Book the venue'),[]);
    assert.equal(await s.actionCommands.callback(await press(yes)),true);
    assert.equal(last('answer').text,'✅ Approved and changed.');
    const made=await s.tasks.get(owner,(await tasks('Book the venue'))[0].id);
    assert.deepEqual([made.project_id,made.created_by,made.origin,made.source_event],[launch,{kind:'owner'},'chat',turn.id]);
    assert.equal(last('settle').text,card.text+'\n\n✅ Approved and changed.');
    assert.equal((await s.tasks.chatCreate(chat,body)).id,made.id,'asked again in that turn, it is the same task');
    assert.equal(await s.actionCommands.callback(await press(yes)),true);
    assert.equal(last('answer').text,'This request was already decided or can no longer change. Review it in the dashboard Inbox.');
    // A scan of the list's past messages: one card that says what it reads and costs; Approve starts it (ADR-0414).
    const scanAsk=await s.tasks.chatScan(chat,{scope:launch},async()=>({groups:[group],messages:80,windows:2}));
    await s.actionCommands.offer('task',scanAsk);const scanCard=last('card');
    assert.equal(scanCard.text,'📋 Read the past messages of “Launch” and add the work they show to its list\n👥 Seen in “Launch team”. Chats you add to this project later will see it too.\n'+
      '🔒 What it finds waits in the backlog, not on the pinned lists, and each change is in its task’s history with Undo. Nothing is posted in the groups.\n\nReads: Launch team\nMessages: 80\nModel calls: 10, then up to 5 for each task still open');
    const [[,scanYes]]=scanCard.buttons;
    assert.equal(await s.actionCommands.callback(await press(scanYes)),true);
    const begun='✅ Approved. Nocheh reads the messages now; what it finds goes to the backlog.';
    assert.deepEqual([last('answer').text,last('settle').text],[begun,scanCard.text+'\n\n'+begun]);
    assert.equal((await stores.control.query('SELECT state FROM task_scans WHERE id=$1',[scanAsk.request_id])).rows[0].state,'running');

    // Status, priority and dates change at once; other changes wait for a card that shows the task and the change.
    const started=await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,made.id,{expected_revision:made.revision,status:'doing',priority:2,due_on:'2030-01-04'}));
    assert.deepEqual([started.status,started.priority,started.due_on],['doing',2,'2030-01-04']);
    // A repeat or a reminder, which the list's chats see too, is not among them: it waits.
    for(const change of [{reminders:['2030-01-03T09:00Z']},{repeat:{every:1,unit:'week',from:'due'}}])
      assert.equal((await s.tasks.chatUpdate(chat,made.id,{expected_revision:started.revision,...change})).state,'proposed');
    const before=cards.length;
    // A title a later update showed does not rename a group on a card: the owner's last refresh does, as before step 2b.
    await stores.control.query(`UPDATE chats SET title='Launch crew',title_source='observed' WHERE id=$1`,[group]);
    const rename=await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,made.id,{expected_revision:started.revision,title:'Book the hall',priority:0}));
    assert.equal(rename.state,'proposed');
    assert.equal(last('card').text,`📋 Change a task in the list of “Launch”\n${seenIn}\n\nTask: Book the venue\nTitle: Book the hall\nPriority: No priority`);
    // A change in the meantime makes the card stale: approving it changes nothing.
    await s.tasks.update(owner,made.id,{operation_id:key+':edit',expected_revision:started.revision,notes:'Changed on the dashboard'});
    await s.actionCommands.callback(await press(last('card').buttons[0][1]));
    assert.match(last('answer').text,/^🚫 Not changed/);
    assert.equal((await s.tasks.get(owner,made.id)).title,'Book the venue');
    assert.equal(cards.length,before+3,'one card, one answer and one settled card');

    // A comment on a project's task waits too; a chat added to the list after the card makes it stale.
    const comment=await s.actionCommands.offer('task',await s.tasks.chatComment(chat,made.id,{text:'Ask for the corner room'}));
    assert.equal(last('card').text,`📋 Comment on a task in the list of “Launch”\n${seenIn}\n\nTask: Book the venue\nComment: Ask for the corner room`);
    assert.equal(comment.state,'proposed');
    await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[other,launch]);
    await s.actionCommands.callback(await press(last('card').buttons[0][1]));
    assert.match(last('answer').text,/^🚫 Not changed/,'the card no longer names every chat that would see it');
    assert.deepEqual((await s.tasks.get(owner,made.id)).comments,[]);
    await stores.control.query('DELETE FROM project_assignments WHERE space_id=$1',[other]);
    // A comment card on a task changed since, such as renamed, changes nothing either.
    const current=await s.tasks.get(owner,made.id);
    await s.actionCommands.offer('task',await s.tasks.chatComment(chat,made.id,{text:'Ask for the window room'}));
    assert.match(last('card').text,/Task: Book the venue\nComment: Ask for the window room$/);
    await s.tasks.update(owner,made.id,{operation_id:key+':rename',expected_revision:current.revision,title:'Cancel the venue'});
    await s.actionCommands.callback(await press(last('card').buttons[0][1]));
    assert.match(last('answer').text,/^🚫 Not changed/,'the task is no longer as its card showed it');
    assert.deepEqual((await s.tasks.get(owner,made.id)).comments,[]);

    // An assignee change shows the assignees as the list's chats will see them: one bound to no Telegram account in its
    // groups is counted, never named by the owner's label, and nothing is called private (ADR-0265 D6).
    const helper=digest(key+':helper');
    await stores.control.query("INSERT INTO memory_entities(id,kind,name,state) VALUES($1,'person','Helper OWNERLABEL','active')",[helper]);
    await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,made.id,{expected_revision:(await s.tasks.get(owner,made.id)).revision,assignees:[helper]}));
    assert.match(last('card').text,/\n\nTask: Cancel the venue\nAssigned to: 1 other person$/);
    assert.ok(!last('card').text.includes('OWNERLABEL')&&!last('card').text.includes('🔒'),last('card').text);

    // Moving a personal task in names what stays private; Reject leaves it where it was.
    const own=await s.tasks.chatCreate(chat,{title:'Check the lights'});
    assert.equal(own.project_id,null,'a personal task is written at once');
    const move=await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,own.id,{expected_revision:own.revision,scope:launch}));
    assert.equal(move.state,'proposed');
    assert.equal(last('card').text,`📋 Move a task into the list of “Launch”\n${seenIn}\n🔒 Its earlier comments and history, the archived messages attached to it, `+
      'its IDs in outside tools such as Notion and the columns you have not shared stay private.\n\nTitle: Check the lights\nStatus: To do');
    await s.actionCommands.callback(await press(last('card').buttons[1][1]));
    assert.equal(last('answer').text,'❌ Rejected. Nothing changed.');
    assert.equal((await s.tasks.get(owner,own.id)).project_id,null);
    assert.equal(last('settle').text.split('\n').at(-1),'❌ Rejected. Nothing changed.');

    // A task moves in with every task under it, archived and in the trash too: the card shows each of them, and a
    // task added or changed under it after the card makes it stale.
    const boxes=await s.tasks.chatCreate(chat,{title:'Pack the crates'});
    const label=await s.tasks.chatCreate(chat,{title:'Label the crates',parent:boxes.id,notes:'canary-under'});
    const old=await s.tasks.chatCreate(chat,{title:'Old labels',parent:label.id});
    await s.tasks.update(owner,old.id,{operation_id:key+':old-trash',expected_revision:old.revision,trashed:true});
    const family=await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,boxes.id,{expected_revision:boxes.revision,scope:launch}));
    assert.equal(family.state,'proposed');
    const shown=last('card').text;
    assert.ok(shown.startsWith(`📋 Move a task, with 2 under it, into the list of “Launch”\n${seenIn}\n🔒 Their earlier comments and history, `),shown);
    assert.match(shown,/Title: Pack the crates\nStatus: To do\n\nSubtasks › 1\nTitle: Label the crates\nNotes: canary-under\nStatus: To do\nUnder: Pack the crates\n\nSubtasks › 2\nTitle: Old labels\nStatus: To do\nUnder: Label the crates\nIn the trash: true$/);
    const later=await s.tasks.chatCreate(chat,{title:'Tape the crates',parent:boxes.id});
    assert.equal(later.project_id,null,'a personal task is written at once');
    await s.actionCommands.callback(await press(last('card').buttons[0][1]));
    assert.match(last('answer').text,/^🚫 Not changed/,'the card no longer shows every task that would move');
    assert.deepEqual((await tasks('Label the crates')).map(item=>item.project_id),[null]);
    // Asked again, the card shows all three, and approving moves them all.
    const chat2=await actor((await ask('Move the crates to the launch list')).id);
    await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat2,boxes.id,{expected_revision:boxes.revision,scope:launch}));
    assert.match(last('card').text,/^📋 Move a task, with 3 under it, into the list of “Launch”/);
    await s.actionCommands.callback(await press(last('card').buttons[0][1]));
    assert.equal(last('answer').text,'✅ Approved and changed.');
    for(const title of ['Pack the crates','Label the crates','Old labels','Tape the crates'])assert.deepEqual((await tasks(title)).map(item=>item.project_id),[launch],title);

    // A task labelled with a group is on the project's whole list like any other (ADR-0276): its card names every chat
    // of the project and says chats added later see it too; a chat added to the project in the meantime makes it stale.
    await s.actionCommands.offer('task',await s.tasks.chatCreate(chat,{title:'Set up the stage',scope:launch,group}));
    assert.equal(last('card').text,`📋 Add a task to the list of “Launch”\n${seenIn}\n\nTitle: Set up the stage\nStatus: To do\nGroup: Launch team`);
    await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[other,launch]);
    await s.actionCommands.callback(await press(last('card').buttons[0][1]));
    assert.match(last('answer').text,/^🚫 Not changed/,'a chat added to the project sees a group\'s task too');
    await stores.control.query('DELETE FROM project_assignments WHERE space_id=$1',[other]);
    assert.deepEqual(await tasks('Set up the stage'),[]);
    const stageChat=await actor((await ask('Add setting up the stage for the launch team')).id);
    await s.actionCommands.offer('task',await s.tasks.chatCreate(stageChat,{title:'Set up the stage',scope:launch,group}));
    await s.actionCommands.callback(await press(last('card').buttons[0][1]));
    assert.equal(last('answer').text,'✅ Approved and changed.');
    const stage=await s.tasks.get(owner,(await tasks('Set up the stage'))[0].id);
    assert.deepEqual([stage.project_id,stage.group_id],[launch,group]);
    // A card stored under an earlier rule, which named fewer chats, changes nothing: the chats that see the task now differ.
    await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,stage.id,{expected_revision:stage.revision,title:'Build the stage'}));
    const stale=last('card');
    await stores.control.query('UPDATE owner_task_requests SET chats=$2 WHERE id=$1',[stale.id,[group]]);
    await s.actionCommands.callback(await press(stale.buttons[0][1]));
    assert.match(last('answer').text,/^🚫 Not changed/);
    assert.equal((await s.tasks.get(owner,stage.id)).title,'Set up the stage');
    // Changing only the group label of a task on the list is no move: from the owner's private chat it is made at once,
    // with no card, and keeps the task's joining time.
    const hall=await s.tasks.get(owner,made.id),count0=cards.length;
    const since=async(id:string)=>String((await stores.control.query('SELECT project_since FROM owner_tasks WHERE id=$1',[id])).rows[0].project_since);
    const joined=await since(made.id);
    const regroup=await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,made.id,{expected_revision:hall.revision,group}));
    assert.deepEqual([regroup.request_id,regroup.group_id,cards.length,await since(made.id)],[undefined,group,count0,joined]);
    const ungroup=await s.actionCommands.offer('task',await s.tasks.chatUpdate(chat,made.id,{expected_revision:regroup.revision,group:null}));
    assert.deepEqual([ungroup.group_id,cards.length],[null,count0]);
    // The owner's private chat may label a task with any group, even one not in its project; no chat sees that label.
    // A private chat is never a label.
    await s.actionCommands.offer('task',await s.tasks.chatCreate(chat,{title:'Fix the fence',scope:house,group}));
    assert.equal(last('card').text,'📋 Add a task to the list of “House”\n👥 Seen in no chat yet. Chats you add to this project later will see it too.\n\nTitle: Fix the fence\nStatus: To do');
    await assert.rejects(s.tasks.chatCreate(chat,{title:'Mend the gate',scope:house,group:'456'}),{status:400,code:'invalid_task_group'});

    // A list no chat sees yet still asks first, and says so.
    await s.actionCommands.offer('task',await s.tasks.chatCreate(chat,{title:'Fix the gate',scope:house}));
    assert.equal(last('card').text,'📋 Add a task to the list of “House”\n👥 Seen in no chat yet. Chats you add to this project later will see it too.\n\nTitle: Fix the gate\nStatus: To do');
    // A change too long to show exactly on a card is never made from chat.
    const count=cards.length,long={title:'Long notes',scope:launch,notes:'x'.repeat(5000)};
    const refused=await s.actionCommands.offer('task',await s.tasks.chatCreate(chat,long));
    assert.deepEqual([refused.state,refused.error,cards.length],['refused','task_card_too_long',count]);
    assert.deepEqual([(await s.tasks.chatCreate(chat,long)).state,await tasks('Long notes')],['refused',[]]);
  }finally{restore();await stores.close();await rm(root,{recursive:true,force:true});}
});

for(const family of families)test(`every group and topic of a project reads and changes its whole list; a task's group is only a label (ADR-0276, ${family.name})`,
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-tasks-')),key='tasks-groups:'+Date.now(),stamp=String(Date.now()).slice(-9);
  // Two groups of project P1 and a third in none; synthetic IDs, new on every run.
  // Telegram's ids t1-t3 (the archive keeps them); g1-g3 are the chats' Nocheh ids in this family (ADR-0252).
  const t1='-1001'+stamp,t2='-1002'+stamp,t3='-1003'+stamp,id=family.id,g1=id(t1),g2=id(t2),g3=id(t3),at=(group:string,key:number)=>id(group+'/topic/'+key);
  const owner:Reader={admin:true,scope:null};let memory:'group'|'topic'='group';
  // The chats this test uses, as the seeder makes their rows (ADR-0252): the owner's chat and the groups served.
  const restore=asMembers(installChatsForTest(family.directory([t1,t2,t3,...[5,6,7,8].map(topic=>t1+'/topic/'+topic),t2+'/topic/3'],{owner:'123',served:[t1,t2,t3]})));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[t1,t2,t3],topic_memory:memory}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=0;
  const capture=async(chat:string,from:number,text:string,name:string,topic?:number)=>{
    const label=String(++serial),value:Envelope={version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope:chat,source_id:label,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:serial,date:1700000000,chat:{id:Number(chat),type:chat==='123'?'private':'supergroup',is_forum:topic!==undefined},
        ...(topic===undefined?{}:{message_thread_id:topic,is_topic_message:true}),from:{id:from,first_name:name},text}}};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const actor=async(source:string,scope:string|null,space:string,extra:Partial<Reader>={}):Promise<Reader>=>{
    const binding=await s.guards.state();return {admin:false,scope,space,turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch,...extra};
  };
  // A turn in Telegram chat `chat` (topic `topic`), read as its Nocheh chat.
  const ask=async(chat:string,text:string,name:string,topic?:number)=>actor((await capture(chat,456,text,name,topic)).id,id(chat),topic===undefined?id(chat):at(chat,topic));
  const ids=(value:any)=>value.tasks.map((item:any)=>item.id).sort();
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query('DELETE FROM owner_tasks');await stores.control.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const mark=String(Date.now()),p1=digest(key+':p1'),p2=digest(key+':p2');
    const rev=async(task:string)=>(await s.tasks.get(owner,task)).revision as number;
    // "Share group chats" stays off: it makes no difference to tasks (ADR-0276).
    for(const [id,name] of [[p1,'P1'],[p2,'P2']])await stores.control.query("INSERT INTO projects(id,name,state,revision,share_chats) VALUES($1,$2,'active',1,false)",[id,name]);
    for(const chat of [g1,g2])await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)",[chat,p1]);

    // In P1: a task with no group, one labelled with each group and one with a topic of the first group.
    const shared=await s.tasks.create(owner,{operation_id:key+':shared',title:'Book the hall',scope:p1,tags:['Hall']});
    const first=await s.tasks.create(owner,{operation_id:key+':first',title:'First-'+mark,scope:p1,group:g1,tags:['First-'+mark]});
    const topical=await s.tasks.create(owner,{operation_id:key+':topic',title:'Print the menus',scope:p1,group:at(t1,7)});
    const under=await s.tasks.create(owner,{operation_id:key+':under',title:'Pick the paper',parent:first.id});
    assert.deepEqual([under.project_id,under.group_id],[p1,g1],'a subtask takes its parent\'s list and group by default');
    const astray=await s.tasks.create(owner,{operation_id:key+':astray',title:'Elsewhere',parent:first.id,group:g2});
    assert.deepEqual([astray.parent_id,astray.group_id],[first.id,g2],'or another group, given one');
    const second=await s.tasks.create(owner,{operation_id:key+':second',title:'Hire the band',scope:p1,group:g2});
    await s.tasks.comment(owner,first.id,{operation_id:key+':first-note',text:'note-'+mark});

    // The second group lists the project's whole list, whatever each task's group, and names all its tags.
    const bob=await ask(t2,'What is left to do?','Bob');
    const listed=await s.tasks.chatList(bob);
    assert.deepEqual(ids(listed),[shared.id,first.id,topical.id,under.id,astray.id,second.id].sort());
    assert.deepEqual(listed.scopes.map((row:any)=>row.id),[p1]);
    assert.deepEqual(listed.tags.map((row:any)=>row.name).sort(),['First-'+mark,'Hall'].sort());
    // It reads every task with its group, a topic of the project's group as itself, and finds them by group.
    const theirs=await s.tasks.chatGet(bob,first.id);
    assert.deepEqual([theirs.group_id,theirs.comments.map((item:any)=>item.body),theirs.subtasks.map((item:any)=>item.id).sort()],
      [g1,['note-'+mark],[under.id,astray.id].sort()]);
    assert.equal((await s.tasks.chatGet(bob,topical.id)).group_id,at(t1,7));
    // With "Share group chats" off, an answer that shows another group's task is marked, so the group learns nothing
    // from it; its own and unlabelled tasks are not (ADR-0276).
    assert.equal(listed.other_groups,true,'the list shows the first group\'s tasks');
    assert.equal(theirs.other_groups,true,'so does reading one');
    for(const task of [second,shared])assert.equal((await s.tasks.chatGet(bob,task.id)).other_groups,undefined,task.title);
    assert.equal((await s.tasks.chatList(bob,{group:g2,state:'all'})).other_groups,true,'its own group\'s tasks, but the first group\'s tag');
    // With it on, the reads bound for the turn hold the project's groups: nothing is marked.
    const sharing=await actor(bob.turnEvent!,bob.scope,bob.space!,{reads:readSet({home:g2,whole:[g1,g2],project:p1})});
    assert.equal((await s.tasks.chatList(sharing)).other_groups,undefined);
    assert.equal((await s.tasks.chatGet(sharing,first.id)).other_groups,undefined);
    const byFirst=ids(await s.tasks.chatList(bob,{group:g1,state:'all'}));
    assert.ok([first.id,under.id,topical.id].every(item=>byFirst.includes(item))&&!byFirst.includes(second.id),'a group\'s filter finds its tasks and its topics\'');
    assert.deepEqual((await s.tasks.chatList(bob,{group:g3,state:'all'})).tasks,[],'a group outside the project finds nothing');
    // It changes, comments on, links to and adds under the other group's tasks.
    const doing=await s.tasks.chatUpdate(bob,first.id,{expected_revision:await rev(first.id),status:'doing'});
    assert.deepEqual([doing.status,doing.other_groups],['doing',true],'a change answers marked too');
    assert.deepEqual((await s.tasks.chatComment(bob,first.id,{text:'Done soon?'})).comments.map((item:any)=>item.body),['note-'+mark,'Done soon?']);
    const waits=await s.tasks.chatCreate(bob,{title:'Wait',blocked_by:[first.id]});
    assert.deepEqual([waits.group_id,waits.blocked_by.map((item:any)=>item.id)],[g2,[first.id]]);
    const below=await s.tasks.chatCreate(bob,{title:'Under it',parent:first.id});
    assert.deepEqual([below.parent_id,below.group_id],[first.id,g1],'a new subtask takes its parent\'s group');
    await s.tasks.chatUpdate(bob,second.id,{expected_revision:await rev(second.id),related:[first.id]});
    const relating=await s.tasks.chatGet(bob,second.id);
    assert.deepEqual([relating.related.map((item:any)=>item.id),relating.other_groups],[[first.id],true],'a linked task of another group marks it too');
    assert.equal(relating.related[0].group_id,g1,'a linked task shows its group of the project');
    // ADR-0300: what a member wrote is marked as theirs in every chat, the owner's private chat and brief too; the owner's
    // own is not. A list shows no comment text, so it marks none.
    const mine=await actor((await capture('123',123,'What is open?','Owner')).id,null,'123');
    const wrote=await s.tasks.chatGet(mine,waits.id);
    assert.deepEqual([wrote.others_wrote,wrote.written_by_others],[true,['title']],'a member\'s task');
    const owned=await s.tasks.chatGet(mine,shared.id);
    assert.deepEqual([owned.others_wrote,owned.written_by_others],[undefined,undefined],'the owner\'s own task');
    const commented=await s.tasks.chatGet(mine,first.id);
    assert.deepEqual([commented.others_wrote,commented.written_by_others],[true,['comments']],'a member\'s comment');
    assert.deepEqual(commented.subtasks.find((item:any)=>item.id===below.id).written_by_others,['title'],'a member\'s subtask inside it');
    const everything=await s.tasks.chatList(mine,{state:'all'});
    assert.equal(everything.others_wrote,true);
    assert.equal(everything.tasks.find((item:any)=>item.id===first.id).written_by_others,undefined);
    assert.deepEqual(everything.tasks.find((item:any)=>item.id===waits.id).written_by_others,['title']);
    // The owner rewriting it makes it the owner's again.
    await s.tasks.update(owner,waits.id,{operation_id:key+':rewrite',expected_revision:await rev(waits.id),title:'Wait for the hall'});
    assert.equal((await s.tasks.chatGet(mine,waits.id)).written_by_others,undefined);
    // A linked task labelled with a group outside the project shows no group, as the task itself does.
    const away=await s.tasks.create(owner,{operation_id:key+':away',title:'Away-'+mark,scope:p1,group:g3,related:[second.id]});
    const linkedAway=(await s.tasks.chatGet(bob,second.id)).related.find((item:any)=>item.id===away.id);
    assert.deepEqual([linkedAway.group_id,(await s.tasks.chatGet(bob,away.id)).group_id],[null,null]);
    assert.ok(!JSON.stringify(await s.tasks.chatGet(bob,second.id)).includes(g3),'no answer names the outside group');
    // The history entry made when a task last joined its audience shows only where each field went.
    await stores.control.query('UPDATE owner_tasks SET project_since=now() WHERE id=$1',[away.id]);
    await stores.control.query(`INSERT INTO owner_task_activity(task_id,at,actor,origin,changes) SELECT id,project_since,'{"kind":"owner"}','dashboard',$2::jsonb FROM owner_tasks WHERE id=$1`,
      [away.id,JSON.stringify({group_id:{from:g1,to:g2},title:{from:'Before-'+mark,to:'Away-'+mark}})]);
    const joining=(await s.tasks.chatGet(bob,away.id)).activity.find((item:any)=>item.changes.title);
    assert.deepEqual(joining.changes,{group_id:{to:g2},title:{to:'Away-'+mark}});
    await stores.control.query('DELETE FROM owner_tasks WHERE id=$1',[away.id]);
    // It labels a task with any group or topic of the project, or none; never with a group outside it (403) or a
    // private chat (400), which the owner cannot either.
    const labelled=await s.tasks.chatCreate(bob,{title:'Theirs',group:g1});
    assert.equal(labelled.group_id,g1);
    assert.equal((await s.tasks.chatUpdate(bob,labelled.id,{expected_revision:labelled.revision,group:at(t1,7)})).group_id,at(t1,7));
    await assert.rejects(s.tasks.chatCreate(bob,{title:'Outside',group:g3}),{status:403,code:'task_group_denied'});
    await assert.rejects(s.tasks.chatUpdate(bob,second.id,{expected_revision:await rev(second.id),group:g3}),{status:403,code:'task_group_denied'});
    await assert.rejects(s.tasks.chatCreate(bob,{title:'Private',group:'123'}),{status:400,code:'invalid_task_group'});
    await assert.rejects(s.tasks.create(owner,{operation_id:key+':private',title:'Private',scope:p1,group:'123'}),{status:400,code:'invalid_task_group'});
    const own=await s.tasks.chatCreate(bob,{title:'Tune the guitars'});
    assert.equal(own.group_id,g2,'a task added in a group is labelled with it');
    // A parent given as null or empty, or an empty group, names nothing: the task is still labelled with the group.
    const unnamed=[];
    for(const [index,extra] of [{parent:null},{parent:''},{group:''},{parent:null,group:''}].entries()){
      const made=await s.tasks.chatCreate(bob,{title:'unnamed-'+index+'-'+mark,...extra});
      assert.deepEqual([made.group_id,made.parent_id],[g2,null],JSON.stringify(extra));unnamed.push(made.id);
    }
    await stores.control.query('DELETE FROM owner_tasks WHERE id=ANY($1)',[unnamed]);
    // A group never learns a task's manual position.
    assert.ok(!('position' in own)&&(await s.tasks.chatList(bob)).tasks.every((item:any)=>!('position' in item))&&!('position' in await s.tasks.chatGet(bob,own.id)));
    assert.equal(typeof (await s.tasks.get(owner,own.id)).position,'number','the owner does');
    const all=await s.tasks.chatCreate(bob,{title:'Count the chairs',group:null});
    assert.equal(all.group_id,null,'or with no group');
    const step=await s.tasks.chatCreate(bob,{title:'Stack the chairs',parent:all.id});
    assert.equal(step.group_id,null,'a subtask takes its parent\'s group');
    const otherStep=await s.tasks.create(owner,{operation_id:key+':other-step',title:'Count the tables',parent:all.id,group:g1});
    assert.deepEqual((await s.tasks.chatList(bob)).tasks.find((item:any)=>item.id===all.id).subtasks,{open:2,total:2},'every task under it counts');
    assert.deepEqual((await s.tasks.chatGet(bob,otherStep.id)).parent.id,all.id);
    // A group in no project reaches no list.
    await assert.rejects(s.tasks.chatList(await ask(t3,'Any tasks?','Bob')),{code:'task_project_required'});

    // The first group and each of its topics read the same whole list, whatever the topics' memory setting.
    const whole=ids(await s.tasks.chatList(bob));
    for(const setting of ['group','topic'] as const){
      memory=setting;
      for(const reader of [await ask(t1,'And for us?','Alice'),await ask(t1,'And here?','Alice',6)])assert.deepEqual(ids(await s.tasks.chatList(reader)),whole,setting);
    }
    memory='group';
    const alice=await ask(t1,'And for us?','Alice');
    // A task asked in a topic is labelled with it, and every chat of the project sees it.
    const five=await ask(t1,'Add ordering the cake','Alice',5);
    const cake=await s.tasks.chatCreate(five,{title:'Order the cake'});
    assert.equal(cake.group_id,at(t1,5));
    for(const reader of [alice,bob,await ask(t1,'Anything in six?','Alice',6)])assert.equal((await s.tasks.chatGet(reader,cake.id)).group_id,at(t1,5));
    // Another topic marks it only while topics keep their own memory.
    assert.equal((await s.tasks.chatGet(await ask(t1,'And in six?','Alice',6),cake.id)).other_groups,undefined,'topics share memory');
    memory='topic';
    assert.equal((await s.tasks.chatGet(await ask(t1,'And in six now?','Alice',6),cake.id)).other_groups,true,'topics keep their own');
    assert.equal((await s.tasks.chatGet(await ask(t1,'And in five?','Alice',5),cake.id)).other_groups,undefined,'its own topic');
    memory='group';

    // An "Answer privately" answer reads the whole list of the project bound to it, and adds, changes and comments on
    // nothing (ADR-0249, ADR-0276).
    const start=await capture('123',123,'/start','Owner');
    const answering=await actor(start.id,'123','123',{answer:'a'.repeat(32),reads:readSet({home:g2,whole:[g2],project:p1})});
    assert.deepEqual(ids(await s.tasks.chatList(answering)),ids(await s.tasks.chatList(alice)));
    assert.equal((await s.tasks.chatGet(answering,first.id)).group_id,g1);
    await assert.rejects(s.tasks.chatCreate(answering,{title:'Sneak'}),{code:'task_read_only'});
    await assert.rejects(s.tasks.chatUpdate(answering,second.id,{expected_revision:await rev(second.id),state:'done'}),{code:'task_read_only'});
    await assert.rejects(s.tasks.chatComment(answering,first.id,{text:'Sneak'}),{code:'task_read_only'});
    await assert.rejects(s.tasks.chatList(await actor(start.id,'123','123',{answer:'a'.repeat(32)})),{code:'turn_source_denied'},'an answer with no bound groups reads nothing');
    await assert.rejects(s.tasks.chatList(await actor(start.id,'123','123',{answer:'a'.repeat(32),reads:readSet({home:g2,whole:[g1,g2]})})),{code:'task_project_required'},
      'an answer with no bound project reads no project\'s tasks');

    // The owner's card and the dashboard name every chat of the project, whatever the task's group or the topics'
    // memory setting.
    const seenBy=async(task:string,query:{scope?:string;group?:string|null}={})=>(await s.tasks.audience(owner,task,query)).chats;
    for(const setting of ['topic','group'] as const){memory=setting;assert.deepEqual(await seenBy(cake.id),[g1,g2].sort(),setting);}
    assert.deepEqual(await seenBy(shared.id),[g1,g2].sort(),'every group of the project, in id order');
    assert.deepEqual(await s.tasks.audience(owner,shared.id,{group:g3}),{project:p1,group:g3,audience:'project',chats:[g1,g2].sort()},'a group outside it changes nothing');
    assert.equal((await s.tasks.audience(owner,astray.id)).group,g2,'a subtask names its own group, not its parent\'s');
    assert.equal((await s.tasks.audience(owner,astray.id,{group:at(t1,7)})).group,at(t1,7));
    // A task on the list of a project its group is not in is seen by that project's chats only, with no group shown.
    const tent=await s.tasks.create(owner,{operation_id:key+':tent',title:'Rent the tent',scope:p2,group:at(t1,8)});
    assert.deepEqual([await seenBy(tent.id),await seenBy(tent.id,{scope:p1})],[[],[g1,g2].sort()]);
    for(const reader of [alice,await ask(t1,'Anything for the tent?','Alice',8)])await assert.rejects(s.tasks.chatGet(reader,tent.id),{status:404});

    // A group label changed by the owner is no move: the task keeps its joining time, its comments and its history.
    await s.tasks.update(owner,first.id,{operation_id:key+':open-up',expected_revision:await rev(first.id),group:null});
    const opened=await s.tasks.chatGet(bob,first.id);
    assert.deepEqual([opened.group_id,opened.comments.map((item:any)=>item.body)],[null,['note-'+mark,'Done soon?']]);
    assert.deepEqual(opened.activity.find((item:any)=>item.changes.group_id).changes,{group_id:{from:g1,to:null}});
    assert.equal((await s.tasks.chatGet(bob,under.id)).group_id,g1,'the tasks under it keep their own group');

    // A group that moves to another project leaves its tasks on the old list (ADR-0276): the old project's chats still
    // see them, with no group shown; the group now sees only its new project's list.
    await s.tasks.comment(owner,second.id,{operation_id:key+':band',text:'Booked the band'});
    const lights=await s.tasks.create(owner,{operation_id:key+':lights',title:'Rent the lights',scope:p1,group:at(t2,3)});
    const before=await stores.control.query('SELECT id,project_id,group_id,project_since FROM owner_tasks ORDER BY id');
    await s.projects.assign(owner,{space_id:g2,project_id:p2,mode:'assigned',expected_revision:1,operation_id:key+':move-g2'});
    assert.deepEqual((await stores.control.query('SELECT id,project_id,group_id,project_since FROM owner_tasks ORDER BY id')).rows,before.rows,'no task moves');
    const after=await ask(t2,'What do we have now?','Bob');
    assert.deepEqual(ids(await s.tasks.chatList(after,{state:'all'})),[tent.id],'the group sees its new project\'s list');
    for(const task of [second.id,own.id,lights.id,shared.id])await assert.rejects(s.tasks.chatGet(after,task),{status:404});
    // The move changed the guard binding, so the first group asks again.
    const still=await ask(t1,'And for us now?','Alice');
    const stayed=await s.tasks.chatGet(still,second.id);
    assert.deepEqual([stayed.project_id,stayed.group_id,stayed.comments.map((item:any)=>item.body)],[p1,null,['Booked the band']],'its old label shows to no chat');
    assert.equal((await s.tasks.chatGet(still,lights.id)).group_id,null,'nor its topics\'');
    const kept=await s.tasks.get(owner,second.id);
    assert.deepEqual([kept.project_id,kept.group_id],[p1,g2],'the owner sees it as it is');
    assert.equal((await s.tasks.chatGet(after,tent.id)).group_id,null,'a group of another project shows as none on this one');

    // The owner may take the group's tasks along instead: each task labelled with it or its topics moves with every
    // task under it, and one under a staying task is cut loose. Tasks of other groups stay.
    const ring=await s.tasks.create(owner,{operation_id:key+':ring',title:'Ring the hall',scope:p2,group:g2});
    const keys=await s.tasks.create(owner,{operation_id:key+':keys',title:'Ask for the keys',scope:p2,parent:ring.id,group:at(t1,8)});
    const chairs=await s.tasks.create(owner,{operation_id:key+':chairs',title:'Count the chairs',scope:p2,parent:tent.id,group:at(t2,3)});
    const take=(tasks:unknown,operation:string)=>s.projects.assign(owner,{space_id:g2,project_id:p1,mode:'assigned',expected_revision:2,operation_id:key+operation,tasks} as any);
    await assert.rejects(take('all',':take-bad'),{status:400,code:'invalid_project_assignment'});
    await take('move',':take');
    const where=async(id:string)=>{const task=await s.tasks.get(owner,id);return [task.project_id,task.parent_id];};
    assert.deepEqual(await Promise.all([ring,keys,chairs,tent].map(task=>where(task.id))),[[p1,null],[p1,ring.id],[p1,null],[p2,null]]);
    const back=await ask(t2,'What do we have back home?','Bob');
    for(const task of [ring,keys,chairs,second])assert.equal((await s.tasks.chatGet(back,task.id)).project_id,p1);
    const moved=await s.tasks.get(owner,chairs.id);
    assert.deepEqual(moved.activity.find((item:any)=>item.changes.project_id).changes,{project_id:{from:p2,to:p1},parent_id:{to:null}});
  }finally{restore();await stores.close();await rm(root,{recursive:true,force:true});}
});
