import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
import {STATUS_TASKS,TaskStatusRepository,linkLabel,statusArticle,statusText,type RichBlock,type RichText} from '../src/stores/task-status.js';
import {fixtureServices} from './fixture-agent.js';
import {ALI,GP1,GP1_TOPIC,GP2,GP3,GP4,GP_GROUP_IDS,NG_GROUP_IDS,OWNER,P1,P2,fixtureChats,fixtureDirectory,memberAppMembers,seedAssignee,seedChats,seedGroups,
  seedMembers} from './fixture-groups.js';

const served=[...GP_GROUP_IDS,...NG_GROUP_IDS],owner:Reader={admin:true,scope:null};
const stages=[{id:'todo',name:'To do'},{id:'doing',name:'In progress'},{id:'review',name:'Review'}];
const priorities=[0,1,2,3,4].map(level=>({level,name:['No priority','Low','Medium','High','Urgent'][level]!}));
const task=(title:string,status:string,more:Record<string,unknown>={})=>({title,status,priority:0,assignees:[],assignees_other:0,blocked_by:[],...more});

const words={blocked:'blocked by',none:'No open tasks.',backlog:'Backlog',open:'open',turn:'{name}’s turn',nobody:'Not assigned',with:'with',
  done:'Done in the last 7 days'};
const none={blocked:'',none:'',backlog:'',open:'',turn:'',nobody:'',with:'',done:''};

/** A rich message as lines, to read in a test: "#" before a heading, "•" before an item, "▸" before folded details, "~"
 * before a footer, and *bold*, _italic_, `code` and [link](address) inside. */
const flat=(text:RichText):string=>{
  if(typeof text==='string')return text;
  if(Array.isArray(text))return text.map(flat).join('');
  if(text.type==='mention')return text.text;
  if(text.type==='url')return '['+text.text+']('+text.url+')';
  const mark={bold:'*',italic:'_',code:'`'}[text.type];
  return mark+flat(text.text)+mark;
};
const lines=(blocks:readonly RichBlock[],indent=''):string[]=>blocks.flatMap(block=>{
  if(block.type==='heading')return [indent+'#'.repeat(block.size)+' '+flat(block.text)];
  if(block.type==='list')return block.items.flatMap(item=>lines(item.blocks).map(line=>indent+'• '+line));
  if(block.type==='details')return [indent+'▸ '+flat(block.summary),...lines(block.blocks,indent+'  ')];
  return [indent+(block.type==='footer'?'~ ':'')+flat(block.text)];
});
const read=(article:{blocks:readonly RichBlock[]})=>lines(article.blocks).join('\n');
const count=(blocks:readonly RichBlock[]):number=>blocks.reduce((sum,block)=>sum+1+(block.type==='list'?block.items.reduce((items,item)=>items+1+count(item.blocks),0)
  :block.type==='details'?count(block.blocks):0),0);

