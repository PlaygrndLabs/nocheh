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
import {boardLink,boardStart,readBoardStart} from '../src/board-link.js';
import {STATUS_TASKS,TaskStatusRepository,statusMessage,statusText} from '../src/stores/task-status.js';
import {fixtureServices} from './fixture-agent.js';
import {ALI,GP1,GP1_TOPIC,GP2,GP3,GP4,GP_GROUP_IDS,NG_GROUP_IDS,OWNER,P1,P2,fixtureChats,fixtureDirectory,memberAppMembers,seedAssignee,seedChats,seedGroups,
  seedMembers} from './fixture-groups.js';

const served=[...GP_GROUP_IDS,...NG_GROUP_IDS],owner:Reader={admin:true,scope:null};
const stages=[{id:'todo',name:'To do'},{id:'doing',name:'In progress'},{id:'review',name:'Review'}];
const priorities=[0,1,2,3,4].map(level=>({level,name:['No priority','Low','Medium','High','Urgent'][level]!}));
const task=(title:string,status:string,more:Record<string,unknown>={})=>({title,status,priority:0,assignees:[],assignees_other:0,blocked_by:[],...more});

const words={blocked:'blocked by',none:'No open tasks.',backlog:'Backlog'};

// ADR-0409: bold headings, one line per task with a second line for who it waits on, its priority and what blocks it.
test('a status message lists open tasks by stage with who they wait on, a high priority and what blocks them, with no sign but its bullets',()=>{
  assert.equal(statusText('Studio launch',{stages,priorities,tasks:[],more:false},words),'Studio launch\n\nNo open tasks.');
  const view={stages,priorities,more:false,handles:{Ali:'ali_fixture',Omid:'omid_fixture'},tasks:[
    task('Payment API','doing',{priority:4,blocked_by:[{title:'Sign the contract',state:'open'},{title:'Closed one',state:'done'}]}),
    task('Login page','review',{assignees:[{name:'Ali'},{name:'Sara'},{name:'Mira'},{name:'Omid'}],assignees_other:2,priority:3}),
    task('Write the docs','doing',{assignees:[],assignees_other:1,priority:2}),
    task('A stage that is gone','archived-stage')]};
  const lines=(login:string)=>['Studio launch','','In progress','• Payment API','   Urgent · blocked by Sign the contract','• Write the docs','   +1','','Review','• Login page',login].join('\n');
  // A reply names people in plain words; the message that is edited in place mentions those Telegram gave a username.
  assert.equal(statusText(' Studio\n launch ',view,words),lines('   Ali, Sara, Mira, +3 · High'));
  const made=statusMessage(' Studio\n launch ',view,words,true);
  assert.equal(made.text,lines('   @ali_fixture, Sara, Mira, +3 · High'));
  assert.deepEqual(made.entities.map(item=>[item.type,made.text.slice(item.offset,item.offset+item.length)]),[['bold','Studio launch'],['bold','In progress'],['bold','Review']]);
  assert.deepEqual(statusMessage('Studio launch',{stages,priorities,tasks:[],more:false},words,true).entities,[{type:'bold',offset:0,length:13}]);
  // Offsets count UTF-16 units, as Telegram does: a sign outside the basic plane counts two.
  const wide=statusMessage('Studio 🚀',{stages,priorities,tasks:[task('One','todo')],more:false},words);
  assert.deepEqual(wide.entities,[{type:'bold',offset:0,length:9},{type:'bold',offset:11,length:5}]);
  // The owner's words are the owner's: without one for "blocked by", the blockers stand alone.
  assert.ok(statusText('P',{...view,tasks:view.tasks.slice(0,1)},{blocked:'',none:'',backlog:''}).endsWith('   Urgent · Sign the contract'));
  // Past the cap, and past Telegram's length, the last line counts the rest; '+' after it says there are more still.
  const many=Array.from({length:STATUS_TASKS+5},(_,index)=>task('Task '+index,'todo'));
  const capped=statusText('P',{stages,priorities,tasks:many,more:false},words).split('\n');
  assert.deepEqual([capped.length,capped.at(-1)],[3+STATUS_TASKS+2,'+5']);
  assert.equal(statusText('P',{stages,priorities,tasks:many,more:true},words).split('\n').at(-1),'+5+');
  const long=statusText('P',{stages,priorities,more:false,tasks:Array.from({length:STATUS_TASKS},(_,index)=>
    task('T'.repeat(200)+index,'todo',{assignees:[{name:'N'.repeat(60)},{name:'M'.repeat(60)},{name:'O'.repeat(60)}],blocked_by:[{title:'B'.repeat(60),state:'open'},{title:'C'.repeat(60),state:'open'}]}))},words);
  assert.ok(long.length<=4000&&/\n\+\d+$/.test(long),'a long list stays under Telegram\'s length');
  assert.ok(long.includes('• '+'T'.repeat(79)+'…\n   '+'N'.repeat(39)+'…'),'long titles and names are cut');
  // ADR-0410: the backlog is only counted, in the last line, under the owner's word for it; a list whose open tasks are
  // all in the backlog does not say that nothing is open.
  assert.equal(statusText('P',{stages,priorities,tasks:[task('One','todo')],more:false,backlog:12},words),'P\n\nTo do\n• One\n\nBacklog: 12');
  assert.equal(statusText('P',{stages,priorities,tasks:[],more:false,backlog:3},words),'P\n\nBacklog: 3');
  assert.equal(statusText('P',{stages,priorities,tasks:many,more:false,backlog:2},words).split('\n').slice(-3).join('|'),'+5||Backlog: 2');
  assert.equal(statusText('P',{stages,priorities,tasks:[],more:false,backlog:0},words),'P\n\nNo open tasks.');
});

