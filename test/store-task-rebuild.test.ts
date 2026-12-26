import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {HttpError} from '../src/http.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {ensureConnection} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {AUTO_TASKS,AUTO_TITLES} from '../src/stores/tasks.js';
import {fixtureServices} from './fixture-agent.js';
import {GP_GROUP_IDS,MEMBER_GP,NG_GROUP_IDS,OWNER,fixtureChats,memberAppMembers,seedChats,seedMembers,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null};
const change=(task:string,set:string[],values:Record<string,unknown>={})=>({task,set,title:'',stage:'',priority:0,waits_on:[],blocked_by:[],due:'',sure:true,why:'The message says so.',...values});

// ADR-0473: a rebuild reads the last week's messages one by one, and the older ones in its scan. ADR-0472: what both write is
// dated by the messages it comes from, and a read still knows work that was finished in the month before its message.
test('a rebuild scans what is older than a week and dates work by its messages, and finished work stays known for a month',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-rebuild-')),key='task-rebuild:'+Date.now();
  // A group of its own, in a project of its own: the archive keeps every message a test writes.
  const A_TG='-100'+Number(String(Date.now()).slice(-9)),A=chatIdFor('telegram',A_TG),project=digest(key+':project');
  const served=[...GP_GROUP_IDS,...NG_GROUP_IDS,A_TG],base=fixtureChats(served);
  const fixture:FixtureChats={...base,chats:[...base.chats,{id:A,app:'telegram',kind:'group',parent_id:null,topic_key:null,state:'active',title:'Shop team',is_forum:false,account_id:null,app_type:'supergroup'}],
    ids:[...base.ids,{app:'telegram',external_id:A_TG,chat_id:A,state:'current'}]};
  const restoreChats=installChatsForTest(chatDirectory(fixture)),restoreMembers=installMembersForTest(memberAppMembers());
  // The questions about one message, about a window of messages, and about the tasks that are open after those (ADR-0498).
  const asked:Record<string,any>[]=[],scanned:Record<string,any>[]=[],looked:Record<string,any>[]=[],turns:string[]=[],limits=new Set<string>();
  let answer:(question:any)=>unknown[]=()=>[],scanAnswer:(question:any)=>unknown[]=()=>[],lookAnswer:(question:any)=>unknown[]=()=>[];
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-rebuild-token'),policy:()=>({enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served}),
    runtime:async(operation,input:any,limit)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.notice'||operation==='telegram.approval')return {state:'done'};
      assert.equal(operation,'tasks.read');limits.add((input.mode??'read')+' '+limit);
      const question=JSON.parse(JSON.stringify(input.question)),[list,answers]=input.mode==='look'?[looked,lookAnswer]:input.mode==='scan'?[scanned,scanAnswer]:[asked,answer];
      list.push(question);turns.push(input.mode??'read');
      const changes=answers(question);
      // An answer to a look comes with what each of the five said of its tasks: here one that says it all and one that says nothing.
      return {changes,...(input.mode==='look'?{heard:[Object.fromEntries(changes.map((one:any)=>[one.task,{stage:one.stage,sure:one.sure,item:one.item,told:['m1',one.item,'m999']}])),{}]}:{})};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const now=Math.floor(Date.now()/60000)*60,ago=(days:number)=>now-days*86400,bot=9599,dana=9301,chat={id:Number(A_TG),type:'supergroup',title:'Shop team'};
  let serial=7000;
  const person=(id:string|number,first_name:string)=>({id:Number(id),is_bot:false,first_name});
  // An update of the group, as Nocheh's bot took it in at `at`: a message, a to-do list, an edit of `message`, or a reaction to it.
  const live=async(at:number,kind:string,fields:Record<string,unknown>,text:string|null,message=0)=>{
    const update=++serial,id=message||update;
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:String(bot),kind:'telegram_update',scope:A_TG,source_id:String(kind==='message_reaction'?update:id),revision:String(update),
      occurred_at:String(at),text,payload:{update_id:update,[kind]:{date:at,chat,message_id:id,...fields}}};
    const reference=(await s.capture.capture(envelope)).source.reference;await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:id};
  };
  const say=(from:string|number,name:string,text:string,at:number)=>live(at,'message',{from:person(from,name),text},text);
  const post=(items:string[],at:number)=>live(at,'message',{from:person(MEMBER_GP,'Mira'),checklist:{title:'Shop work',tasks:items.map((text,index)=>({id:index+1,text,completion_date:0})),
    others_can_add_tasks:true,others_can_mark_tasks_as_done:true}},['Shop work',...items.map(item=>'☐ '+item)].join('\n'));
  // A message of a Telegram Desktop export, with the reaction it lists on it: one of its own, or one Nocheh has as `message`. It may
  // answer another one, `reply`.
  const exported=async(from:string|number,name:string,text:string,at:number,message=0,by:{emoji:string;from:string;name:string;at:number}|null=null,reply=0)=>{
    const id=message||++serial,local=(moment:number)=>new Date(moment*1000).toISOString().slice(0,19),group={id:Number(A_TG.replace(/^-100/,'')),type:'private_supergroup',name:'Shop team'};
    const entry={type:'message',id,date:local(at),date_unixtime:String(at),from:name,from_id:'user'+from,text,...(reply?{reply_to_message_id:reply}:{}),
      ...(by?{reactions:[{type:'emoji',emoji:by.emoji,count:1,recent:[{from:by.name,from_id:'user'+by.from,date:local(by.at)}]}]}:{})};
    const event:Envelope={version:1,key:`telegram-desktop:${group.type}:${group.id}:${id}:${digest(JSON.stringify(entry))}`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',
      scope:A_TG,source_id:String(id),revision:digest(JSON.stringify(entry)),occurred_at:String(at),text,payload:{chat:group,message:entry}};
    const result=await s.imports.record(owner,{event,artifacts:[],derived:[]}) as any;
    await s.guards.prepare((await s.access.archive.captured(result.id)).reference,'fixture',s.detect);
    return id;
  };
  const reads=async()=>(await db.query('SELECT event_id,state FROM task_reads WHERE put IS NULL ORDER BY created_at,event_id')).rows.map(row=>[row.event_id as string,row.state as string]);
  const words=(question:any)=>question.messages.map((entry:any)=>entry.text??[entry.from,entry.reaction,entry.about.text]);
  const task=(question:any,title:string)=>[...question.look_at??[],...question.tasks,...question.other_tasks??[]].find((one:any)=>one.title===title);
  // What a look shows of the chat, in a line each.
  const talk=(question:any):string[]=>question.messages.map((entry:any)=>entry.text??entry.checklist?.title??`${entry.reaction} ${entry.about.text}`);
  const dated=async(title:string)=>{const row=(await db.query('SELECT created_at,project_since,done_at FROM owner_tasks WHERE project_id=$1 AND title=$2 AND deleted_at IS NULL',[project,title])).rows[0];
    return [row.created_at,row.project_since,row.done_at].map(at=>at&&at.getTime()/1000);};
  const drain=async()=>{while(await s.taskReads.scanNext());while(await s.taskReads.run(50));};
  try {
    await seedChats(db,fixture);await seedMembers(db,memberAppMembers());
    await s.guards.reconcile();await s.guards.setMode('on');
    // No read or scan another test left waits before this test's own.
    for(const table of ['task_reads','task_scans'])await db.query(`DELETE FROM ${table}`);
    await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'Shop','','active',1,false)`,[project]);
    await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)`,[A,project]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    await ensureConnection(db as any,'telegram',String(bot));

    // Six weeks of the group. The first message is in an export alone; each of the others asks for its own read as it comes in.
    await exported(dana,'Dana','Where do we start?',ago(40));
    const [first,start,card,footer]=['Where do we start?','I start on the gift card page','The gift card page is live','I start on the footer links'];
    const begun=await say(OWNER,'Owner',start!,ago(20)),stranger=await say(dana,'Dana','Please add a wish list',ago(19)),list=await post(['Gift card page','Search page'],ago(18));
    const done=await say(OWNER,'Owner',card!,ago(17)),off=await say(OWNER,'Owner',footer!,ago(16));
    const liked=await live(ago(15.5),'message_reaction',{user:person(MEMBER_GP,'Mira'),old_reaction:[],new_reaction:[{type:'emoji',emoji:'👍'}]},null,done.message);
    const planned=await say(OWNER,'Owner','The search page is planned',ago(12)),recent=await say(OWNER,'Owner','The search page is next',ago(3));
    const edit=await live(ago(2),'edited_message',{date:ago(12),edit_date:ago(2),from:person(OWNER,'Owner'),text:'The search page is planned for May'},'The search page is planned for May',planned.message);
    const shipped=await say(OWNER,'Owner','The footer links are live',ago(1));
    while(await s.taskReads.run(50));
    assert.deepEqual((await db.query("SELECT event_id,reason FROM task_reads WHERE state='skipped'")).rows,[{event_id:stranger.id,reason:'sender_not_allowed'}]);
    // One of them came while auto update was off. And an export lists two reactions Nocheh never received.
    await db.query("UPDATE task_reads SET state='skipped',reason='turned_off' WHERE event_id=$1",[off.id]);
    await exported(OWNER,'Owner',card!,ago(17),done.message,{emoji:'🏆',from:OWNER,name:'Owner',at:ago(9)});
    await exported(OWNER,'Owner',footer!,ago(16),off.message,{emoji:'👀',from:MEMBER_GP,name:'Mira',at:ago(1)+60});

    // The last week is read one by one, an older message with an edit of that week too; of what is older, the to-do list, the
    // reaction Nocheh received and the message of someone who may not move tasks. The scan reads the rest, whether read before or not.
    const kept=[stranger,list,liked,planned,recent,edit,shipped],before=await reads();
    const plan=await s.taskReads.rebuild(owner,{project,apply:false}) as any;
    assert.deepEqual([plan.reads,plan.scan,plan.model_calls],[kept.length+1,{messages:4,windows:1},'13 to 29']);
    assert.deepEqual([await reads(),before.length],[before,kept.length+3],'a count changes nothing');
    // Asked to read fewer days one by one (ADR-0510), the rebuild leaves what came before them to the scan as well.
    const short=await s.taskReads.rebuild(owner,{project,days:2,apply:false}) as any;
    assert.deepEqual([short.reads,short.scan],[[stranger,list,liked,shipped].length+1,{messages:6,windows:1}]);
    scanAnswer=question=>[change('new',['title','stage'],{title:'Gift card page',stage:'done',item:question.messages.find((entry:any)=>entry.text===card).id}),
      change('new',['title','stage'],{title:'Footer links',stage:'doing',item:question.messages.find((entry:any)=>entry.text===footer).id})];
    answer=question=>question.message.text==='The footer links are live'?[change(task(question,'Footer links').id,['stage'],{stage:'done'})]:[];
    asked.length=0;
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':1'});
    assert.deepEqual(await reads(),kept.map(read=>[read.id,'pending']),'the reads of what the scan reads are gone');
    await drain();
    assert.deepEqual(scanned.map(words),[[first,start,card,footer,['Owner',['🏆'],card]]]);
    // What is open then is looked at once more, in all the talk (ADR-0498), also in messages whose own reads still wait.
    assert.deepEqual(looked.map(question=>[question.look_at.map((one:any)=>one.title),talk(question)]),[[['Footer links'],[first,start,'Please add a wish list','Shop work',card,footer,`👍 ${card}`,`🏆 ${card}`,
      'The search page is next','The search page is planned for May','The footer links are live',`👀 ${footer}`]]]);
    assert.deepEqual(asked.map(question=>question.message.text??question.message.reaction??question.message.checklist.title),
      ['Shop work',['👍'],'The search page is planned','The search page is next','The search page is planned {+for May+}','The footer links are live',['👀']]);

    // Work is as old as what tells of it, not as the rebuild: so the group's list shows only what was finished in the last week.
    assert.deepEqual([await dated('Gift card page'),await dated('Footer links')],[[ago(17),ago(17),ago(17)],[ago(16),ago(16),ago(1)]]);
    assert.deepEqual((await s.tasks.seenIn(project,A)).done.map(item=>item.title),['Footer links']);
    // A read is shown finished work as of its message: in full while it is open or fresh, then by its title alone.
    const page=asked.map(question=>task(question,'Gift card page'));
    assert.deepEqual([page[0].stage,page[1].stage,page[3]],['done','done',{id:page[3].id,title:'Gift card page',closed:true}]);
    assert.equal(asked[0]!.message.checklist.items[0].task,page[0].id);

    // An item of a new list that has the title of work finished two weeks ago is that work once more: it gets its own task, and the
    // finished one is not shown beside it. One with the title of work finished yesterday stands for that.
    await post(['Gift card page','Footer links'],now);await s.taskReads.run();
    assert.deepEqual(asked.at(-1)!.message.checklist.items.map((item:any)=>[item.new,item.task]),[['n1',undefined],[undefined,task(asked.at(-1),'Footer links').id]]);
    assert.equal(task(asked.at(-1),'Gift card page'),undefined);
    // After a month the title goes too.
    await db.query("UPDATE owner_tasks SET done_at=now()-interval '31 days' WHERE project_id=$1 AND title='Gift card page'",[project]);
    await say(OWNER,'Owner','What is left?',now);await s.taskReads.run();
    assert.deepEqual([task(asked.at(-1),'Gift card page'),!!task(asked.at(-1),'Footer links')],[undefined,true]);

    // Another rebuild, a week later for that reaction: the scan shows it, and its own read goes.
    await db.query('UPDATE exported_reactions SET put_at=$1 WHERE put_at=$2',[ago(8),ago(1)+60]);
    assert.equal((await s.taskReads.rebuild(owner,{project,apply:false}) as any).reads,kept.length+2,'with the two new messages');
    scanned.length=0;scanAnswer=()=>[change('new',['title','stage'],{title:'Search page',stage:'doing',item:'m1'}),change('new',['title','stage'],{title:'Help page',stage:'todo',item:'m1'})];
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':2'});
    assert.equal((await db.query('SELECT 1 FROM task_reads WHERE put IS NOT NULL')).rowCount,0);
    await drain();
    assert.deepEqual(scanned.map(words),[[first,start,card,footer,['Owner',['🏆'],card],['Mira',['👀'],footer]]]);

    // A task may move twice within one window: each change starts from where the one before left it, also back to where the task stood.
    const moves=[['Search page','todo','m2'],['Search page','doing','m3'],['Help page','doing','m2'],['Help page','done','m4']] as const;
    scanAnswer=question=>moves.map(([title,stage,item])=>change(task(question,title).id,['stage'],{stage,item}));
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan'),project,[A]]);
    await drain();
    assert.deepEqual((await db.query(`SELECT t.title,array_agg(a.changes->'status_id'->>'to' ORDER BY a.id) AS moved,t.status_id FROM owner_tasks t JOIN owner_task_activity a ON a.task_id=t.id
      WHERE t.project_id=$1 AND t.deleted_at IS NULL AND a.changes ? 'status_id' GROUP BY t.id ORDER BY t.title`,[project])).rows,
      [{title:'Help page',moved:['doing','done'],status_id:'done'},{title:'Search page',moved:['todo','doing'],status_id:'doing'}]);

    // What five answers say of a busy window is a long list: what most of them make is written, and the guesses after it are counted.
    const busy=Array.from({length:15},(_,index)=>`Page number ${index+1}`);
    scanAnswer=()=>[...busy.map(title=>change('new',['title'],{title,item:'m1'})),change('page',['title'],{title:'No task of the list'}),...busy.map(title=>change('new',['title'],{title:title+', maybe',sure:false}))];
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan-2'),project,[A]]);
    // The sixteen that are open then are looked at five at a time.
    await drain();
    assert.deepEqual((await db.query('SELECT state,windows,added,left_out FROM task_scans WHERE id=$1',[digest(key+':scan-2')])).rows,[{state:'done',windows:5,added:15,left_out:15}]);

    // A window is shown the messages right before it too (ADR-0477), each with the tasks the scan found it to be about.
    const old:number[]=[];
    for(let index=1;index<=42;index++)old.push(await exported(dana,'Dana',`Old message ${index}`,ago(60)+index*60));
    scanned.length=0;
    scanAnswer=question=>question.messages.filter((entry:any)=>entry.text==='Old message 40').map((entry:any)=>change('new',['title','stage'],{title:'Old work',stage:'doing',item:entry.id}));
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan-3'),project,[A]]);
    await drain();
    assert.deepEqual(scanned.map(question=>[question.before?.map((entry:any)=>[entry.id,entry.text,entry.tasks]),question.messages[0].text]),
      [[undefined,'Old message 1'],[Array.from({length:15},(_,index)=>[undefined,`Old message ${index+26}`,index===14?[task(scanned[1],'Old work').id]:undefined]),'Old message 41']]);

    // A window that fails is asked again at once with half as many messages, down to five; after one that works the next has all
    // it may have again (ADR-0486). So one whose answers never come in time holds up nothing, and no message is passed over.
    const all=[...Array.from({length:42},(_,index)=>`Old message ${index+1}`),first,start,card,footer];
    scanned.length=0;scanAnswer=question=>{if(question.messages.length>12)throw new HttpError(503,'runtime_unavailable');return [];};
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan-6'),project,[A]]);
    await drain();
    const texts=scanned.map(question=>question.messages.map((entry:any)=>entry.text).filter(Boolean) as string[]);
    assert.deepEqual(texts.slice(0,3).map(said=>[said.length,said[0]]),[[40,'Old message 1'],[20,'Old message 1'],[10,'Old message 1']]);
    assert.deepEqual([texts[3]!.length>20,texts[3]![0],texts[4]!.length,texts[5]!.length],[true,'Old message 11',20,10]);
    assert.deepEqual(texts.filter(said=>said.length<=12).flat().filter(text=>all.includes(text)),all);
    assert.deepEqual((await db.query('SELECT state,halved,problem FROM task_scans WHERE id=$1',[digest(key+':scan-6')])).rows,[{state:'done',halved:0,problem:null}]);

    // In a list too long for one question, the task that a message of the window answers, or is put on, keeps its place (ADR-0491).
    await db.query(`INSERT INTO owner_tasks SELECT (jsonb_populate_record(t,jsonb_build_object('id',md5('a'||n)||md5('b'||n),'title','Filler work '||n,'updated_at',now()-make_interval(days=>n)))).*
      FROM owner_tasks t,generate_series(1,$2::int) n WHERE t.project_id=$1 AND t.title='Old work' AND t.deleted_at IS NULL`,[project,AUTO_TASKS+AUTO_TITLES]);
    await db.query(`UPDATE owner_tasks SET updated_at=now()-interval '400 days' WHERE project_id=$1 AND title='Old work'`,[project]);
    scanAnswer=()=>[];
    const last=async(scan:string)=>{scanned.length=0;await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+scan),project,[A]]);await drain();return scanned.at(-1)!;};
    const without=await last(':scan-7');
    await exported(dana,'Dana','Old message 40',ago(60)+40*60,old[39],{emoji:'✅',from:OWNER,name:'Owner',at:ago(9)+60});
    const ticked=await last(':scan-8');
    assert.deepEqual([without,ticked].map(question=>question.tasks.length+question.other_tasks.length),[AUTO_TASKS+AUTO_TITLES,AUTO_TASKS+AUTO_TITLES]);
    assert.equal(task(without,'Old work'),undefined);
    // In full are the ones that last had news around the time of the window, here 60 days ago, whatever came since (ADR-0496).
    const full=without.tasks.flatMap((entry:any)=>/^Filler work (\d+)$/.exec(entry.title)?.[1]??[]).map(Number);
    assert.deepEqual([full.length>40,Math.min(...full)>25,Math.max(...full)<95],[true,true,true]);
    assert.deepEqual(ticked.messages.filter((entry:any)=>entry.about?.text==='Old message 40').map((entry:any)=>[entry.reaction,entry.about.tasks]),[[['✅'],[task(ticked,'Old work').id]]]);
    await db.query("DELETE FROM owner_tasks WHERE project_id=$1 AND title LIKE 'Filler work %'",[project]);

    // Once a scan has read the messages it looks once more at each task that is open (ADR-0498), the one with the oldest last news
    // first, in the talk since its stage was set (ADR-0500): five messages before that and thirty after it, the same around its last
    // news, and eight after each message since that is about it or answers one that is; with the reactions on all of these and on
    // those that brought it. Five at a time, and none whose news is not in the talk of the others.
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    const day=(days:number,minutes=0)=>ago(days)+minutes*60,range=(from:number,to:number,name='Old message')=>Array.from({length:to-from+1},(_,index)=>`${name} ${from+index}`);
    const tell=(text:string,at:number,reply=0)=>exported(dana,'Dana',text,at,0,null,reply);
    const tick=(index:number,at:number)=>exported(dana,'Dana',`Old message ${index}`,day(60,index),old[index-1],{emoji:'✅',from:MEMBER_GP,name:'Mira',at});
    // Two of the later ones are about the lamp: one answers the message that brought it, and the other one answers that.
    const later:number[]=[];
    await tell('Please order paper',day(60,20)+30);for(const [index,text] of range(1,31,'Later message').entries())later.push(await tell(text,day(30,index+1),index===4?old[9]:index===23?later[4]:0));
    await tell('I clean the desk',day(29));await tell('It is done now',day(28),old[9]);await tick(10,day(27));await tick(2,day(26));await tick(42,day(59));
    await s.tasks.create(owner,{operation_id:key+':by-hand',title:'Call the landlord',scope:project,group:A});
    const brings:Record<string,string>={'Old message 2':'Clean the desk','Old message 10':'Fix the lamp','Please order paper':'Order paper','Old message 22':'Paint the door','Old message 24':'Hang the sign',
      'Old message 26':'Print the labels','Old message 28':'Pack the boxes','Old message 30':'Sweep the floor','Old message 32':'Water the plants','Old message 34':'Wash the windows'};
    // One message starts work on the desk, and one before it is about the desk and changes nothing. So does a late one about the windows.
    const goes:Record<string,[string,string]>={'Old message 42':['Clean the desk','todo'],'Later message 18':['Wash the windows','todo'],'I clean the desk':['Clean the desk','doing']};
    scanAnswer=question=>question.messages.flatMap((entry:any,index:number)=>brings[entry.text]?[change('new',['title','stage','words'],{title:brings[entry.text]!,stage:'todo',item:entry.id,words:[{in:'messages.'+index,says:entry.text}]})]
      :goes[entry.text]?[change(task(question,goes[entry.text]![0]).id,['stage'],{stage:goes[entry.text]![1],item:entry.id})]:[]);
    const moved=(title:string,stage:string,words:string)=>(question:any)=>change(task(question,title).id,['stage'],{stage,item:question.messages[talk(question).indexOf(words)].id});
    const told:((question:any)=>unknown)[][]=[
      // A tick long after the message, and an end said just before the task's last news, in the same minute.
      [moved('Fix the lamp','done','✅ Old message 10'),moved('Order paper','done','Old message 20'),
        // An end that is older than the task's stage is none, and one that stays open has its news later from now on.
        moved('Paint the door','done','Old message 21'),moved('Hang the sign','doing','Old message 40'),
        // A look is about its own tasks alone.
        moved('Pack the boxes','done','Old message 40'),question=>change('new',['title','stage'],{title:'Count the chairs',stage:'todo',item:question.messages[0].id})],
      // An end that was told before the task's last news, which changed nothing (ADR-0500).
      [moved('Wash the windows','done','Old message 36')],[moved('Clean the desk','done','✅ Old message 2')]];
    lookAnswer=question=>told[looked.length-1]!.map(one=>one(question));
    const scan=async(name:string,groups:string[]=[A],since:number|null=null)=>{looked.length=turns.length=0;
      await db.query('INSERT INTO task_scans(id,project_id,groups,since,until,fresh) VALUES($1,$2,$3,to_timestamp($4),now(),true)',[digest(key+name),project,groups,since]);while(await s.taskReads.scanNext());
      return (await db.query('SELECT state,spot,looks,windows,left_out FROM task_scans WHERE id=$1',[digest(key+name)])).rows[0];};
    const about=()=>looked.map(question=>question.look_at.map((one:any)=>one.title));
    const lines:Record<string,any>[]=[],log=console.log;console.log=(line:string)=>{lines.push(JSON.parse(line));};
    const row=await scan(':scan-9').finally(()=>{console.log=log;});
    assert.deepEqual(about(),[['Fix the lamp','Order paper','Paint the door','Hang the sign','Print the labels'],['Pack the boxes','Sweep the floor','Water the plants','Hang the sign','Wash the windows'],['Clean the desk']]);
    assert.deepEqual([row,turns.filter(turn=>turn==='scan').length],[{state:'done',spot:1,looks:true,windows:3+3,left_out:1},3]);
    // The log has what each answer said of each of these tasks, by ids alone (ADR-0500).
    const by=async(title:string)=>(await db.query(`SELECT t.id,a.source->>'event' AS event FROM owner_tasks t JOIN owner_task_activity a ON a.task_id=t.id
      WHERE t.project_id=$1 AND t.title=$2 AND t.deleted_at IS NULL ORDER BY a.id DESC LIMIT 1`,[project,title])).rows[0],washed=await by('Wash the windows'),started=lines[0]!.answers[0].told[0];
    assert.deepEqual([lines.length,new Set(lines.map(line=>line.event)),lines.filter(line=>line.answers[0]).length],[11,new Set(['task_look']),6]);
    assert.deepEqual(lines[9],{event:'task_look',scan:digest(key+':scan-9').slice(0,12),task:washed.id.slice(0,12),
      answers:[{stage:'done',sure:true,by:washed.event.slice(0,12),told:[lines[9]!.answers[0].told[0],washed.event.slice(0,12)]},null]});
    assert.match(started,/^[a-f0-9]{12}$/);
    const shop=[start,'Please add a wish list','Shop work',card,footer,`👍 ${card}`,`🏆 ${card}`],news=['The search page is next','The search page is planned for May','The footer links are live'];
    // The last two came in the same second, so they stand in either order.
    const [lamp,windows]=looked.map(talk);
    assert.deepEqual([lamp,windows!.slice(0,-2),windows!.slice(-2).sort()],[
      [...range(5,20),'Please order paper',...range(21,42),'✅ Old message 42',first,...range(1,13,'Later message'),...range(19,31,'Later message'),'I clean the desk','It is done now','✅ Old message 10',
        ...shop,'✅ Old message 40',`👀 ${footer}`,...news],
      [...range(23,42),'✅ Old message 42',first,...range(1,31,'Later message'),'I clean the desk','It is done now',...shop,'✅ Old message 40',`👀 ${footer}`,...news],['Shop work','What is left?']]);
    // On a message that brought the task, but not in the talk, only what was put since its last news.
    assert.deepEqual(talk(looked[2]).slice(0,8),[...range(27,31,'Later message'),'I clean the desk','It is done now','✅ Old message 2']);
    assert.ok(!talk(looked[2]).includes('✅ Old message 42'));
    // Each comes with the words that the scan copied out of its message (ADR-0530).
    assert.deepEqual(looked[0]!.look_at.map((one:any)=>one.said.map(({from,says}:any)=>[from,says])),['Old message 10','Please order paper','Old message 22','Old message 24','Old message 26'].map(says=>[['Dana',says]]));
    // The tasks it asks about stand apart from the others, right before the messages, which name the tasks they were about.
    assert.deepEqual(Object.keys(looked[0]!).slice(-2),['look_at','messages']);
    assert.deepEqual([looked[0]!.look_at[0].stage,looked[0]!.tasks.map((one:any)=>one.title).sort()],['todo',['Call the landlord','Clean the desk','Pack the boxes','Sweep the floor','Wash the windows','Water the plants']]);
    const names=new Map([...looked[0]!.look_at,...looked[0]!.tasks].map((one:any)=>[one.id,one.title]));
    assert.deepEqual(looked[0]!.messages.filter((entry:any)=>entry.tasks).map((entry:any)=>[entry.text,entry.tasks.map((id:string)=>names.get(id))]),
      [...Object.entries(brings).slice(1),...['Old message 42','I clean the desk'].map(text=>[text,'Clean the desk'])].map(([text,title])=>[text,[title]]));
    // Each end is as old as what tells of it, but no older than its task. A look sets no task back: it stays as old as the window that
    // told of it last, unless the look has later news.
    const stands=async()=>Object.fromEntries((await db.query(`SELECT title,status_id AS stage,extract(epoch FROM done_at)::int AS done,extract(epoch FROM updated_at)::int AS touched
      FROM owner_tasks WHERE project_id=$1 AND deleted_at IS NULL AND created_by->>'kind'='nocheh'`,[project])).rows.map(({title,...is})=>[title,is]));
    const same={stage:'todo',done:null,touched:day(60,39)},left={'Paint the door':same,'Hang the sign':{stage:'doing',done:null,touched:day(60,40)},'Print the labels':same,'Pack the boxes':same,
      'Sweep the floor':same,'Water the plants':same};
    assert.deepEqual(await stands(),{'Fix the lamp':{stage:'done',done:day(27),touched:day(27)},'Order paper':{stage:'done',done:day(60,20)+30,touched:day(60,39)},'Clean the desk':{stage:'done',done:day(26),touched:ago(16)},
      'Wash the windows':{stage:'done',done:day(60,36),touched:ago(16)},...left});

    // A scan since some day looks at what had news since then, and one of several groups, here the same one twice, first reads the
    // messages of all of them.
    scanAnswer=lookAnswer=()=>[];
    await scan(':scan-10',[A],day(60,27));assert.deepEqual(about(),[['Pack the boxes','Sweep the floor','Water the plants','Hang the sign']]);
    assert.deepEqual([(await scan(':scan-11',[A,A])).spot,turns.filter((turn,index)=>turn!==turns[index-1])],[2,['scan','look']]);
    // The owner may have the same done to a list that a scan built before, counted first. Meanwhile no message is read. A question that
    // fails is asked again about fewer tasks.
    const lookAgain=(input:Record<string,unknown>)=>s.taskReads.lookAgain(owner,{project,group:A,...input});
    assert.deepEqual(await lookAgain({apply:false}),{apply:false,groups:1,tasks:6,model_calls:'10 to 30'});
    // Or only to the tasks that had news in the last days.
    assert.deepEqual([await lookAgain({apply:false,days:61}),await lookAgain({apply:false,days:59})].map(({tasks,model_calls})=>[tasks,model_calls]),[[6,'10 to 30'],[0,0]]);
    looked.length=turns.length=0;lookAnswer=question=>{if(question.look_at.length>1)throw new HttpError(503,'runtime_unavailable');return [];};
    assert.equal(((await lookAgain({apply:true})) as any).apply,true);
    await say(OWNER,'Owner','Is the door dry?',now);assert.equal(await s.taskReads.run(50),0);
    await assert.rejects(lookAgain({apply:true}),{code:'task_scan_running'});
    while(await s.taskReads.scanNext());
    assert.deepEqual(about().map(titles=>titles.length),[5,2,1,5,2,1,4,2,1,3,2,1,2,2,1,1]);
    assert.deepEqual([about().filter(titles=>titles.length===1).flat(),new Set(turns)],[['Paint the door','Print the labels','Pack the boxes','Sweep the floor','Water the plants','Hang the sign'],new Set(['look'])]);
    assert.deepEqual([await stands().then(all=>all['Hang the sign']),await s.taskReads.run(50)],[left['Hang the sign'],1]);
    for(const [input,code] of [[{apply:'yes'},'invalid_task_look'],[{apply:false,days:0},'invalid_task_look'],[{apply:false,weeks:8},'invalid_task_look'],[{apply:false,project:digest('none')},'task_scope_not_found'],[{apply:false,group:GP_GROUP_IDS[0]},'task_group_not_found']] as const)
      await assert.rejects(lookAgain(input),{code});
    // The task that stands for a topic is not looked at.
    await db.query("UPDATE owner_tasks SET tracks_topic=true WHERE project_id=$1 AND title='Hang the sign'",[project]);
    assert.deepEqual(await lookAgain({apply:false}),{apply:false,groups:1,tasks:5,model_calls:'5 to 25'});

    // While no model answers at all, a scan then waits for up to a day and goes on where it was (ADR-0483); a window whose
    // answers cannot be used is tried five times.
    const refuse=(status:number)=>()=>{throw new HttpError(status,'runtime_unavailable');};
    const again=async(scan:string,waited='0 hours')=>{await db.query('UPDATE task_scans SET next_at=now(),waits_since=waits_since-$2::interval WHERE id=$1',[digest(key+scan),waited]);await s.taskReads.scanNext();
      const row=(await db.query('SELECT state,windows,waits_since IS NOT NULL AS waits,round(extract(epoch FROM next_at-now())/60) AS due FROM task_scans WHERE id=$1',[digest(key+scan)])).rows[0];
      return [row.state,row.windows,row.waits,Number(row.due)];};
    for(const scan of [':scan-4',':scan-5'])await db.query('INSERT INTO task_scans(id,project_id,groups,until,next_at) VALUES($1,$2,$3,now(),$4)',[digest(key+scan),project,[A],'infinity']);
    scanAnswer=refuse(503);
    for(let tries=0;tries<8;tries++)assert.deepEqual(await again(':scan-4'),['running',0,true,tries<3?0:5]);
    assert.deepEqual(await again(':scan-4','10 hours'),['running',0,true,30]);
    scanAnswer=()=>[];assert.deepEqual(await again(':scan-4'),['running',1,false,0]);
    scanAnswer=refuse(503);assert.deepEqual(await again(':scan-4'),['running',1,true,0]);
    assert.deepEqual((await again(':scan-4','25 hours')).slice(0,2),['failed',1]);
    scanAnswer=refuse(400);const tried:unknown[]=[];
    for(let tries=1;tries<=5;tries++){const [state,,,due]=await again(':scan-5');tried.push(state==='running'?due:state);}
    assert.deepEqual(tried,[0,0,0,40,'failed']);
    // The answer to a window may take longer than the one about a new message (ADR-0488).
    assert.deepEqual([...limits].sort(),['look 180000','read 120000','scan 240000']);
  } finally {
    // What this test wrote outside the archive goes, so a later test finds no project or read of it.
    await db.query('DELETE FROM task_reads WHERE project_id=$1 OR group_id=$2',[project,A]);
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_scans WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_checklists WHERE group_id=$1',[A]);
    await db.query('DELETE FROM project_assignments WHERE project_id=$1',[project]);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  }
});
