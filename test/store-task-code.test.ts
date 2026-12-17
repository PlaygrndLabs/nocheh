import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {installChatsForTest} from '../src/chats.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {MEMBER_RECHECK_HOURS,joinedGroups} from '../src/stores/member-reads.js';
import {memberTaskViews} from '../src/stores/member-task-views.js';
import {branchName,taskBranches} from '../src/stores/task-code.js';
import type {MemberAppPrincipal} from '../src/stores/tasks.js';
import {fixtureServices} from './fixture-agent.js';
import {GP1,GP_GROUP_IDS,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT,MEMBER_GP_ID,NG_GROUP_IDS,OWNER,P1,P2,fixtureChats,fixtureDirectory,memberAppMembers,seedChats,seedGroups,
  seedMembers} from './fixture-groups.js';

const served=[...GP_GROUP_IDS,...NG_GROUP_IDS],owner:Reader={admin:true,scope:null};

test('a task names up to ten branches, each a plain branch name, once',()=>{
  for(const name of ['main','feature/login-page','fix/JIRA-12_retry','release/1.4.0','user@topic','a'])assert.equal(branchName(name),name);
  for(const bad of [undefined,null,7,'','-x','/x','.x','a b','a..b','a//b','x/','x.','x.lock','a\nb','a~1','a:b','a'.repeat(201)])assert.equal(branchName(bad),null,String(bad));
  assert.deepEqual(taskBranches(undefined),[]);
  assert.deepEqual(taskBranches([' feature/a ','fix/b','feature/a']),['feature/a','fix/b']);
  assert.throws(()=>taskBranches('main'),/invalid_task_branches/);
  assert.throws(()=>taskBranches(Array.from({length:11},(_,index)=>'b'+index)),/invalid_task_branches/);
  assert.throws(()=>taskBranches(['ok','not ok']),/invalid_task_branch/);
});

