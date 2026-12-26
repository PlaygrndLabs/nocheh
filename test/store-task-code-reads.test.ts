import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import {reader,type Reader} from '../src/access.js';
import {chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {CODE_MOST_MINUTES,CODE_NEWS,CODE_QUIET_MINUTES,CODE_READS_DAY} from '../src/stores/code-news.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {memberTaskViews} from '../src/stores/member-task-views.js';
import type {MemberAppPrincipal} from '../src/stores/tasks.js';
import {fixtureServices} from './fixture-agent.js';
import {ALI,GP_GROUP_IDS,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT,MEMBER_GP_ID,NG_GROUP_IDS,OWNER,fixtureChats,memberAppMembers,seedAssignee,seedChats,seedMembers,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null};
const change=(task:string,set:string[],values:Record<string,unknown>={})=>({task,set,title:'',stage:'',priority:0,waits_on:[],blocked_by:[],due:'',words:[],item:'',sure:true,why:'The news shows it.',...values});

// ADR-0458: a push, and what happens to a merge or pull request, start a read of the project's task list of their own, one
// for each group of the project, with that group's chat.
test('news of a project\'s code is read by each of its groups with its own chat, and what the reader is sure of is made',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-code-reads-')),key='task-code-reads:'+Date.now(),token=digest('task-code-reads-token');
  // Two groups of their own in a project of their own, since the archive keeps every message a test writes: A, a forum
  // with a topic, and B.
  const tail=Number(String(Date.now()).slice(-9)),A_TG='-100'+tail,B_TG='-100'+(tail+1);
  const A=chatIdFor('telegram',A_TG),A_TOPIC=chatIdFor('telegram',A_TG,'7'),B=chatIdFor('telegram',B_TG),project=digest(key+':project'),repo='example-org/site';
  const served=[...GP_GROUP_IDS,...NG_GROUP_IDS,A_TG,B_TG],base=fixtureChats(served);
  const group=(id:string,title:string,forum:boolean)=>({id,app:'telegram' as const,kind:'group' as const,parent_id:null,topic_key:null,state:'active' as const,title,is_forum:forum,account_id:null,app_type:'supergroup'});
  const fixture:FixtureChats={...base,chats:[...base.chats,group(A,'Shop team',true),
      {id:A_TOPIC,app:'telegram',kind:'topic',parent_id:A,topic_key:'7',state:'active',title:'Website',is_forum:false,account_id:null,app_type:null},group(B,'Payments team',false)],
    ids:[...base.ids,{app:'telegram',external_id:A_TG,chat_id:A,state:'current'},{app:'telegram',external_id:B_TG,chat_id:B,state:'current'}]};
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  const restoreChats=installChatsForTest(chatDirectory(fixture)),restoreMembers=installMembersForTest(memberAppMembers());
  // What each read of the code was asked, and what the model answers it.
  const asked:Record<string,any>[]=[];let answer:(question:any)=>unknown[]|Promise<unknown[]>=()=>[];
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:token,policy:()=>policy,
    runtime:async(operation,input:any)=>{
      if(operation==='guard.detect')return {literals:String(input.text).includes('saffronpass')?['saffronpass']:[]};
      if(operation==='telegram.notice'||operation==='telegram.approval')return {state:'done'};
      assert.equal(operation,'tasks.read');
      if(input.mode!=='code')return {changes:[]};
      const actor=reader({headers:{authorization:'Bearer '+input.archive_credential}} as IncomingMessage,token);
      assert.deepEqual([actor.purpose,actor.scope],['filter',null]);
      asked.push({...JSON.parse(JSON.stringify(input.question)),bound:(await s.turns.binding(actor)).scope});
      return {changes:await answer(asked.at(-1)!)};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=7000;
  const say=async(text:string,minutes:number,chat=A_TG,topic:string|null='7')=>{
    const update=++serial,date=Math.floor(Date.now()/1000)-minutes*60;
    const payload={update_id:update,message:{date,chat:{id:Number(chat),type:'supergroup',title:'Fixture group'},message_id:update,...(topic?{message_thread_id:Number(topic),is_topic_message:true}:{}),
      from:{id:Number(OWNER),is_bot:false,first_name:'Owner'},text}};
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:key,kind:'telegram_update',scope:chat,source_id:String(update),revision:String(update),occurred_at:String(date),text,payload};
    const reference=(await s.capture.capture(envelope)).source.reference;await s.guards.prepare(reference,'fixture',s.detect);
    assert.equal(await s.taskReads.run(),1,'a message is read as before');return {...reference,message:update};
  };
  // The owner's reaction to a message, which Telegram sends without the topic it is in.
  const react=async(message:number,emoji:string,minutes:number)=>{
    const update=++serial,date=Math.floor(Date.now()/1000)-minutes*60,payload={update_id:update,message_reaction:{date,chat:{id:Number(A_TG),type:'supergroup',title:'Fixture group'},message_id:message,
      user:{id:Number(OWNER),is_bot:false,first_name:'Owner'},old_reaction:[],new_reaction:[{type:'emoji',emoji}]}};
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:key,kind:'telegram_update',scope:A_TG,source_id:String(update),revision:String(update),occurred_at:String(date),text:null,payload};
    await s.guards.prepare((await s.capture.capture(envelope)).source.reference,'fixture',s.detect);assert.equal(await s.taskReads.run(),1);
  };
  const ago=(minutes:number)=>new Date(Date.now()-minutes*60000).toISOString();
  const push=(branch:string,minutes:number,titles:string[],more:Record<string,unknown>={})=>({kind:'push',repo:'shop/site',branch,at:ago(minutes),by:'Sam Reed',title:titles.at(-1)??null,commits:titles.length,titles,
    url:'https://gitlab.example/shop/site/-/commit/1',created:false,main:false,...more});
  const merge=(minutes:number,did:string|null,state='opened',more:Record<string,unknown>={})=>({kind:'merge_request',repo:'shop/site',branch:'feature/login',at:ago(minutes),by:'Sam Reed',title:'Sign-in form',id:42,state,did,draft:false,
    url:'https://gitlab.example/shop/site/-/merge_requests/42',...more});
  const rows=async(of=A)=>(await db.query(`SELECT event_id,state,reason,gathers,code,applied,unsure,tasks,round,created_at,next_at FROM task_reads WHERE project_id=$1 AND group_id=$2 AND code IS NOT NULL
    ORDER BY created_at,event_id`,[project,of])).rows;
  // Reads what waits now, without the wait for more news of it, for both groups.
  const read=async()=>{await db.query("UPDATE task_reads SET next_at=now() WHERE state='pending'");return s.taskReads.run(50);};
  const named=(question:any,title:string)=>question.tasks.find((task:any)=>task.title===title).id as string;
  const who=(question:any,name:string)=>question.people.find((person:any)=>person.name===name).id as string;
  const titled=(question:any,ids:string[]|undefined)=>(ids??[]).map(id=>question.tasks.find((task:any)=>task.id===id).title as string).sort();
  const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:key+':'+name,...body});
  const last=(match:(question:any)=>boolean):any=>asked.filter(match).at(-1)!;
  const untimed=(items:any[])=>items.map(({at,...item})=>{assert.match(at,/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);return item;});
  try {
    await seedChats(db,fixture);await seedMembers(db,memberAppMembers());
    await s.guards.reconcile();await s.guards.setMode('on');
    for(const table of ['task_reads','task_scans','github_pulls','github_pull_reads','github_people'])await db.query(`DELETE FROM ${table}`);
    await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'Shop','','active',1,false)`,[project]);
    await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) SELECT space,$1,'assigned',1 FROM unnest($2::text[]) space`,[project,[A,B]]);
    const ali=await seedAssignee(db,'Ali the reviewer',ALI,'Ali T',[A]);
    const secret=(await s.taskCode.set(owner,{project,on:true})).secret!,call=(...events:unknown[])=>s.taskCode.hook(project,secret,{events});

    // A group nobody wrote in has no chat to judge the news by, and no message to ask the model beside.
    await call(push('feature/login',30,['Start the form']));
    assert.equal(await read(),2);
    for(const of of [A,B])assert.deepEqual((await rows(of)).map(row=>[row.state,row.reason]),[['skipped','no_chat']]);
    await db.query('DELETE FROM task_reads WHERE code IS NOT NULL');
    const login=await add('login',{title:'Login page',notes:'The sign-in form of the website.',scope:project,group:A_TOPIC});
    const pay=await add('pay',{title:'Payment API',scope:project,group:B,status:'doing'});
    const said=await say('The login page is next, Ali reviews it. The test login is saffronpass',28);
    await react(said.message,'👀',27.5);
    const week=await say('Anything else for this week?',27,A_TG,null);
    assert.equal(asked.length,0);

    // Pushes to one branch in a row are one read of each group, which waits a little for the next; another branch has its own.
    await call(push('feature/login',8,['Start the form']),push('chore/fonts',8,['New fonts']));
    await call(push('feature/login',6,['Start the form','Label the fields, saffronpass works'],{by:'Mira Chen'}));
    for(const of of [A,B]) {
      const waiting=await rows(of);
      assert.deepEqual(waiting.map(row=>[row.state,row.code.branch,row.code.news.length,typeof row.gathers]).sort(),[['pending','chore/fonts',1,'string'],['pending','feature/login',2,'string']]);
      assert.ok(waiting.every(row=>row.next_at.getTime()-row.created_at.getTime()>(CODE_QUIET_MINUTES.push-1)*60000));
    }
    assert.equal(await s.taskReads.run(),0,'not before the branch is quiet');
    // However often it is pushed to, it is read a while after the first push.
    await db.query(`UPDATE task_reads SET created_at=created_at-make_interval(mins=>$1) WHERE code->>'branch'='chore/fonts'`,[CODE_MOST_MINUTES+1]);
    await call(push('chore/fonts',5,['Other fonts']));
    assert.ok((await rows()).find(row=>row.code.branch==='chore/fonts').next_at<=new Date());
    await db.query(`DELETE FROM task_reads WHERE code->>'branch'='chore/fonts'`);

    // The question holds the project's list, the group's chat with its topics, and the push, through the secret check. What
    // the model is sure of is made, whatever it changes: here a stage, whose turn it is, a priority and a new task.
    answer=question=>[change(named(question,'Login page'),['stage','waits_on','priority'],{stage:'doing',waits_on:[who(question,'Ali the reviewer')],priority:3}),
      change('new',['title','stage'],{title:'Label the other forms',stage:'todo',words:[{in:'news',says:'Label the fields'},{in:'chat.2',says:'Anything else for this week?'}]})];
    assert.equal(await read(),2);
    assert.deepEqual([(await rows(B))[0].reason,asked.length],['no_chat',1],'the other group has said nothing yet');
    const first=asked[0]!;
    assert.deepEqual(Object.keys(first).sort(),['bound','chat','group','news','people','priorities','project','stages','tasks','today']);
    assert.deepEqual([first.project,first.group,first.bound],['Shop','Shop team',A],'asked under a one-time key of a message of the group');
    const chat=untimed(first.chat),[{text:words,person}]=chat,by={from:'Owner',person};
    assert.match(words,/^The login page is next, Ali reviews it\. The test login is .+$/);
    assert.deepEqual(chat,[{topic:'Website',...by,text:words},{topic:'Website',...by,reaction:['👀'],about:{at:first.chat[0].at,...by,text:words}},{...by,text:'Anything else for this week?'}],
      'with the reactions on its messages (ADR-0460)');
    assert.deepEqual(first.tasks.map((task:any)=>[task.title,task.stage,task.here,task.place]).sort(),[['Login page','todo',true,'Website'],['Payment API','doing',undefined,'Payments team']]);
    const [{push:told}]=untimed([first.news]);
    assert.deepEqual({...told,messages:told.messages.length},{repo:'site',branch:'feature/login',by:'Sam Reed, Mira Chen',commits:3,messages:2});
    assert.equal(told.messages[0],'Start the form');assert.match(told.messages[1],/^Label the fields, .+ works$/);
    assert.ok(!JSON.stringify(first).includes('saffronpass'));
    assert.ok(!/[a-f0-9]{64}/.test(JSON.stringify({...first,bound:''})),'tasks and people go under short names');
    let task=await s.tasks.get(owner,login.id) as any;
    assert.deepEqual([task.title,task.status,task.priority,task.assignees.map((person:any)=>person.id)],['Login page','doing',3,[ali]]);
    const labels=(await db.query(`SELECT id,group_id,said,created_by->>'kind' AS made_by FROM owner_tasks WHERE project_id=$1 AND title='Label the other forms'`,[project])).rows;
    assert.deepEqual(labels.map(row=>[row.group_id,row.said.map((quote:any)=>[quote.event,quote.from,quote.to]),row.made_by]),[[A,[[week.id,0,28]],'nocheh']],
      'a new task is the group\'s, with the words of its chat; the news has no message to point at (ADR-0530)');
    // Its history names the push and who it is by, with the reason, in the message's place; a member sees the reason.
    const entry=task.activity[0];
    assert.deepEqual([entry.actor,entry.undo,entry.why,entry.message,entry.code],[{kind:'nocheh'},true,'The news shows it.',undefined,
      {kind:'push',repo:'site',branch:'feature/login',what:'pushed',url:'https://gitlab.example/shop/site/-/commit/1',by:'Mira Chen'}]);
    const mira:MemberAppPrincipal={member:MEMBER_GP_ID,account:MEMBER_GP_ACCOUNT,accounts:[MEMBER_GP_ACCOUNT],name:'Mira',mode:'write',reminders:{available:true},views:await memberTaskViews(db,[A]),chat:MEMBER_GP_CHAT};
    const theirs=(await s.tasks.memberGet(mira,login.id)).activity[0] as unknown as Record<string,unknown>;
    assert.deepEqual([theirs.why,theirs.code],['The news shows it.',undefined]);
    // The owner's list of updates shows it beside the messages. The owner undoes it like any change.
    const listed=(await s.taskReads.list(owner,{show:'all',scope:project})).updates;
    assert.deepEqual(listed.map(row=>[row.group_id,row.code,row.applied.map(item=>[item.title,item.created,item.fields.stage])]),[[A,
      {kind:'push',repo:'site',branch:'feature/login',what:'pushed',url:'https://gitlab.example/shop/site/-/commit/1'},[['Login page',false,'doing'],['Label the other forms',true,'todo']]]]);
    const clock=()=>new Date().toISOString().slice(0,16).replace('T',' '),undone=[clock()];
    await s.tasks.revert(owner,login.id,{operation_id:key+':undo',expected_revision:task.revision,activity:entry.id,mode:'undo'});
    undone.push(clock());
    task=await s.tasks.get(owner,login.id);
    assert.deepEqual([task.status,task.priority,task.assignees],['todo',0,[]]);

    // A push whose words say little comes with the tasks that earlier news of its branch was about, and those that name
    // the branch. One that is plainly about a task but changes nothing of it is kept as such.
    await db.query("UPDATE owner_task_activity SET at='2026-07-02T09:15:59.7Z' WHERE task_id=$1",[pay.id]);
    await s.tasks.update(owner,pay.id,{operation_id:key+':branch',expected_revision:pay.revision,branches:['fix/cards']});
    answer=question=>[change(named(question,'Login page'),[])];
    await call(push('feature/login',5,['Fix tests']),push('fix/cards',5,['wip']),push('main',5,['Merge branch \'feature/login\' into \'main\''],{main:true}));
    assert.equal(await read(),6);
    const seen=(branch:string)=>last(question=>question.news.push?.branch===branch);
    assert.deepEqual([titled(seen('feature/login'),seen('feature/login').news.same_branch),titled(seen('fix/cards'),seen('fix/cards').news.same_branch)],[['Label the other forms','Login page'],['Payment API']]);
    assert.deepEqual([seen('main').news.push.main_branch,seen('main').news.same_branch],[true,undefined]);
    // Each task says since when it stands as it does (ADR-0468): since the push a read set it from, or a person's change of its
    // stage or turn, and no other change.
    const stood=(title:string)=>seen('fix/cards').tasks.find((one:any)=>one.title===title).since;
    assert.deepEqual([stood('Label the other forms'),stood('Payment API')],[first.news.at,'2026-07-02 09:15']);
    assert.ok(undone.includes(stood('Login page')));
    assert.deepEqual((await rows()).slice(-3).map(row=>[row.state,row.applied,row.tasks]),Array.from({length:3},()=>['done',[],[login.id]]));
    assert.equal((await s.tasks.get(owner,login.id)).revision,task.revision,'nothing of it changed');
    // The main branch is every task's: what its last push was about says nothing of the next. A branch made with no
    // commit of its own yet is news too.
    answer=()=>[];
    await call(push('main',4,['Raise the version'],{main:true}),push('feature/profile',4,[],{created:true}));
    assert.equal(await read(),4);
    assert.equal(seen('main').news.same_branch,undefined);
    assert.deepEqual(seen('feature/profile').news.push,{repo:'site',branch:'feature/profile',new_branch:true,by:'Sam Reed',commits:0,messages:[]});

    // A merge request opened and approved in a row is one read of it as it stands now.
    await call(merge(4,'opened'),merge(3,'approved','opened',{by:'Ali T'}));
    assert.equal(await read(),2);
    const {new:happened,...stands}=asked.at(-1)!.news.pull_request;
    assert.deepEqual([stands,untimed(happened)],[{repo:'site',number:42,title:'Sign-in form',branch:'feature/login',state:'open'},[{what:'opened',by:'Sam Reed'},{what:'approved',by:'Ali T'}]]);
    answer=question=>[change(named(question,'Login page'),['stage'],{stage:'done'}),change(named(question,'Payment API'),['waits_on'],{waits_on:[who(question,'Ali the reviewer')],sure:false})];
    await call(merge(2,'merged','merged',{by:'Ali T'}));
    assert.equal(await read(),2);
    task=await s.tasks.get(owner,login.id);
    assert.deepEqual([task.status,task.finished_by,task.activity[0].code],['done',{kind:'nocheh'},{kind:'merge_request',repo:'site',branch:'feature/login',number:42,what:'merged',
      url:'https://gitlab.example/shop/site/-/merge_requests/42',by:'Ali T'}]);
    // A guess is left out, as from a message; the owner may still make it.
    const guess=(await s.taskReads.list(owner)).updates[0]!;
    assert.deepEqual([guess.code?.what,guess.unsure.map(item=>item.fields)],['merged',[{waits_on:[ali]}]]);
    const made=await s.taskReads.resolve(owner,guess.event,{index:0,action:'apply'});
    assert.deepEqual([made.unsure[0]!.resolved,made.code?.what,(await s.tasks.get(owner,pay.id)).assignees.map((person:any)=>person.id)],['applied','merged',[ali]]);

    // Once both groups talk, each reads the news with its own chat and its own note, beside the owner's words for
    // the project (ADR-0459): neither sees the other's chat, and a new task is the group's whose read added it.
    const wrote=(await s.taskReads.saveProjectWorkflow(owner,{project,expected_revision:0,note:'Merged means done.'})).written_at!.slice(0,16).replace('T',' ');
    await db.query(`INSERT INTO task_workflows(group_id,note,written_by,written_at) VALUES($1,'Refunds are done once Ali paid one out.','owner','2026-07-01T08:30:20Z')`,[B]);
    await say('The refund form goes live on Monday',2,B_TG,null);
    answer=question=>question.group==='Payments team'?[change('new',['title'],{title:'Refund form'})]:[];
    await call(push('feature/refunds',1,['Refund form']));
    assert.equal(await read(),2);
    const of=(title:string)=>last(question=>question.group===title),shop=of('Shop team'),payments=of('Payments team');
    assert.deepEqual([shop.news.push,shop.news.push.branch],[payments.news.push,'feature/refunds'],'the same news');
    const talk=(question:any)=>question.chat.filter((item:any)=>!item.workflow_written).map((item:any)=>item.text);
    assert.deepEqual([talk(shop).includes('The refund form goes live on Monday'),talk(payments)],[false,['The refund form goes live on Monday']]);
    const everywhere=`In every group of this project, in the owner's own words of ${wrote}: Merged means done.`;
    assert.deepEqual([shop.workflow,payments.workflow],[everywhere,
      everywhere+"\n\nIn this group, in the owner's own words of 2026-07-01 08:30, which go first where the two differ: Refunds are done once Ali paid one out."]);
    assert.deepEqual(payments.tasks.map((item:any)=>[item.title,item.here,item.place]).sort().slice(-2),[['Login page',undefined,'Shop team › Website'],['Payment API',true,undefined]]);
    assert.deepEqual((await db.query(`SELECT group_id FROM owner_tasks WHERE project_id=$1 AND title='Refund form'`,[project])).rows,[{group_id:B}]);
    await s.taskReads.saveProjectWorkflow(owner,{project,expected_revision:1,note:''});

    // No read starts from another update of a merge request, or while auto update is off, and a group has room for so many
    // a day.
    const quiet=[(await rows()).length,(await rows(B)).length];
    await call(merge(1,null));
    const settings=await s.tasks.settings(owner),off=await s.tasks.saveSettings(owner,{revision:settings.revision,auto_update:false});
    await call(push('feature/off',2,['Unread']));
    await s.tasks.saveSettings(owner,{revision:off.revision,auto_update:true});
    assert.deepEqual([(await rows()).length,(await rows(B)).length],quiet);
    await db.query(`INSERT INTO task_reads(event_id,state,project_id,group_id,code) SELECT lpad(n::text,64,'0'),'done',$1,$2,'{"news":[]}'::jsonb FROM generate_series(1,$3::int) n`,[project,A,CODE_READS_DAY]);
    await call(push('feature/many',2,['One too many']));
    await db.query(`DELETE FROM task_reads WHERE code='{"news":[]}'::jsonb`);
    assert.deepEqual([(await rows()).length,(await rows(B)).length],[quiet[0],quiet[1]!+1]);
    answer=()=>[];assert.equal(await read(),1);
    // A read keeps the newest news of a busy branch.
    for(let index=0;index<CODE_NEWS+5;index++)await call(push('feature/busy',1,['Step '+index]));
    const busy=(await rows()).at(-1)!.code.news;
    assert.deepEqual([busy.length,busy.at(-1).titles],[CODE_NEWS,['Step '+(CODE_NEWS+4)]]);
    // News that comes while its branch is being read starts the next read.
    answer=async question=>{if(question.group==='Shop team')await call(push('feature/busy',0,['While it was read']));return [];};
    await read();answer=()=>[];
    assert.deepEqual((await rows()).slice(-2).map(row=>[row.state,row.code.news.length,row.gathers===null]),[['done',CODE_NEWS,true],['pending',1,false]]);
    await read();

    // GitHub's pull requests (ADR-0450): the first read of a repository is no news, what happens after it is.
    await db.query(`INSERT INTO github_projects(repo,project_id) VALUES($1,$2)`,[repo,project]);await s.githubPulls.plan(owner);
    const save=(body:Record<string,unknown>)=>s.githubPulls.save(owner,{repo,...body});
    const news_of=async()=>(await rows()).filter(row=>row.code.kind==='pull_request').sort((a,b)=>a.code.number-b.code.number);
    const pull=(number:number,opened:number,updated:number,more:Record<string,unknown>={})=>({number,title:'Change '+number,author:'sam-example',branch:'feature/change-'+number,base:'main',draft:false,state:'open',
      opened_at:ago(opened),closed_at:null,merged_at:null,updated_at:ago(updated),...more});
    await save({pulls:[pull(1,600,300)],events:[{number:1,updated_at:ago(300),events:[{k:'requested',at:ago(300),who:'ali-example',by:'sam-example'}]}]});
    await save({state:{phase:null,page:null,filled:true,problem:null}});
    assert.deepEqual(await news_of(),[]);
    // Two hours later: one more was opened, for Ali's review. Of the older one, what came before then and a review by an
    // app are no news; a comment and an ask taken back are, for the reader to judge.
    await db.query(`UPDATE github_pull_reads SET news_since=now()-interval '2 hours' WHERE repo=$1`,[repo]);
    const second=pull(2,60,58,{title:'Payment API: refunds',branch:'fix/cards'});
    await save({pulls:[pull(1,600,50),second]});
    await save({events:[{number:1,updated_at:ago(50),events:[{k:'requested',at:ago(300),who:'ali-example',by:'sam-example'},{k:'review',at:ago(200),by:'ali-example',said:'approved'},
        {k:'review',at:ago(52),by:'helper[bot]',said:'approved'},{k:'review',at:ago(51),by:'ali-example',said:'commented'},{k:'unrequested',at:ago(50),who:'ali-example'}]},
      {number:2,updated_at:ago(58),events:[{k:'requested',at:ago(59),who:'ali-example',by:'sam-example'}]}],people:[{login:'sam-example',name:'Sam Reed'},{login:'ali-example',name:'Ali T'}]});
    assert.deepEqual((await news_of()).map(row=>[row.state,row.code.number,row.code.news.map((item:any)=>item.what)]),[['pending',1,['commented','unrequested']],['pending',2,['opened','requested']]]);
    answer=question=>question.group==='Payments team'&&question.news.pull_request.number===2?[change(named(question,'Payment API'),['stage'],{stage:'waiting'})]:[];
    assert.equal(await read(),4);
    const asks=last(question=>question.group==='Payments team'&&question.news.pull_request?.number===2);
    const {opened,new:since,...shown}=asks.news.pull_request;
    assert.deepEqual(shown,{repo:'site',number:2,title:'Payment API: refunds',branch:'fix/cards',by:'Sam Reed (sam-example)',state:'open',review_from:['Ali T (ali-example)']});
    assert.deepEqual(untimed(since),[{what:'opened',by:'Sam Reed (sam-example)'},{what:'review requested',by:'Sam Reed (sam-example)',from:'Ali T (ali-example)'}]);
    assert.ok(opened<=since[0].at&&since[0].at<since[1].at);
    assert.deepEqual([asks.pull_requests.map((item:any)=>[item.number,item.state]),titled(asks,asks.news.same_branch)],[[[1,'open']],['Login page','Payment API']],'the project\'s other pull requests beside it');
    assert.deepEqual(untimed(last(question=>question.news.pull_request?.number===1).news.pull_request.new),[{what:'review with comments only',by:'Ali T (ali-example)'},{what:'review request taken back',from:'Ali T (ali-example)'}]);
    task=await s.tasks.get(owner,pay.id);
    assert.deepEqual([task.status,task.activity[0].code],['waiting',{kind:'pull_request',repo:'site',branch:'fix/cards',number:2,what:'requested',url:'https://github.com/example-org/site/pull/2',by:'Sam Reed'}]);
    // The same look again is no news. Merged with an approval, it is one read, and GitHub's own close of it goes unsaid.
    const asking=(await rows()).length,events=(await db.query('SELECT events FROM github_pulls WHERE repo=$1 AND number=2',[repo])).rows[0].events;
    await save({pulls:[second],events:[{number:2,updated_at:ago(58),events}]});
    assert.equal((await rows()).length,asking);
    await save({pulls:[{...second,state:'merged',closed_at:ago(10),merged_at:ago(10),updated_at:ago(10)}]});
    await save({events:[{number:2,updated_at:ago(10),events:[...events,{k:'review',at:ago(20),by:'ali-example',said:'approved'},{k:'merged',at:ago(10),by:'ali-example'},{k:'closed',at:ago(10),by:'ali-example'}]}]});
    answer=()=>[];
    assert.equal(await read(),2);
    assert.deepEqual([asked.at(-1)!.news.pull_request.state,asked.at(-1)!.news.pull_request.new.map((item:any)=>item.what)],['merged',['approved','merged']]);
    // A repository no longer linked takes its reads with it, read or not.
    await save({pulls:[pull(3,5,5)]});
    assert.equal((await news_of()).filter(row=>row.state==='pending').length,1);
    await db.query('DELETE FROM github_projects WHERE repo=$1',[repo]);await s.githubPulls.plan(owner);
    assert.deepEqual(await news_of(),[]);

    // A rebuild reads the news again too, in its place among the messages: of the whole project, or of one group alone.
    await say('Later words',0);
    const held=[(await rows()).length,(await rows(B)).length];
    const whole=await s.taskReads.rebuild(owner,{project,apply:false}) as any,alone=await s.taskReads.rebuild(owner,{project,group:A,apply:false}) as any;
    assert.deepEqual([whole.reads,alone.reads],[held[0]!+held[1]!+5,held[0]!+4],'with the messages and the reaction the groups\' reads hold');
    await s.taskReads.rebuild(owner,{project,group:A,apply:true,operation_id:key+':rebuild'});
    const again=await rows();
    assert.ok(again.every(row=>row.state==='pending'&&Number(row.round)===1&&row.applied.length===0&&row.created_at.toISOString()===row.code.news.at(-1).at));
    assert.ok((await rows(B)).every(row=>row.state!=='pending'&&Number(row.round)===0),'the other group\'s stay');
    while(await s.taskReads.scanNext());
    const before=asked.length;while(await read());
    assert.ok((await rows()).every(row=>row.state==='done'));
    assert.deepEqual([asked.length-before,asked[before]!.news.push.branch],[held[0],'feature/login'],'the oldest first');
    // Each is asked with the chat as it stood at the news.
    assert.deepEqual(asked[before]!.chat.map((item:any)=>item.text??item.reaction).slice(1),[['👀'],'Anything else for this week?']);
    assert.ok(!JSON.stringify(asked).includes('saffronpass'));

    // Disconnected, what GitLab said is forgotten, read or not; a task's history keeps where its change came from.
    await db.query('UPDATE owner_tasks SET deleted_at=NULL WHERE id=$1',[login.id]);
    await call(push('feature/login',0,['Unread']));
    await s.taskCode.set(owner,{project,on:false});
    assert.deepEqual([await rows(),await rows(B)],[[],[]]);
    assert.ok((await s.tasks.get(owner,login.id)).activity.some((item:any)=>item.code?.kind==='merge_request'));
    assert.equal((await db.query('SELECT state FROM task_reads WHERE event_id=$1',[said.id])).rows[0].state,'done','a message\'s read stays');
  } finally {
    // What this test wrote outside the archive goes, so a later test finds no project, repository or read of it.
    await db.query('DELETE FROM task_reads WHERE project_id=$1 OR group_id=ANY($2::text[])',[project,[A,A_TOPIC,B]]);
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);await db.query('DELETE FROM task_workflows WHERE group_id=ANY($1::text[])',[[A,B]]);
    for(const table of ['task_scans','task_code_projects','task_code_branches','github_projects','project_assignments'])await db.query(`DELETE FROM ${table} WHERE project_id=$1`,[project]);
    for(const table of ['github_pulls','github_pull_reads','github_people'])await db.query(`DELETE FROM ${table}`);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  }
});
