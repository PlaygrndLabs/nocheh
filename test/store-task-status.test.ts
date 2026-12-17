import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {STATUS_TASKS,statusText} from '../src/stores/task-status.js';
import {fixtureServices} from './fixture-agent.js';
import {ALI,GP1,GP1_TOPIC,GP2,GP4,GP_GROUP_IDS,NG_GROUP_IDS,OWNER,P1,P2,fixtureChats,fixtureDirectory,memberAppMembers,seedAssignee,seedChats,seedGroups,
  seedMembers} from './fixture-groups.js';

const served=[...GP_GROUP_IDS,...NG_GROUP_IDS],owner:Reader={admin:true,scope:null};
const stages=[{id:'todo',name:'To do'},{id:'doing',name:'In progress'},{id:'review',name:'Review'}];
const priorities=[0,1,2,3,4].map(level=>({level,name:['No priority','Low','Medium','High','Urgent'][level]!}));
const task=(title:string,status:string,more:Record<string,unknown>={})=>({title,status,priority:0,assignees:[],assignees_other:0,blocked_by:[],...more});

test('a status message lists open tasks by stage with who they wait on, what blocks them and a high priority, in no words of its own',()=>{
  assert.equal(statusText('Studio launch',{stages,priorities,tasks:[],more:false}),'📋 Studio launch\n\n✓');
  const text=statusText(' Studio\n launch ',{stages,priorities,more:false,tasks:[
    task('Payment API','doing',{priority:4,blocked_by:[{title:'Sign the contract',state:'open'},{title:'Closed one',state:'done'}]}),
    task('Login page','review',{assignees:[{name:'Ali'},{name:'Sara'},{name:'Mira'},{name:'Omid'}],assignees_other:2,priority:3}),
    task('Write the docs','doing',{assignees:[],assignees_other:1,priority:2}),
    task('A stage that is gone','archived-stage')]});
  assert.equal(text,['📋 Studio launch','','In progress','• Payment API ⛔ Sign the contract · Urgent','• Write the docs ⏳ +1','','Review','• Login page ⏳ Ali, Sara, Mira, +3 · High'].join('\n'));
  // Past the cap, and past Telegram's length, the last line counts the rest; '+' after it says there are more still.
  const many=Array.from({length:STATUS_TASKS+5},(_,index)=>task('Task '+index,'todo'));
  const capped=statusText('P',{stages,priorities,tasks:many,more:false}).split('\n');
  assert.deepEqual([capped.length,capped.at(-1)],[3+STATUS_TASKS+2,'+5']);
  assert.equal(statusText('P',{stages,priorities,tasks:many,more:true}).split('\n').at(-1),'+5+');
  const long=statusText('P',{stages,priorities,more:false,tasks:Array.from({length:STATUS_TASKS},(_,index)=>
    task('T'.repeat(200)+index,'todo',{assignees:[{name:'N'.repeat(60)},{name:'M'.repeat(60)},{name:'O'.repeat(60)}],blocked_by:[{title:'B'.repeat(60),state:'open'},{title:'C'.repeat(60),state:'open'}]}))});
  assert.ok(long.length<=4000&&/\n\+\d+$/.test(long),'a long list stays under Telegram\'s length');
  assert.ok(long.includes('• '+'T'.repeat(79)+'… ⏳ '+'N'.repeat(39)+'…'),'long titles and names are cut');
});