// ADR-0400: a project's repository hands over pushes and merge requests; a task shows those of the branches it names.
test('a project\'s repository calls in with its secret, and a task shows the last push and merge request of its branches',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-code-')),key='task-code:'+Date.now();
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  const restoreChats=installChatsForTest(fixtureDirectory(served));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-code-token'),policy:()=>policy,
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:key+':'+name,...body});
  const at=(minutes:number)=>new Date(Date.UTC(2031,0,6,9,minutes)).toISOString();
  const push=(branch:string,minutes:number,more:Record<string,unknown>={})=>({kind:'push',branch,at:at(minutes),by:'Sam Reed',title:'Tidy the form',commits:2,...more});
  const merge=(branch:string,minutes:number,id:number,state:string,more:Record<string,unknown>={})=>
    ({kind:'merge_request',branch,at:at(minutes),by:'Sam Reed',title:'Login page',id,state,url:'https://gitlab.example/shop/site/-/merge_requests/'+id,...more});
  try {
    await seedChats(db,fixtureChats(served));await seedMembers(db,memberAppMembers());await seedGroups(db);
    await db.query('UPDATE chat_memberships SET checked_at=now()');
    await db.query('DELETE FROM task_code_branches');await db.query('DELETE FROM task_code_projects');await db.query('DELETE FROM owner_tasks');
    const login=await add('login',{title:'Login page',scope:P1,group:GP1});
    const errand=await add('errand',{title:'Personal errand'});

    // Before a repository is connected a task shows nothing of code, unless a person named a branch on it.
    assert.equal((await s.tasks.get(owner,login.id)).code,null);
    assert.deepEqual((await s.tasks.get(owner,login.id)).branches,[]);
    const named=await s.tasks.update(owner,errand.id,{operation_id:key+':name',expected_revision:errand.revision,branches:['spike/notes']});
    assert.deepEqual([named.branches,(await s.tasks.get(owner,errand.id)).code],[['spike/notes'],{branches:[{name:'spike/notes',push:null,merge:null}],choices:[]}]);

    // The owner turns the connection on for an active project and gets its secret once; only its hash is kept.
    await assert.rejects(s.taskCode.set({admin:false,scope:GP1} as any,{project:P1,on:true}),{status:403});
    await assert.rejects(s.taskCode.status({admin:false,scope:GP1} as any,{scope:P1}),{status:403});
    await assert.rejects(s.taskCode.status(owner,{scope:'personal'}),{code:'invalid_task_scope'});
    for(const bad of [{},{project:P1},{project:'personal',on:true},{project:P1,on:'yes'},{project:P1,on:true,secret:'mine'}])await assert.rejects(s.taskCode.set(owner,bad),{code:'invalid_code_connection'});
    await assert.rejects(s.taskCode.set(owner,{project:digest('no such project'),on:true}),{code:'project_not_found'});
    assert.deepEqual(await s.taskCode.status(owner,{scope:P1}),{connected:false,connected_at:null,received_at:null});
    const first=await s.taskCode.set(owner,{project:P1,on:true});
    assert.match(first.secret!,/^[A-Za-z0-9_-]{32}$/);
    assert.deepEqual([first.connected,first.received_at],[true,null]);
    const kept=JSON.stringify((await db.query('SELECT * FROM task_code_projects')).rows);
    assert.ok(!kept.includes(first.secret!),'the secret itself is never kept');
    assert.equal((await s.taskCode.status(owner,{scope:P1})).secret,undefined,'and never shown again');
    // Once it is on, the project's tasks offer branches, though none is known yet.
    assert.deepEqual((await s.tasks.get(owner,login.id)).code,{branches:[],choices:[]});

    // A call is kept only with the project's own secret; anything else answers the same 404 and changes nothing.
    const other=(await s.taskCode.set(owner,{project:P2,on:true})).secret!;
    for(const [project,secret] of [[P1,other],[P1,'x'.repeat(32)],[P1,undefined],[P1,''],[P1,first.secret+'x'],[digest('no such project'),first.secret],['personal',first.secret]] as const)
      await assert.rejects(s.taskCode.hook(project,secret,{events:[push('feature/login',5)]}),{status:404,code:'not_found'});
    assert.equal((await s.taskCode.status(owner,{scope:P1})).received_at,null);
    for(const bad of [{},{events:'x'},{events:[],extra:1},{events:Array.from({length:201},()=>push('a',1))}])await assert.rejects(s.taskCode.hook(P1,first.secret,bad),{code:'invalid_code_events'});
    for(const bad of [{kind:'tag',branch:'a',at:at(1)},{kind:'push',branch:'a b',at:at(1)},{kind:'push',branch:'a',at:'soon'},merge('a',1,0,'opened'),merge('a',1,5,'draft')])
      await assert.rejects(s.taskCode.hook(P1,first.secret,{events:[bad]}),{code:'invalid_code_event'});
    // A new secret replaces the one before at once.
    const secret=(await s.taskCode.set(owner,{project:P1,on:true})).secret!;
    assert.notEqual(secret,first.secret);
    await assert.rejects(s.taskCode.hook(P1,first.secret,{events:[]}),{status:404});
    const call=(events:unknown[],project=P1,key=secret)=>s.taskCode.hook(project,key,{events});

    // A call that says nothing Nocheh keeps, GitLab's Test button, still shows the owner that it came in.
    assert.deepEqual(await call([]),{changed:0});
    assert.ok((await s.taskCode.status(owner,{scope:P1})).received_at);
    assert.deepEqual(await call([push('feature/login',5),merge('feature/login',6,42,'opened'),push('fix/typo',3,{by:null,title:null,commits:null}),
      push('chore/fonts',8,{title:'  Update\n the\tfonts  ',by:'x'.repeat(200)})]),{changed:4});
    assert.deepEqual((await s.tasks.get(owner,login.id)).code,{branches:[],choices:['chore/fonts','feature/login','fix/typo']},'the newest first; same moment by name');

    // A branch is put on the task as one ordinary edit: it shows what the repository said, and leaves the choices.
    const linked=await s.tasks.update(owner,login.id,{operation_id:key+':link',expected_revision:login.revision,branches:['feature/login','not/pushed-yet']});
    const seen=await s.tasks.get(owner,login.id);
    assert.deepEqual(seen.code,{branches:[
      {name:'feature/login',push:{at:at(5),by:'Sam Reed',title:'Tidy the form',commits:2},merge:{id:42,title:'Login page',state:'opened',url:'https://gitlab.example/shop/site/-/merge_requests/42',at:at(6)}},
      {name:'not/pushed-yet',push:null,merge:null}],choices:['chore/fonts','fix/typo']});
    assert.equal(seen.activity[0].changes.branches,true,'history says the branches changed');
    const fonts=(await db.query("SELECT pushed_by,push_title FROM task_code_branches WHERE branch='chore/fonts'")).rows[0];
    assert.deepEqual([fonts.push_title,fonts.pushed_by.length],['Update the fonts',120],'outside text is flattened and cut');

    // Only the newest of each is kept: an older push or merge request changes nothing, the same events twice neither.
    assert.deepEqual(await call([push('feature/login',4,{title:'Older'}),merge('feature/login',2,41,'closed'),push('feature/login',5),merge('feature/login',6,42,'opened')]),{changed:0});
    assert.deepEqual(await call([push('feature/login',9,{title:'Fix the review notes',commits:1}),merge('feature/login',10,42,'merged',{url:'http://plain.example/x'})]),{changed:2});
    const after=(await s.tasks.get(owner,login.id)).code!.branches[0]!;
    assert.deepEqual([after.push,after.merge],[{at:at(9),by:'Sam Reed',title:'Fix the review notes',commits:1},{id:42,title:'Login page',state:'merged',url:null,at:at(10)}],'an address that is not https is not kept');

    // Another project's repository never shows here, and a task that moves reads its new project's branches.
    await call([push('feature/login',30,{title:'Other project'})],P2,other);
    assert.equal((await s.tasks.get(owner,login.id)).code!.branches[0]!.push!.title,'Fix the review notes');

    // A member of the project sees the same and, with write access, links a branch as their own edit; undo puts it back.
    const groups=(await joinedGroups(db,MEMBER_GP_ID,{owner:OWNER,freshHours:MEMBER_RECHECK_HOURS})).filter(group=>group.fresh).map(group=>group.chat);
    const mira:MemberAppPrincipal={member:MEMBER_GP_ID,account:MEMBER_GP_ACCOUNT,accounts:[MEMBER_GP_ACCOUNT],name:'Mira',mode:'write',reminders:{available:true},
      views:await memberTaskViews(db,groups),chat:MEMBER_GP_CHAT};
    const theirs=await s.tasks.memberGet(mira,login.id);
    assert.deepEqual([theirs.branches,theirs.code?.choices,theirs.code?.branches[0]?.merge?.state],[['feature/login','not/pushed-yet'],['chore/fonts','fix/typo'],'merged']);
    await assert.rejects(s.tasks.memberUpdate(mira,login.id,{operation_id:key+':bad',expected_version:theirs.version,patch:{branches:['no good']}}),{code:'invalid_task_branch'});
    const picked=await s.tasks.memberUpdate(mira,login.id,{operation_id:key+':pick',expected_version:theirs.version,patch:{branches:['feature/login','fix/typo']}});
    assert.deepEqual([picked.branches,picked.code?.choices,picked.code?.branches[1]],[['feature/login','fix/typo'],['chore/fonts'],{name:'fix/typo',push:{at:at(3),by:null,title:null,commits:null},merge:null}]);
    assert.ok(picked.activity[0]!.undo,'the member\'s own change can be undone');
    const undone=await s.tasks.memberRevert(mira,login.id,{operation_id:key+':undo',expected_version:picked.version,activity:picked.activity[0]!.id,mode:'undo'});
    assert.deepEqual(undone.branches,['feature/login','not/pushed-yet']);
    await assert.rejects(s.tasks.memberUpdate({...mira,mode:'read'},login.id,{operation_id:key+':read',expected_version:undone.version,patch:{branches:[]}}),{status:403,code:'task_read_only'});
    assert.ok(linked.revision>login.revision);

    // A branch nobody named with nothing new for a month goes at the next hand-over; a named one stays.
    await db.query("UPDATE task_code_branches SET updated_at=now()-interval '31 days' WHERE project_id=$1",[P1]);
    await call([]);
    assert.deepEqual((await db.query('SELECT branch FROM task_code_branches WHERE project_id=$1 ORDER BY branch',[P1])).rows.map(row=>row.branch),['feature/login']);

    // An archived project takes no call; active again, it does.
    await db.query("UPDATE projects SET state='archived' WHERE id=$1",[P1]);
    await assert.rejects(call([]),{status:404});
    await db.query("UPDATE projects SET state='active' WHERE id=$1",[P1]);
    assert.deepEqual(await call([]),{changed:0});

    // Off: the secret and what the repository said are forgotten, and the tasks keep the names people gave them.
    assert.deepEqual(await s.taskCode.set(owner,{project:P1,on:false}),{connected:false,connected_at:null,received_at:null});
    await assert.rejects(call([push('feature/login',40)]),{status:404});
    assert.deepEqual((await s.tasks.get(owner,login.id)).code,{branches:[{name:'feature/login',push:null,merge:null},{name:'not/pushed-yet',push:null,merge:null}],choices:[]});
    assert.equal((await db.query('SELECT count(*)::int AS n FROM task_code_branches WHERE project_id=$1',[P2])).rows[0].n,1,'another project keeps its own');
  } finally {restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});}
});