test('the "Open board" link names a tab and a project in one short value that reads back, and nothing else reads as one',()=>{
  const project='0123456789abcdef'.repeat(4),packed=Buffer.from(project,'hex').toString('base64url');
  assert.equal(boardStart({tab:'board',project}),'b'+packed);
  assert.equal(boardStart({tab:'tasks',project}),'t'+packed);
  assert.equal(packed.length,43,'well inside what a Telegram link carries');
  assert.equal(boardLink('synthetic_fixture_bot',{tab:'board',project}),'https://t.me/synthetic_fixture_bot?startapp=b'+packed);
  assert.deepEqual(readBoardStart('b'+packed),{tab:'board',project});
  assert.deepEqual(readBoardStart('t'+packed),{tab:'tasks',project});
  for(const project of ['0'.repeat(64),'f'.repeat(64)])assert.deepEqual(readBoardStart(boardStart({tab:'tasks',project})),{tab:'tasks',project});
  // The last character of 43 holds two spare bits: only the spelling Nocheh writes is read.
  for(const bad of [undefined,null,7,'','b','x'+packed,'b'+packed+'A','b'+packed.slice(1),'b'+packed.slice(0,42)+'*','b'+packed.slice(0,42)+'B',' b'+packed,project])
    assert.equal(readBoardStart(bad),null,String(bad));
  assert.throws(()=>boardStart({tab:'board',project:'personal'}),/invalid_board_project/);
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
  // What the Telegram service says of its bot; null while it cannot be reached.
  let identity:Record<string,unknown>|null={state:'connected',bot_id:'123456',username:'synthetic_fixture_bot',first_name:'Synthetic',main_app:false};
  const runtime=async(operation:string,input:unknown)=>{
      if(operation==='telegram.identity') {if(!identity)throw Error('telegram unavailable');return identity;}
      assert.equal(operation,'telegram.pinned_status');
      calls.push(JSON.parse(JSON.stringify(input)));
      if(answer instanceof Error)throw answer;
      return answer;
    };
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-status-token'),policy:()=>policy,
    runtime:runtime as never,telegram:runtime as never,memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const row=async(group:string)=>(await db.query('SELECT wanted,message_id::int AS message_id,pinned,problem,seq,failed FROM task_status_messages WHERE group_id=$1',[group])).rows[0];
  const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:key+':'+name,...body});
  const state=async(group:string)=>(await s.taskStatus.list(owner,{scope:P1})).groups.find(item=>item.id===group)?.state;
  const due=(group:string)=>db.query(`UPDATE task_status_messages SET asked_at=now()-interval '7 hours' WHERE group_id=$1`,[group]);
  try {
    await seedChats(db,fixtureChats(served));await seedMembers(db,memberAppMembers());await seedGroups(db);
    await db.query('DELETE FROM task_status_messages');await db.query('DELETE FROM owner_tasks');await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const ali=await seedAssignee(db,'Ali the reviewer',ALI,'Ali T',[GP1]);
    await db.query(`UPDATE chat_accounts SET username='ali_fixture' WHERE external_id=$1`,[ALI]);
    const api=await add('api',{title:'Payment API',scope:P1,group:GP1,priority:4});
    const login=await add('login',{title:'Login page',scope:P1,group:GP1_TOPIC,tracks_topic:true,assignees:[ali]});
    await add('elsewhere',{title:'Another group\'s task',scope:P1,group:GP2});
    await add('errand',{title:'Personal errand'});
    // ADR-0403: a group with tasks of its own is shown those; one with none is shown its project's open tasks, since an
    // empty list would read as "all done" while the project has work open.
    const titles=async(group:string)=>(await s.tasks.seenIn(P1,group)).tasks.map(task=>task.title as string);
    assert.deepEqual(await titles(GP2),['Another group\'s task']);
    const whole=await titles(GP3);
    assert.ok(whole.includes('Login page')&&whole.includes('Another group\'s task')&&!whole.includes('Personal errand'),whole.join());

    // ADR-0410: an open task nothing happened to for longer than the owner's days is in the backlog, which a group's
    // list only counts. The highest priority, a day that is near and a subtask that changed keep a task current.
    const parts=async(group:string)=>{const view=await s.tasks.seenIn(P1,group);return [view.tasks.map(task=>task.title as string).sort(),view.backlog];};
    const quiet=(title:string,days=31)=>db.query(`UPDATE owner_tasks SET updated_at=now()-make_interval(days=>$2::int) WHERE title=$1`,[title,days]);
    const old=await add('old',{title:'Old idea',scope:P1,group:GP1}),dated=await add('dated',{title:'Dated work',scope:P1,group:GP1,due_on:new Date(Date.now()+5*86400000).toISOString().slice(0,10)});
    const parent=await add('parent',{title:'Parent work',scope:P1,group:GP1});
    await add('part',{title:'A fresh part',scope:P1,group:GP1,parent:parent.id});
    assert.deepEqual(await parts(GP1),[['Dated work','Login page','Old idea','Parent work','Payment API'],0]);
    for(const title of ['Payment API','Login page','Old idea','Dated work','Parent work','Another group\'s task','Personal errand'])await quiet(title);
    assert.deepEqual(await parts(GP1),[['Dated work','Parent work','Payment API'],2],'urgent, due soon and a changed subtask stay');
    // A group whose own tasks are all in the backlog is not shown the project's list in their place.
    assert.deepEqual(await parts(GP2),[[],1]);
    assert.deepEqual(await parts(GP3),[['Dated work','Parent work','Payment API'],3]);
    const listed410=async(query:Record<string,string>)=>{const page=await s.tasks.list(owner,{parent:'top',...query});return [page.tasks.map((task:any)=>task.title as string).sort(),page.counts.open,page.counts.backlog];};
    assert.deepEqual(await listed410({scope:P1,focus:'backlog'}),[['Another group\'s task','Login page','Old idea'],3,3]);
    assert.deepEqual(await listed410({scope:P1,focus:'current'}),[['Dated work','Parent work','Payment API'],3,3]);
    assert.equal((await listed410({scope:P1}))[0].length,6,'without the filter a list holds both');
    // A personal task is never in a backlog, however long it was left alone.
    assert.deepEqual(await listed410({scope:'personal',focus:'backlog'}),[[],1,0]);
    assert.equal((await s.tasks.list(owner,{scope:P1})).scopes.find((item:any)=>item.id===P1).open,4,'a list\'s open count counts its current tasks, subtasks too');
    await assert.rejects(s.tasks.list(owner,{focus:'old'}),{code:'invalid_task_filter'});
    // Anything that happens to a task brings it back; a comment counts.
    await s.tasks.comment(owner,old.id,{operation_id:key+':old-note',text:'Still wanted'});
    assert.deepEqual((await parts(GP1))[1],1);
    // The owner sets the days; with 0 nothing is ever in the backlog.
    await quiet('Old idea',10);
    await db.query(`UPDATE owner_task_settings SET settings='{"current_days":7}'::jsonb`);
    assert.deepEqual(await parts(GP1),[['Dated work','Parent work','Payment API'],2]);
    await db.query(`UPDATE owner_task_settings SET settings='{"current_days":0}'::jsonb`);
    assert.deepEqual((await parts(GP1))[1],0);
    await db.query(`UPDATE owner_task_settings SET settings='{}'::jsonb`);
    for(const id of [old.id,dated.id,parent.id])await db.query('DELETE FROM owner_tasks WHERE id=$1 OR parent_id=$1',[id]);
    await db.query('UPDATE owner_tasks SET updated_at=now()');

    // Nothing is sent until the owner turns it on for a group: the list names the project's groups, all off.
    assert.equal(await s.taskStatus.show(),0);
    const listed=(await s.taskStatus.list(owner,{scope:P1})).groups;
    assert.ok(listed.some(item=>item.id===GP1&&item.name==='GP1'&&!item.on&&item.state==='off'));
    assert.ok(!listed.some(item=>item.id===GP4||item.id===GP1_TOPIC),'only the project\'s own groups, never a topic');
    assert.deepEqual((await s.taskStatus.list(owner,{scope:P2})).groups,[]);
    await assert.rejects(s.taskStatus.list({admin:false,scope:GP1} as any,{scope:P1}),{status:403});
    await assert.rejects(s.taskStatus.list(owner,{scope:'personal'}),{code:'invalid_task_scope'});
    // One group's own page asks by the group: that group alone, and nothing for a group of no project or a topic.
    assert.deepEqual((await s.taskStatus.list(owner,{group:GP1})).groups.map(item=>[item.id,item.on]),[[GP1,false]]);
    for(const group of [GP4,GP1_TOPIC,'-1009999999999'])assert.deepEqual((await s.taskStatus.list(owner,{group})).groups,[]);
    await assert.rejects(s.taskStatus.list(owner,{group:''}),{code:'invalid_status_message'});
    for(const bad of [{group:GP1},{group:GP1,on:'yes'},{group:GP1,on:true,text:'mine'},{on:true},{group:GP1,on:true,button:true}])await assert.rejects(s.taskStatus.set(owner,bad),{code:'invalid_status_message'});
    // A group of no project and a topic take none.
    for(const group of [GP4,GP1_TOPIC,'-1009999999999'])await assert.rejects(s.taskStatus.set(owner,{group,on:true}),{code:'status_group_not_found'});
    assert.equal(calls.length,0);

    // On: one message, in the group itself, with the group's tasks and its topics' as the project's chats see them.
    assert.equal((await s.taskStatus.set(owner,{group:GP1,on:true})).groups.find(item=>item.id===GP1)?.state,'waiting');
    assert.equal(await s.taskStatus.show(),1);
    const text='P1\n\nTo do\n• Payment API\n   Urgent\n• Login page\n   @ali_fixture';
    const bold=[{type:'bold',offset:0,length:2},{type:'bold',offset:4,length:5}];
    assert.deepEqual({...calls[0],id:null},{id:null,chat_id:GP1,text,entities:bold});
    // ADR-0409: the message mentions the person Telegram gave a username; the view names them as the project's chats do.
    const seen=await s.tasks.seenIn(P1,GP1);
    assert.deepEqual([seen.handles,seen.tasks.find(task=>task.title==='Login page')?.assignees],[{'Ali the reviewer':'ali_fixture'},[{name:'Ali the reviewer'}]]);
    assert.match(calls[0]!.id,/^[a-f0-9]{64}$/);
    assert.deepEqual([await state(GP1),(await row(GP1)).message_id],['shown',501]);
    // Nothing changed: nothing is asked.
    assert.equal(await s.taskStatus.show(),0);

    // A task changes: the same message is edited in place, under a new id, and stays pinned.
    answer={state:'done',message_id:501};
    await s.tasks.update(owner,api.id,{operation_id:key+':done',expected_revision:api.revision,state:'done'});
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual({...calls[1],id:null},{id:null,chat_id:GP1,message_id:501,text:'P1\n\nTo do\n• Login page\n   @ali_fixture',entities:bold});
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
    // ADR-0403: a message Nocheh could not pin is pinned later by itself. It asks Telegram again ten minutes after the
    // last ask, with the same message and text, and follows the answer.
    assert.equal(await s.taskStatus.show(),0,'not asked again at once');
    await db.query(`UPDATE task_status_messages SET asked_at=now()-interval '11 minutes' WHERE group_id=$1`,[GP1]);
    answer={state:'done',message_id:777,pinned:false};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls.at(-1)!.pin,calls.at(-1)!.same,calls.at(-1)!.message_id,typeof calls.at(-1)!.text,await state(GP1)],[true,true,777,'string','not_pinned'],
      'the text is unchanged, and the ask says so, so the service sends no edit with it (ADR-0407)');
    assert.equal(await s.taskStatus.show(),0);
    await db.query(`UPDATE task_status_messages SET asked_at=now()-interval '11 minutes' WHERE group_id=$1`,[GP1]);
    answer={state:'done',message_id:777,pinned:true};
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(await state(GP1),'shown');
    await db.query(`UPDATE task_status_messages SET asked_at=now()-interval '11 minutes' WHERE group_id=$1`,[GP1]);
    assert.equal(await s.taskStatus.show(),0,'a pinned message is left alone');

    // Off: the message is removed, and the group's row with it.
    assert.equal((await s.taskStatus.set(owner,{group:GP1,on:false})).groups.find(item=>item.id===GP1)?.state,'off');
    answer={state:'done'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual({...calls.at(-1),id:null},{id:null,chat_id:GP1,message_id:777,remove:true});
    assert.equal(await row(GP1),undefined);
    assert.equal(await s.taskStatus.show(),0);

    // ADR-0398, ADR-0402: the "Open board" button comes with the message, with no switch of its own. While Telegram has
    // not said which bot this is, the group waits: nothing is sent on a guess.
    const known=identity;identity=null;
    const unsure=new TaskStatusRepository(db,s.tasks,runtime as never);
    const turned=await unsure.set(owner,{group:GP1,on:true});
    assert.deepEqual([turned.app,turned.groups.find(item=>item.id===GP1)?.on,Object.keys(turned.groups[0]!).sort()],[null,true,['id','name','on','state']]);
    const sentBefore=calls.length;
    assert.equal(await unsure.show(),0);
    // A bot without a main Mini App: the message goes out without the button, and the list says the app is missing.
    identity=known;
    const plain=new TaskStatusRepository(db,s.tasks,runtime as never);
    answer={state:'done',message_id:810,pinned:true};
    assert.equal(await plain.show(),1);
    const open='P1\n\nTo do\n• Login page\n   @ali_fixture\n• Write the docs\n• Ship it';
    assert.deepEqual([calls.length,{...calls.at(-1),id:null}],[sentBefore+1,{id:null,chat_id:GP1,text:open,entities:bold}]);
    assert.equal((await plain.list(owner,{scope:P1})).app,false);
    // The owner sets the app in BotFather: the same message is edited and now carries the button, which opens the Board.
    identity={...known,main_app:true};
    const packed=Buffer.from(P1,'hex').toString('base64url'),link='https://t.me/synthetic_fixture_bot?startapp=';
    const ready=new TaskStatusRepository(db,s.tasks,runtime as never);
    answer={state:'done',message_id:810};
    assert.equal(await ready.show(),1);
    assert.deepEqual({...calls.at(-1),id:null},{id:null,chat_id:GP1,message_id:810,text:open,entities:bold,button:{text:'Open board',url:link+'b'+packed}});
    assert.equal((await ready.list(owner,{scope:P1})).app,true);
    assert.equal(await ready.show(),0);
    // The owner's own label, cut to what a button shows.
    await db.query(`UPDATE owner_prompts SET texts=texts||jsonb_build_object('tasks.group_texts',$1::text)`,['board: '+'تابلو '.repeat(10)]);
    assert.equal(await ready.show(),1);
    assert.deepEqual([[...calls.at(-1)!.button.text].length<=40,calls.at(-1)!.button.text.startsWith('تابلو تابلو'),calls.at(-1)!.button.text===calls.at(-1)!.button.text.trim()],[true,true,true]);
    await db.query(`UPDATE owner_prompts SET texts=texts-'tasks.group_texts'`);
    assert.equal(await ready.show(),1);
    assert.equal(calls.at(-1)!.button.text,'Open board');
    // The button opens the Board whether or not the group has a tracked topic: the Board shows either.
    await s.tasks.update(owner,login.id,{operation_id:key+':login-done',expected_revision:login.revision,state:'done'});
    assert.equal(await ready.show(),1);
    assert.deepEqual([calls.at(-1)!.text,calls.at(-1)!.button.url],['P1\n\nTo do\n• Write the docs\n• Ship it',link+'b'+packed]);
    const unchanged=(await row(GP1)).seq;
    await ready.set(owner,{group:GP1,on:true});
    assert.equal((await row(GP1)).seq,unchanged,'the same choice again changes nothing');
    // The message off: it is removed, button and all, and the row goes.
    await ready.set(owner,{group:GP1,on:false});
    answer={state:'done'};
    assert.equal(await ready.show(),1);
    assert.deepEqual({...calls.at(-1),id:null},{id:null,chat_id:GP1,message_id:810,remove:true});
    assert.deepEqual([await row(GP1),await ready.show()],[undefined,0]);
    await ready.set(owner,{group:GP1,on:true});
    answer={state:'done',message_id:820,pinned:true};
    assert.equal(await ready.show(),1);
    assert.deepEqual([calls.at(-1)!.message_id,calls.at(-1)!.button.url],[undefined,link+'b'+packed]);
    // The bot loses its main Mini App: the button goes from the message.
    identity={...known,main_app:false};
    const gone=new TaskStatusRepository(db,s.tasks,runtime as never);
    answer={state:'done',message_id:820};
    assert.equal(await gone.show(),1);
    assert.deepEqual([calls.at(-1)!.message_id,calls.at(-1)!.button],[820,undefined]);
    await gone.set(owner,{group:GP1,on:false});
    answer={state:'done'};
    assert.equal(await gone.show(),1);
    assert.equal(await row(GP1),undefined);

    // A group that leaves its project loses its message too.
    await s.taskStatus.set(owner,{group:GP2,on:true});
    answer={state:'done',message_id:900,pinned:true};
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(calls.at(-1)!.text,'P1\n\nTo do\n• Another group\'s task');
    await db.query(`UPDATE project_assignments SET mode='none',project_id=NULL WHERE space_id=$1`,[GP2]);
    answer={state:'done'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls.at(-1)!.remove,calls.at(-1)!.message_id,await row(GP2)],[true,900,undefined]);
  } finally {restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});}
});