// ADR-0396: one pinned message per group, only where the owner turned it on, edited in place as the tasks change.
test('a group\'s status message is sent once it is turned on, edited when its tasks change, and removed when it is turned off',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-status-')),key='task-status:'+Date.now();
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  const restoreChats=installChatsForTest(fixtureDirectory(served)),restoreMembers=installMembersForTest(memberAppMembers());
  const calls:Record<string,any>[]=[];let answer:Record<string,unknown>|Error={state:'done',message_id:501,pinned:true};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-status-token'),policy:()=>policy,
    runtime:async(operation,input)=>{
      assert.equal(operation,'telegram.pinned_status');
      calls.push(JSON.parse(JSON.stringify(input)));
      if(answer instanceof Error)throw answer;
      return answer;
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const row=async(group:string)=>(await db.query('SELECT wanted,message_id::int AS message_id,pinned,problem,seq,failed FROM task_status_messages WHERE group_id=$1',[group])).rows[0];
  const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:key+':'+name,...body});
  const state=async(group:string)=>(await s.taskStatus.list(owner,{scope:P1})).groups.find(item=>item.id===group)?.state;
  const due=(group:string)=>db.query(`UPDATE task_status_messages SET asked_at=now()-interval '7 hours' WHERE group_id=$1`,[group]);
  try {
    await seedChats(db,fixtureChats(served));await seedMembers(db,memberAppMembers());await seedGroups(db);
    await db.query('DELETE FROM task_status_messages');await db.query('DELETE FROM owner_tasks');await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const ali=await seedAssignee(db,'Ali the reviewer',ALI,'Ali T',[GP1]);
    const api=await add('api',{title:'Payment API',scope:P1,group:GP1,priority:4});
    await add('login',{title:'Login page',scope:P1,group:GP1_TOPIC,tracks_topic:true,assignees:[ali]});
    await add('elsewhere',{title:'Another group\'s task',scope:P1,group:GP2});
    await add('errand',{title:'Personal errand'});

    // Nothing is sent until the owner turns it on for a group: the list names the project's groups, all off.
    assert.equal(await s.taskStatus.show(),0);
    const listed=(await s.taskStatus.list(owner,{scope:P1})).groups;
    assert.ok(listed.some(item=>item.id===GP1&&item.name==='GP1'&&!item.on&&item.state==='off'));
    assert.ok(!listed.some(item=>item.id===GP4||item.id===GP1_TOPIC),'only the project\'s own groups, never a topic');
    assert.deepEqual((await s.taskStatus.list(owner,{scope:P2})).groups,[]);
    await assert.rejects(s.taskStatus.list({admin:false,scope:GP1} as any,{scope:P1}),{status:403});
    await assert.rejects(s.taskStatus.list(owner,{scope:'personal'}),{code:'invalid_task_scope'});
    for(const bad of [{group:GP1},{group:GP1,on:'yes'},{group:GP1,on:true,text:'mine'},{on:true}])await assert.rejects(s.taskStatus.set(owner,bad),{code:'invalid_status_message'});
    // A group of no project and a topic take none.
    for(const group of [GP4,GP1_TOPIC,'-1009999999999'])await assert.rejects(s.taskStatus.set(owner,{group,on:true}),{code:'status_group_not_found'});
    assert.equal(calls.length,0);

    // On: one message, in the group itself, with the group's tasks and its topics' as the project's chats see them.
    assert.equal((await s.taskStatus.set(owner,{group:GP1,on:true})).groups.find(item=>item.id===GP1)?.state,'waiting');
    assert.equal(await s.taskStatus.show(),1);
    const text='📋 P1\n\nTo do\n• Payment API · Urgent\n• Login page ⏳ Ali the reviewer';
    assert.deepEqual({...calls[0],id:null},{id:null,chat_id:GP1,text});
    assert.match(calls[0]!.id,/^[a-f0-9]{64}$/);
    assert.deepEqual([await state(GP1),(await row(GP1)).message_id],['shown',501]);
    // Nothing changed: nothing is asked.
    assert.equal(await s.taskStatus.show(),0);

    // A task changes: the same message is edited in place, under a new id, and stays pinned.
    answer={state:'done',message_id:501};
    await s.tasks.update(owner,api.id,{operation_id:key+':done',expected_revision:api.revision,state:'done'});
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual({...calls[1],id:null},{id:null,chat_id:GP1,message_id:501,text:'📋 P1\n\nTo do\n• Login page ⏳ Ali the reviewer'});
    assert.notEqual(calls[1]!.id,calls[0]!.id);
    assert.equal(await state(GP1),'shown');

    // Telegram no longer has the message: the service sent a new one, which storage follows; unpinned shows as such.
    answer={state:'done',message_id:777,pinned:false};
    await add('new',{title:'Write the docs',scope:P1,group:GP1});
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls[2]!.message_id,(await row(GP1)).message_id,await state(GP1)],[501,777,'not_pinned']);

    // An answer that never came from the service changes nothing and asks again with the same id.
    answer=Error('runtime unavailable');
    await add('more',{title:'Ship it',scope:P1,group:GP1});
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(calls[3]!.id,calls[4]!.id);
    // Telegram refused: the list says why, and it is asked again only later, under a new id.
    answer={state:'failed',error_code:'no_permission'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([await state(GP1),(await row(GP1)).failed],['no_permission',1]);
    assert.equal(await s.taskStatus.show(),0);
    await due(GP1);
    answer={state:'failed',error_code:'telegram_refused'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([await state(GP1),(await row(GP1)).failed,calls.at(-1)!.id===calls.at(-2)!.id],['refused',2,false]);
    // A new message whose answer never came from Telegram is never sent again by itself.
    await due(GP1);
    answer={state:'ambiguous'};
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(await state(GP1),'unconfirmed');
    await due(GP1);
    assert.equal(await s.taskStatus.show(),0);
    // Turning the switch starts over; turning it to what it already is changes nothing.
    const asked=calls.length;
    await s.taskStatus.set(owner,{group:GP1,on:true});
    answer={state:'done',message_id:777};
    assert.equal(await s.taskStatus.show(),1);
    // An edit pins nothing again: the message stays as Telegram last left it.
    assert.deepEqual([await state(GP1),calls.length],['not_pinned',asked+1]);
    const before=(await row(GP1)).seq;
    await s.taskStatus.set(owner,{group:GP1,on:true});
    assert.equal((await row(GP1)).seq,before);

    // Off: the message is removed, and the group's row with it.
    assert.equal((await s.taskStatus.set(owner,{group:GP1,on:false})).groups.find(item=>item.id===GP1)?.state,'off');
    answer={state:'done'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual({...calls.at(-1),id:null},{id:null,chat_id:GP1,message_id:777,remove:true});
    assert.equal(await row(GP1),undefined);
    assert.equal(await s.taskStatus.show(),0);

    // A group that leaves its project loses its message too.
    await s.taskStatus.set(owner,{group:GP2,on:true});
    answer={state:'done',message_id:900,pinned:true};
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(calls.at(-1)!.text,'📋 P1\n\nTo do\n• Another group\'s task');
    await db.query(`UPDATE project_assignments SET mode='none',project_id=NULL WHERE space_id=$1`,[GP2]);
    answer={state:'done'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls.at(-1)!.remove,calls.at(-1)!.message_id,await row(GP2)],[true,900,undefined]);
  } finally {restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});}
});