// ADR-0399, ADR-0409: the reply to /status is plain text by stage, people by name, one line per task with a second line for
// who it waits on, its priority and what blocks it.
test('the reply to /status lists open tasks by stage with who they wait on, a high priority and what blocks them, with no sign but its bullets',()=>{
  assert.equal(statusText('Studio launch',{stages,priorities,tasks:[],more:false},words),'Studio launch\n\nNo open tasks.');
  const view={stages,priorities,more:false,handles:{Ali:'ali_fixture',Omid:'omid_fixture'},tasks:[
    task('Payment API','doing',{priority:4,blocked_by:[{title:'Sign the contract',state:'open'},{title:'Closed one',state:'done'}]}),
    task('Login page','review',{assignees:[{name:'Ali'},{name:'Sara'},{name:'Mira'},{name:'Omid'}],assignees_other:2,priority:3}),
    task('Write the docs','doing',{assignees:[],assignees_other:1,priority:2}),
    task('A stage that is gone','archived-stage')]};
  // A reply is a new message, so it names people in plain words and mentions nobody.
  assert.equal(statusText(' Studio\n launch ',view,words),['Studio launch','','In progress','• Payment API','   Urgent · blocked by Sign the contract','• Write the docs','   +1','',
    'Review','• Login page','   Ali, Sara, Mira, +3 · High'].join('\n'));
  // The owner's words are the owner's: without one for "blocked by", the blockers stand alone.
  assert.ok(statusText('P',{...view,tasks:view.tasks.slice(0,1)},none).endsWith('   Urgent · Sign the contract'));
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

// ADR-0449: the pinned list is a rich message grouped by whose turn it is, priority first, done tasks folded.
const article={stages,priorities,more:false,backlog:2,handles:{Ali:'ali_fixture',Omid:'omid_fixture'},tasks:[
  task('Payment API','doing',{priority:4,assignees:[{name:'Ali'}],blocked_by:[{title:'Sign the contract',state:'open'},{title:'Closed one',state:'done'}]}),
  task('Login page, see https://www.example.test/studio/pull/48.','review',{assignees:[{name:'Ali'},{name:'Sara'}],assignees_other:1,priority:3}),
  task('Write the docs','todo',{assignees:[{name:'Sara'}]}),
  task('Pick a font','todo'),
  task('Old helper','todo',{assignees_other:1})],
  done:[task('Set up the repo','done'),task('Draw the logo','done')]};
test('the pinned list groups open tasks by whose turn it is, priority first, links that show themselves, and folds what was done lately',()=>{
  const made=statusArticle(' Studio\n launch ',article,words);
  assert.equal(read(made),['## Studio launch','_5 open_',
    '### @ali_fixture’s turn · 2','• `Urgent` Payment API _· In progress · blocked by Sign the contract_',
    '• `High` Login page, see [example.test/studio/pull/48](https://www.example.test/studio/pull/48). _· Review · with Sara, +1_',
    '### Sara’s turn · 2','• `High` Login page, see [example.test/studio/pull/48](https://www.example.test/studio/pull/48). _· Review · with @ali_fixture, +1_',
    '• Write the docs','### Not assigned · 2','• Pick a font','• Old helper _· +1_',
    '▸ *Done in the last 7 days · 2*','  • Set up the repo','  • Draw the logo','~ Backlog: 2'].join('\n'));
  // The Telegram service checks the same message (services/telegram/test_status_message.py).
  assert.deepEqual(made,JSON.parse(readFileSync(new URL('../../test/fixtures/status-article.json',import.meta.url),'utf8')));
  // The owner's words: a turn without {name} follows the name, and words left empty leave their place out.
  assert.equal(read(statusArticle('P',{...article,tasks:article.tasks.slice(1,2),done:[],backlog:0},{...none,turn:'to do'})).split('\n').slice(0,4).join('|'),
    '## P|_1_|### @ali_fixture to do · 1|• `High` Login page, see [example.test/studio/pull/48](https://www.example.test/studio/pull/48). _· Review · Sara, +1_');
  // More done than it read: the count says so.
  assert.ok(read(statusArticle('P',{...article,doneMore:true},words)).includes('▸ *Done in the last 7 days · 2+*'));
  // Nothing open, or only a backlog.
  assert.equal(read(statusArticle('P',{stages,priorities,tasks:[],more:false},words)),'## P\nNo open tasks.');
  assert.equal(read(statusArticle('P',{stages,priorities,tasks:[],more:false,backlog:3},words)),'## P\n~ Backlog: 3');
  // Past the cap the last line counts the rest, '+' after it when there are more still; and the message stays inside
  // what Telegram takes, however many people a task waits on.
  const many=Array.from({length:STATUS_TASKS+5},(_,index)=>task('Task '+index,'todo'));
  assert.deepEqual(read(statusArticle('P',{stages,priorities,tasks:many,more:true},words)).split('\n').filter(line=>!line.startsWith('• ')),
    ['## P','_35+ open_','### Not assigned · '+STATUS_TASKS,'+5+']);
  const crowded=statusArticle('P',{stages,priorities,more:false,tasks:Array.from({length:STATUS_TASKS},(_,index)=>
    task('T'.repeat(300)+index,'todo',{assignees:Array.from({length:20},(_,person)=>({name:'Person '+person}))}))},words);
  assert.ok(count(crowded.blocks)<=400&&/\n\+\d+$/.test(read(crowded)),'a crowded list counts the rest');
  assert.ok(JSON.stringify(crowded).length<40000);
  // A title shows 200 characters at most, cut between its links and never inside one.
  const cut=read(statusArticle('P',{stages,priorities,more:false,tasks:[task('W'.repeat(190)+' https://example.test/a/b/c and more','todo')]},words)).split('\n')[3]!;
  assert.equal(cut,'• '+'W'.repeat(190)+' …');
});

test('a link in the pinned list shows its own address, shortened in the middle at most',()=>{
  // The same examples the Telegram service checks a link by (services/telegram/test_status_message.py): a long address
  // keeps its host and the last two parts of its path, or its start alone when nothing lies between them.
  const examples=JSON.parse(readFileSync(new URL('../../test/fixtures/link-labels.json',import.meta.url),'utf8')) as [string,string][];
  assert.ok(examples.length>=10);
  for(const [url,label] of examples)assert.equal(linkLabel(url),label,url);
  assert.ok(examples.some(([,label])=>label.includes('/…/')),'one keeps its host and the end of its path');
  assert.ok(examples.some(([,label])=>label.endsWith('…')&&[...label].length===40),'one keeps its start alone');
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
    assert.equal((await s.tasks.list(owner,{scope:P1})).scopes.find((item:any)=>item.id===P1).open,3,'a list\'s open count is the page\'s own: its current tasks, without their subtasks');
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

    // ADR-0497: the owner closes the work that nobody mentioned for a long time at once, and takes it back at once.
    const wishes=await Promise.all([['Old wish',{status:'doing'}],['Old wish of a topic',{group:GP1_TOPIC}],['Urgent wish',{priority:4}],['Newer wish',{}],['Wish elsewhere',{group:GP2}],
      ['Wish with a day ahead',{due_on:new Date(Date.now()+200*86400000).toISOString().slice(0,10)}],['Wish that repeats',{due_on:'2020-01-01',repeat:{every:1,unit:'week',from:'due'}}],
      ['Wish with a reminder',{reminders:[new Date(Date.now()+86400000).toISOString()]}],['Wish with parts',{}],['Wish that holds up work',{}]]
      .map(async([title,body])=>[title as string,await add('wish '+title,{title,scope:P1,group:GP1,...body as object})] as const)),wish=new Map(wishes);
    await add('wish old part',{title:'Old part',scope:P1,group:GP1,parent:wish.get('Wish with parts')!.id});await add('wish fresh part',{title:'Fresh part',scope:P1,group:GP1,parent:wish.get('Wish with parts')!.id});
    await add('wish fresh work',{title:'Fresh work',scope:P1,group:GP1,blocked_by:[wish.get('Wish that holds up work')!.id]});
    await quiet('Newer wish',59);for(const title of [...wish.keys(),'Old part','Login page','Personal errand'])if(title!=='Newer wish')await quiet(title,61);
    await db.query(`UPDATE owner_tasks SET created_at=now()-interval '100 days',project_since=now()-interval '100 days' WHERE title=ANY($1)`,[[...wish.keys()]]);
    const touched=async()=>(await db.query(`SELECT title,updated_at::text FROM owner_tasks ORDER BY title`)).rows,were=await touched();
    const inGroup={scope:P1,group:GP1,days:'60'},closed=()=>db.query(`SELECT title,status_id,abs(extract(epoch FROM done_at-updated_at))<1 AS dated FROM owner_tasks WHERE state<>'open' ORDER BY title`);
    const oldWork=await s.tasks.oldWork(owner,inGroup);
    assert.deepEqual([oldWork.tasks,oldWork.last],[3,null]);assert.equal(oldWork.left,(await db.query(`SELECT count(*)::int AS n FROM owner_tasks WHERE group_id=ANY($1)`,[[GP1,GP1_TOPIC]])).rows[0].n-3);
    assert.equal((await s.tasks.oldWork(owner,{scope:P1,days:'60'})).tasks,4,'a whole project');assert.equal((await s.tasks.oldWork(owner,{days:'60'})).tasks,4,'every project, and never a personal task');
    const close={operation_id:key+':close',scope:P1,group:GP1,days:60};
    assert.deepEqual(await s.tasks.closeOld(owner,close),{closed:3});assert.deepEqual(await s.tasks.closeOld(owner,close),{closed:3},'the same request closes them once');
    // Each is closed as of when it was last mentioned, so it is no news to the group's list or to auto update, and its history says why.
    assert.deepEqual((await closed()).rows,['Old wish','Old wish of a topic','Urgent wish'].map(title=>({title,status_id:'dropped',dated:true})));assert.deepEqual(await touched(),were);
    assert.ok(!(await s.tasks.autoView(P1,GP1))!.tasks.some(task=>task.title==='Old wish'));
    const story=async()=>(await s.tasks.get(owner,wish.get('Old wish')!.id)).activity.map((entry:any)=>[entry.actor.kind,entry.changes.state?.to,entry.why]);
    assert.deepEqual((await story())[0],['owner','dropped','Nobody mentioned it for 60 days.']);
    const done=await s.tasks.get(owner,wish.get('Urgent wish')!.id);await s.tasks.update(owner,done.id,{operation_id:key+':was done',expected_revision:done.revision,state:'done'});
    const {last}=await s.tasks.oldWork(owner,{scope:P1,days:'60'});assert.deepEqual([last?.closing,last?.tasks],[close.operation_id,2]);
    assert.equal((await s.tasks.oldWork(owner,{scope:P1,group:GP2,days:'60'})).last,null);
    const back={operation_id:key+':back',closing:close.operation_id};
    assert.deepEqual(await s.tasks.reopenOld(owner,back),{reopened:2,changed:1},'what the owner closed otherwise since stays');assert.deepEqual(await s.tasks.reopenOld(owner,back),{reopened:0,changed:1});
    assert.deepEqual((await closed()).rows.map(row=>[row.title,row.status_id]),[['Urgent wish','done']]);
    assert.deepEqual((await touched()).filter(row=>row.title!=='Urgent wish'),were.filter(row=>row.title!=='Urgent wish'));
    assert.equal((await s.tasks.get(owner,wish.get('Old wish')!.id)).status,'doing');assert.deepEqual((await story())[0],['owner','open','The closing of old work was undone.']);
    assert.deepEqual(await s.tasks.closeOld(owner,{...close,operation_id:key+':close again'}),{closed:2});
    for(const [query,code] of [[{scope:'personal'},'invalid_task_scope'],[{scope:P1,days:'0'},'invalid_task_days'],[{scope:P1,days:'soon'},'invalid_task_days']] as const)await assert.rejects(s.tasks.oldWork(owner,{days:'60',...query}),{code});
    await assert.rejects(s.tasks.reopenOld(owner,{...back,closing:'none'}),{code:'task_closing_not_found'});await assert.rejects(s.tasks.closeOld({admin:false,scope:GP1} as any,close),{status:403});
    await db.query(`DELETE FROM owner_tasks WHERE title=ANY($1)`,[[...wish.keys(),'Old part','Fresh part','Fresh work']]);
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
    // ADR-0449: a rich message, the content as storage built it, read here as lines.
    const sentAs=(call:Record<string,any>)=>({...call,id:null,...(call.rich?{rich:read(call.rich)}:{})});
    assert.deepEqual(sentAs(calls[0]!),{id:null,chat_id:GP1,rich:'## P1\n_2 open_\n### @ali_fixture’s turn · 1\n• Login page\n### Not assigned · 1\n• `Urgent` Payment API'});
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
    // The task done today is folded under the list.
    assert.deepEqual(sentAs(calls[1]!),{id:null,chat_id:GP1,message_id:501,
      rich:'## P1\n_1 open_\n### @ali_fixture’s turn · 1\n• Login page\n▸ *Done in the last 7 days · 1*\n  • Payment API'});
    assert.notEqual(calls[1]!.id,calls[0]!.id);
    assert.equal(await state(GP1),'shown');
    assert.deepEqual((await s.tasks.seenIn(P1,GP1)).done.map(task=>task.title),['Payment API']);
    // A task done more than seven days ago is no longer folded under it.
    await db.query(`UPDATE owner_tasks SET done_at=now()-interval '8 days' WHERE id=$1`,[api.id]);
    assert.deepEqual((await s.tasks.seenIn(P1,GP1)).done,[]);
    await db.query(`UPDATE owner_tasks SET done_at=now() WHERE id=$1`,[api.id]);
    // A message sent as plain text before is named so: the service puts a rich one in its place if Telegram will not
    // turn it into one, and storage follows the message it names.
    await db.query(`UPDATE task_status_messages SET rich=false,shown='before' WHERE group_id=$1`,[GP1]);
    answer={state:'done',message_id:502,pinned:false};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls.at(-1)!.plain,calls.at(-1)!.message_id,(await row(GP1)).message_id,await state(GP1)],[true,501,502,'not_pinned']);
    await db.query(`UPDATE task_status_messages SET shown='before',pinned=true WHERE group_id=$1`,[GP1]);
    answer={state:'done',message_id:501};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls.at(-1)!.plain,calls.at(-1)!.message_id,(await row(GP1)).message_id],[undefined,502,501],'a rich message is edited, never replaced');

    // Telegram no longer has the message: the service sent a new one, which storage follows; unpinned shows as such.
    answer={state:'done',message_id:777,pinned:false};
    await add('new',{title:'Write the docs',scope:P1,group:GP1});
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls.at(-1)!.message_id,(await row(GP1)).message_id,await state(GP1)],[501,777,'not_pinned']);

    // An answer that never came from the service changes nothing and asks again with the same id.
    answer=Error('runtime unavailable');
    await add('more',{title:'Ship it',scope:P1,group:GP1});
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(calls.at(-2)!.id,calls.at(-1)!.id);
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
    assert.deepEqual([calls.at(-1)!.pin,calls.at(-1)!.same,calls.at(-1)!.message_id,typeof calls.at(-1)!.rich,await state(GP1)],[true,true,777,'object','not_pinned'],
      'the list is unchanged, and the ask says so, so the service sends no edit with it (ADR-0407)');
    assert.equal(await s.taskStatus.show(),0);
    await db.query(`UPDATE task_status_messages SET asked_at=now()-interval '11 minutes' WHERE group_id=$1`,[GP1]);
    answer={state:'done',message_id:777,pinned:true};
    assert.equal(await s.taskStatus.show(),1);
    assert.equal(await state(GP1),'shown');
    await db.query(`UPDATE task_status_messages SET asked_at=now()-interval '11 minutes' WHERE group_id=$1`,[GP1]);
    assert.equal(await s.taskStatus.show(),0,'a pinned message is left alone');

    // ADR-0489: while a rebuild scans a group's chat, the group's message stays as it is, and another group's goes on. It is
    // edited again once the scan is over, however it ended. A scan that only adds old work holds nothing.
    await s.taskStatus.set(owner,{group:GP2,on:true});
    assert.equal(await s.taskStatus.show(),1);
    const scan=digest(key+':scan'),extra:string[]=[];
    await db.query(`INSERT INTO task_scans(id,project_id,groups,until,next_at) VALUES($1,$2,$3,now(),'infinity')`,[scan,P1,[GP1]]);
    const edited=async(scanning:string,fresh=true)=>{
      const from=calls.length;
      await db.query('UPDATE task_scans SET state=$2,fresh=$3 WHERE id=$1',[scan,scanning,fresh]);
      for(const group of [GP1,GP2])extra.push((await add('extra-'+extra.length,{title:'More work',scope:P1,group})).id);
      await s.taskStatus.show();
      return calls.slice(from).map(call=>[GP1,GP2].indexOf(call.chat_id)+1).sort();
    };
    for(const over of ['done','stopped','failed'])assert.deepEqual([await edited('running'),await edited(over)],[[2],[1,2]],over);
    assert.deepEqual(await edited('running',false),[1,2]);
    await db.query('DELETE FROM owner_tasks WHERE id=ANY($1::text[])',[extra]);
    await s.taskStatus.set(owner,{group:GP2,on:false});
    assert.equal(await s.taskStatus.show(),2);
    await db.query('UPDATE task_scans SET fresh=true WHERE id=$1',[scan]);

    // Off: the message is removed, and the group's row with it, also while a rebuild scans.
    assert.equal((await s.taskStatus.set(owner,{group:GP1,on:false})).groups.find(item=>item.id===GP1)?.state,'off');
    answer={state:'done'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual({...calls.at(-1),id:null},{id:null,chat_id:GP1,message_id:777,remove:true});
    assert.equal(await row(GP1),undefined);
    assert.equal(await s.taskStatus.show(),0);
    await db.query('DELETE FROM task_scans WHERE id=$1',[scan]);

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
    const open='## P1\n_3 open_\n### @ali_fixture’s turn · 1\n• Login page\n### Not assigned · 2\n• Write the docs\n• Ship it\n▸ *Done in the last 7 days · 1*\n  • Payment API';
    assert.deepEqual([calls.length,sentAs(calls.at(-1)!)],[sentBefore+1,{id:null,chat_id:GP1,rich:open}]);
    assert.equal((await plain.list(owner,{scope:P1})).app,false);
    // The owner sets the app in BotFather: the same message is edited and now carries the button, which opens the Board.
    identity={...known,main_app:true};
    const packed=Buffer.from(P1,'hex').toString('base64url'),link='https://t.me/synthetic_fixture_bot?startapp=';
    const ready=new TaskStatusRepository(db,s.tasks,runtime as never);
    answer={state:'done',message_id:810};
    assert.equal(await ready.show(),1);
    assert.deepEqual(sentAs(calls.at(-1)!),{id:null,chat_id:GP1,message_id:810,rich:open,button:{text:'Open board',url:link+'b'+packed}});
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
    assert.deepEqual([read(calls.at(-1)!.rich),calls.at(-1)!.button.url],
      ['## P1\n_2 open_\n### Not assigned · 2\n• Write the docs\n• Ship it\n▸ *Done in the last 7 days · 2*\n  • Login page\n  • Payment API',link+'b'+packed]);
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
    assert.equal(read(calls.at(-1)!.rich),'## P1\n_1 open_\n### Not assigned · 1\n• Another group\'s task');
    await db.query(`UPDATE project_assignments SET mode='none',project_id=NULL WHERE space_id=$1`,[GP2]);
    answer={state:'done'};
    assert.equal(await s.taskStatus.show(),1);
    assert.deepEqual([calls.at(-1)!.remove,calls.at(-1)!.message_id,await row(GP2)],[true,900,undefined]);
  } finally {restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});}
});
