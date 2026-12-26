import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {accountIdFor,chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {HttpError} from '../src/http.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import type {SourceReference} from '../src/stores/archive.js';
import {ensureConnection} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {storageServer} from '../src/stores/server.js';
import {fixtureServices} from './fixture-agent.js';
import {readFileForTest} from './fixture-files.js';
import {keyPass,openKey} from './one-time-key-pass.js';
import {GP_GROUP_IDS,MEMBER_GP,MEMBER_GP_OFF,MEMBER_NG,NG_GROUP_IDS,OWNER,fixtureChats,memberAppMembers,seedChats,seedMembers,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null},token=digest('task-words-token'),start=1_800_000_000,bot=9699,dana=MEMBER_NG,eve=MEMBER_GP_OFF,DANA=accountIdFor('telegram',MEMBER_NG);
type Sent=SourceReference&{message:number};
const change=(task:string,words:[string,string][],values:Record<string,unknown>={})=>({task,set:['words'],title:'',stage:'',priority:0,waits_on:[],blocked_by:[],due:'',item:'',sure:true,why:'The message says so.',
  words:words.map(([place,says])=>({in:place,says})),...values});

/** A project of its own with two groups: the yard team and the suppliers. `answers` are what the model says to a read, `finds` what it finds for a
 *  task that keeps no words yet; `asked` holds each question. */
async function yard(name:string) {
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-words-')),key=name+':'+Date.now();
  const tail=Number(String(Date.now()).slice(-9)),YARD_TG='-100'+tail,SHOP_TG='-100'+(tail+1),YARD=chatIdFor('telegram',YARD_TG),SHOP=chatIdFor('telegram',SHOP_TG),project=digest(key+':project');
  const served=[...GP_GROUP_IDS,...NG_GROUP_IDS,YARD_TG,SHOP_TG],policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served,topic_memory:'group' as const},base=fixtureChats(served);
  const group=(id:string,title:string)=>({id,app:'telegram' as const,kind:'group' as const,parent_id:null,topic_key:null,state:'active' as const,title,is_forum:false,account_id:null,app_type:'supergroup'});
  const fixture:FixtureChats={...base,chats:[...base.chats,group(YARD,'Yard team'),group(SHOP,'Suppliers')],
    ids:[...base.ids,{app:'telegram',external_id:YARD_TG,chat_id:YARD,state:'current'},{app:'telegram',external_id:SHOP_TG,chat_id:SHOP,state:'current'}]};
  const restoreChats=installChatsForTest(chatDirectory(fixture)),restoreMembers=installMembersForTest(memberAppMembers()),asked:any[]=[];
  const model={answers:(_question:any):unknown[]=>[],finds:(_question:any):unknown[]=>[]};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:token,policy:()=>policy,
    runtime:async(operation,input:any)=>{
      if(operation==='guard.detect')return {literals:String(input.text).includes('saffronpass')?['saffronpass']:[]};
      if(operation!=='tasks.read')return {state:'done'};
      const question=JSON.parse(JSON.stringify(input.question));asked.push(question);
      return {changes:input.mode==='words'?model.finds(question):model.answers(question)};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=20;
  // One Telegram update, `at` minutes after the start; its message is number `id`, or the next one.
  const update=async(chat:string,at:number,fields:Record<string,unknown>,text:string|null,id=++serial):Promise<Sent>=>{
    const number=++serial,[kind,value]=Object.entries(fields)[0]!,sent={date:start+at*60,chat:{id:Number(chat),type:'supergroup'},message_id:id,...value as object};
    const envelope:Envelope={version:1,key:key+':'+number,origin:'live',bot_id:String(bot),kind:'telegram_update',scope:chat,source_id:String(id),revision:String(number),occurred_at:String(start+at*60),text,
      payload:{update_id:number,[kind]:sent}};
    const {reference}=(await s.capture.capture(envelope)).source;await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:id};
  };
  const from=(id:string,first_name:string)=>({from:{id:Number(id),is_bot:false,first_name}});
  const say=(who:string,name:string,text:string,at:number,{chat=YARD_TG,replies=0,id=undefined as number|undefined}={})=>update(chat,at,{[id?'edited_message':'message']:{...from(who,name),text,
    ...(replies?{reply_to_message:{message_id:replies,date:start}}:{}),...(id?{date:start,edit_date:start+at*60}:{})}},text,id);
  const quote=(event:string,from:number,says:string)=>({event,from,to:from+says.length,hash:digest(says).slice(0,16)});
  const keeps=async(id:string)=>(await db.query('SELECT title,said,notes FROM owner_tasks WHERE id=$1',[id])).rows[0];
  await seedChats(db,fixture);await seedMembers(db,memberAppMembers());
  await s.guards.reconcile();await s.configuration.configure(policy as any,'on');
  await db.query('DELETE FROM task_reads');await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
  await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'Yard','','active',1,false)`,[project]);
  await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) SELECT space,$1,'assigned',1 FROM unnest($2::text[]) space`,[project,[YARD,SHOP]]);
  await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
  await ensureConnection(db as any,'telegram',String(bot));
  const server=storageServer(s,{service:'nocheh-app',token,dataDir:root,guardMode:'on',assistant:policy} as never,(async()=>({})) as never);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const ask=async(method:string,path:string,body?:unknown,pass=token):Promise<[number,any]>=>{
    const answer=await fetch(`http://127.0.0.1:${(server.address() as {port:number}).port}${path}`,{method,headers:{authorization:'Bearer '+pass,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return [answer.status,await answer.json()];};
  // A task as the agent gets it when it answers the message `event` of a chat.
  const got=async(space:string,event:string,task:string)=>{const {epoch,generation}=await s.guards.state();
    return ask('GET','/v1/owner/tasks/'+task,undefined,await openKey(db,keyPass(token,space===OWNER?null:space,Date.now()+600000,event,{space,revision:epoch,guard_epoch:epoch,generation})));};
  const close=async()=>{
    await new Promise(resolve=>server.close(resolve));
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    await db.query('DELETE FROM project_assignments WHERE project_id=$1',[project]);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    restoreChats();restoreMembers();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  };
  return {s,db,key,project,YARD,SHOP,SHOP_TG,YARD_TG,model,asked,update,from,say,quote,keeps,ask,got,close};
}
const fixture={skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000};
const minute=(at:number)=>new Date((start+at*60)*1000).toISOString().slice(0,16).replace('T',' ');

// ADR-0530: a task keeps where the words that tell its work stand, and they are read from their messages each time.
test('a task shows the words of its messages as these are now, and to a chat only those that the chat may read',fixture,async()=>{
  const yard_=await yard('task-words'),{s,db,key,project,YARD,SHOP,SHOP_TG,YARD_TG,model,asked,update,from,say,quote,keeps,got}=yard_;
  // What the next read is shown of a task: a message about nothing asks for one.
  let at=100;
  const shown=async(title:string,chat=YARD_TG)=>{
    model.answers=()=>[];await say(eve,'Eve','Lunch is here',at++,{chat});assert.equal(await s.taskReads.run(),1);
    return asked.at(-1).tasks.find((task:any)=>task.title===title)?.said?.map(({from,says}:any)=>[from,says]);
  };
  const read=async(sent:Promise<Sent>|Sent,answers:(question:any)=>unknown[])=>{model.answers=answers;const {id}=await sent;assert.equal(await s.taskReads.run(),1);
    return (await db.query('SELECT state,applied,unsure FROM task_reads WHERE event_id=$1',[id])).rows[0];};
  const listed=(question:any,title:string)=>question.tasks.find((task:any)=>task.title===title).id as string;
  try {
    // Nobody states the work in one message: its words come from two, and the task keeps them as they were said, the oldest first.
    const hard=await say(dana,'Dana','The sign at the gate is hard to read, the code is saffronpass',0);await read(hard,()=>[]);
    const paint=await say(MEMBER_GP,'Mira','I will paint it again on Monday',2,{replies:hard.message}),title='Paint the sign at the gate again';
    let row=await read(paint,()=>[change('new',[['message','paint it again on Monday'],['replies_to.0','The sign at the gate is hard to read']],{set:['title','words'],title})]);
    const sign=row.applied[0].task as string,first=quote(hard.id,0,'The sign at the gate is hard to read'),again=quote(paint.id,7,'paint it again on Monday');
    assert.deepEqual(await keeps(sign),{title,said:[first,again],notes:''});
    assert.deepEqual(await shown(title),[['Dana','The sign at the gate is hard to read'],['Mira','paint it again on Monday']]);
    assert.deepEqual(asked.at(-1).tasks[0].said.map((one:any)=>one.at),[minute(0),minute(2)]);
    // The message that only gave it words is one of its own from now on: an answer to it is about the task.
    await read(say(eve,'Eve','I saw it too',4,{replies:hard.message}),()=>[]);
    assert.deepEqual(asked.at(-1).replies_to.map((one:any)=>one.tasks),[[listed(asked.at(-1),title)]]);

    // An edit that moves the words changes nothing of the task; one that takes them out leaves what the message says now; and the words that a
    // read then brings from it stand where the ones were that it no longer has.
    await read(say(dana,'Dana','Hi all. The sign at the gate is hard to read from the road',5,{id:hard.message}),question=>[change(listed(question,title),[['message','hard to read from the road']])]);
    assert.deepEqual(await shown(title),[['Dana','The sign at the gate is hard to read from the road'],['Mira','paint it again on Monday']]);
    const edited=await say(dana,'Dana','The sign at the gate must be taken down',6,{id:hard.message});
    await read(edited,()=>[]);
    assert.deepEqual((await shown(title))[0],['Dana','The sign at the gate must be taken down']);
    await read(say(dana,'Dana','Correction: the sign must be taken down first',7,{id:hard.message}),question=>[change(listed(question,title),[['message','the sign must be taken down first']])]);
    assert.deepEqual([(await keeps(sign)).said.length,await shown(title)],[2,[['Dana','the sign must be taken down first'],['Mira','paint it again on Monday']]]);

    // Of many messages a read is shown the one that the work began with and the two newest.
    for(const [index,words] of ['use the red paint','two coats of it'].entries())await read(say(eve,'Eve','Please '+words,10+index),question=>[change(listed(question,title),[['message',words]])]);
    assert.deepEqual((await shown(title)).map(([,says]:string[])=>says),['the sign must be taken down first','use the red paint','two coats of it']);

    // The other group of the project adds to it. The agent is told these words as far as the chat it answers may read them, and that others wrote them.
    const price=await say(dana,'Dana','The red paint costs 40',20,{chat:SHOP_TG});await read(price,question=>[change(listed(question,title),[['message','The red paint costs 40']])]);
    assert.equal((await keeps(sign)).said.length,5);
    const asks=await update(OWNER,21,{message:{...from(OWNER,'Owner'),chat:{id:Number(OWNER),type:'private'},text:'What about the sign?'}},'What about the sign?');while(await s.taskReads.run());
    const told=async(space:string,event:string)=>{const [status,task]=await got(space,event,sign);return [status,task.title,task.said?.map(({from,says}:any)=>[from,says]),task.written_by_others,task.others_wrote];};
    assert.deepEqual(await told(OWNER,asks.id),[200,title,[['Dana','the sign must be taken down first'],['Eve','two coats of it'],['Dana','The red paint costs 40']],['title','said'],true]);
    assert.deepEqual((await told(YARD,paint.id))[2],[['Dana','the sign must be taken down first'],['Eve','two coats of it']]);
    assert.deepEqual((await told(SHOP,price.id))[2],[['Dana','The red paint costs 40']]);

    // Words that Nocheh read in a picture, and the item of a to-do list.
    const photo=await update(YARD_TG,30,{message:{...from(dana,'Dana'),photo:[{file_id:key+'photo',file_unique_id:'photo',width:90,height:60,file_size:12}],caption:'For the shed'}},'For the shed');
    await readFileForTest(s,photo,'extracted_text','Opening hours 9 to 6');
    row=await read(photo,()=>[change('new',[['message','Opening hours 9 to 6'],['message','For the shed']],{set:['title','words'],title:'Opening hours for the shed'})]);
    assert.deepEqual(await shown('Opening hours for the shed'),[['Dana','For the shed … Opening hours 9 to 6']]);
    const checklist={title:'Gate work',tasks:[{id:1,text:'Oil the hinges'},{id:2,text:'Hang the lamp'}]};
    await read(update(YARD_TG,31,{message:{...from(dana,'Dana'),checklist}},null),()=>['Oil the hinges','Hang the lamp'].map((says,index)=>change('n'+(index+1),[['message',says]])));
    assert.deepEqual(await shown('Hang the lamp'),[['Dana','Hang the lamp']]);

    // The page of a task shows each message that gave it words, also one that is no part of a change and that nothing answers.
    await read(say(eve,'Eve','The ladder is broken',35),()=>[]);
    row=await read(say(MEMBER_GP,'Mira','I order a new one today',36),question=>[change('new',[['chat.'+(question.chat.length-1),'The ladder is broken'],['message','order a new one']],{set:['title','words'],title:'Order a new ladder'})]);
    assert.deepEqual((await s.taskMessages.list(row.applied[0].task,'owner')).messages.map(one=>one.text),['The ladder is broken','I order a new one today']);

    // A guess holds its words too, so the task has them once the owner adds it.
    const maybe=await say(eve,'Eve','Maybe a bench would be nice at the gate',40);
    row=await read(maybe,()=>[change('new',[['message','a bench would be nice at the gate']],{set:['title','words'],title:'A bench at the gate',sure:false})]);
    assert.equal(row.applied.length,0);
    await s.taskReads.resolve(owner,maybe.id,{index:0,action:'apply',operation_id:key+':apply'});
    assert.deepEqual(await shown('A bench at the gate'),[['Eve','a bench would be nice at the gate']]);

    // An answer that was kept when its pass died is not asked for again, and still knows where its words stand.
    const apply=s.tasks.autoApply;s.tasks.autoApply=async()=>{throw new HttpError(500,'fixture_down');};
    const roof=await say(dana,'Dana','The roof of the shed leaks',41);model.answers=()=>[change('new',[['message','The roof of the shed leaks']],{set:['title','words'],title:'Roof of the shed leaks'})];
    await s.taskReads.run();s.tasks.autoApply=apply;
    const count=asked.length;await db.query("UPDATE task_reads SET next_at=now() WHERE state='pending'");assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.length,count);
    assert.deepEqual((await db.query('SELECT said FROM owner_tasks WHERE project_id=$1 AND title=$2',[project,'Roof of the shed leaks'])).rows[0].said,[quote(roof.id,0,'The roof of the shed leaks')]);

    // A message that the owner hid says nothing any more, to no one.
    await s.retirements.set(owner,paint.id,{retired:true,expected_revision:0,operation_id:key+':hide'});await s.prepared.settled();
    assert.deepEqual((await shown(title)).map(([,says]:string[])=>says),['the sign must be taken down first','two coats of it','The red paint costs 40']);

    // A title that a person wrote gives way to what is said later, and to nothing that was sent before. The words count either way.
    const {revision}=await s.tasks.get(owner,sign),names=(title:string,words:string)=>(question:any)=>[change(listed(question,'The sign'),[['message',words]],{set:['title','words'],title})];
    await s.tasks.update(owner,sign,{operation_id:key+':sign',expected_revision:revision,title:'The sign'});
    await read(say(dana,'Dana','The sign needs a frame',-60000),names('Frame for the sign','needs a frame'));
    const held=await keeps(sign);assert.deepEqual([held.title,held.said.length],['The sign',6]);
    await read(say(dana,'Dana','No, let us make the sign bigger',50),names('Make the sign bigger','make the sign bigger'));
    assert.deepEqual([(await keeps(sign)).title,(await keeps(sign)).said.length],['Make the sign bigger',7]);
    assert.ok(!JSON.stringify(asked).includes('saffronpass'));
  } finally {await yard_.close();}
});

test('the open tasks from before are given the words and the titles of their chat, and the owner can take that back at once',fixture,async()=>{
  const yard_=await yard('task-rewords'),{s,db,key,project,YARD,SHOP,model,asked,say,quote,keeps,ask}=yard_;
  // A task as a read added it before it kept any words, from the message of `event`.
  const old=async(name:string,event:Sent,title:string,notes='',group=YARD)=>(await s.tasks.autoApply({event:event.id,project,group,writer:{account:DANA,name:'Dana'}},{key:name,task:null,body:{title,notes},why:'Dana asks for it.'})).id;
  const run=(body:Record<string,unknown>={})=>s.taskRewords.run(owner,{project,apply:true,operation_id:key+':run',...body}) as Promise<any>;
  const revision=async(id:string)=>(await s.tasks.get(owner,id)).revision;
  try {
    model.answers=()=>[];
    const hard=await say(dana,'Dana','The sign at the gate is hard to read, the code is saffronpass',0),paint=await say(MEMBER_GP,'Mira','I will paint it again on Monday',2,{replies:hard.message});
    const lunch=await say(eve,'Eve','Lunch is here',3),lamp=await say(dana,'Dana','We need a lamp there too',20),bench=await say(OWNER,'Owner','A bench for the shed, please',21);
    while(await s.taskReads.run());
    const settings=await s.tasks.settings(owner);await s.tasks.saveSettings(owner,{revision:settings.revision,title_language:'English'});
    const sign=await old('sign',paint,'Implement gate sign improvement','Improve the readability of the sign.'),light=await old('light',lamp,'Implement lighting','Add lighting.'),seat=await old('seat',bench,'Provide seating',''),
      vague=await old('vague',lunch,'Handle lunch logistics','Coordinate the lunch.'),there=await old('there',lamp,'Work of the other group','',SHOP);
    // None of these is done: the title of one, and all of another, are a person's; one is finished; and one has its words already.
    const renamed=await old('renamed',lamp,'Lamp');await s.tasks.update(owner,renamed,{operation_id:key+':rename',expected_revision:await revision(renamed),title:'Lamp at the gate'});
    await s.tasks.create(owner,{operation_id:key+':own',title:'Call the painter',scope:project});
    const ended=await old('ended',lamp,'Ended work');await s.tasks.update(owner,ended,{operation_id:key+':end',expected_revision:await revision(ended),state:'done'});
    await s.tasks.autoApply({event:lamp.id,project,group:YARD,writer:{owner:true}},{key:'has',task:null,body:{title:'We need a lamp',said:[quote(lamp.id,0,'We need a lamp there too')]}});
    // Notes that a person wrote stay.
    await s.tasks.update(owner,light,{operation_id:key+':notes',expected_revision:await revision(light),notes:'Ask Eve for the ladder.'});
    const before=(await db.query('UPDATE owner_tasks SET updated_at=$2 WHERE project_id=$1 RETURNING updated_at',[project,new Date(Date.now()-40*86400000)])).rows[0].updated_at;

    // First how much there is to do, which asks nothing of a model.
    const count=asked.length;
    assert.deepEqual(await s.taskRewords.run(owner,{project,apply:false}),{apply:false,tasks:5,model_calls:'30 to 40'});
    assert.deepEqual([(await s.taskRewords.run(owner,{project,group:YARD,apply:false}) as any).tasks,(await s.taskRewords.run(owner,{project,group:SHOP,apply:false}) as any).tasks,asked.length],[4,1,count]);

    // Then a few at a time. The model is shown the task as it is, and the chat it comes from, with the messages that are its own marked.
    const answers:Record<string,()=>unknown[]>={
      'Implement gate sign improvement':()=>[change('new',[['messages.1','paint it again on Monday'],['messages.0','The sign at the gate is hard to read']],{set:['title','words'],title:'Paint the sign at the gate again'})],
      'Implement lighting':()=>[change('new',[['messages.3','a lamp there']],{set:['title','words'],title:'A lamp there'})],
      'Provide seating':()=>[change('new',[['messages.4','A bench for the shed']])],
      'Handle lunch logistics':()=>[],
      'Work of the other group':()=>{throw new HttpError(400,'task_words_contract_rejected');},
    };
    model.finds=question=>answers[question.task.title]!();
    let done=await run(),total={titled:0,words_only:0,no_words:0,changed:0,failed:0};
    const add=(more:any)=>{for(const name of Object.keys(total) as (keyof typeof total)[])total[name]+=more[name];};add(done);
    assert.deepEqual([done.left,typeof done.next],[2,'string']);
    done=await run({after:done.next});add(done);
    assert.deepEqual([done.left,done.next,total],[0,undefined,{titled:2,words_only:1,no_words:1,changed:0,failed:1}]);
    const question=asked.find(one=>one.task?.title==='Implement gate sign improvement');
    assert.deepEqual([question.task,question.title_language],[{title:'Implement gate sign improvement',notes:'Improve the readability of the sign.'},'English']);
    assert.deepEqual(question.messages.map(({text,from,replies_to,tied}:any)=>[from,text,replies_to?.text,tied]),[['Dana','The sign at the gate is hard to read, the code is ***',undefined,true],
      ['Mira','I will paint it again on Monday','The sign at the gate is hard to read, the code is ***',true],['Eve','Lunch is here',undefined,undefined],['Dana','We need a lamp there too',undefined,undefined],
      ['Owner','A bench for the shed, please',undefined,undefined]]);
    assert.ok(question.messages.every((message:any)=>/^m\d$/.test(message.id)&&message.at===minute({Eve:3,Mira:2,Owner:21}[message.from as string]??(message.id==='m1'?0:20))));

    // The title and the words come in one change, in the place of the notes that Nocheh wrote, and leave the task as old as it was.
    assert.deepEqual(await keeps(sign),{title:'Paint the sign at the gate again',said:[quote(hard.id,0,'The sign at the gate is hard to read'),quote(paint.id,7,'paint it again on Monday')],notes:''});
    assert.deepEqual(await keeps(light),{title:'A lamp there',said:[quote(lamp.id,8,'a lamp there')],notes:'Ask Eve for the ladder.'});
    assert.deepEqual(await keeps(seat),{title:'Provide seating',said:[quote(bench.id,0,'A bench for the shed')],notes:''});
    for(const [id,title] of [[vague,'Handle lunch logistics'],[there,'Work of the other group'],[renamed,'Lamp at the gate']] as const)assert.deepEqual([(await keeps(id)).title,(await keeps(id)).said],[title,[]]);
    const now=await s.tasks.get(owner,sign);
    assert.deepEqual([now.activity[0].actor,now.activity[0].why,now.activity[0].undo,new Date(now.updated_at).getTime()],[{kind:'nocheh'},'Its title now says it as the chat did.',true,new Date(before).getTime()]);
    // Whose words a title is made of stays known (ADR-0300): the owner's only when all of them are.
    const writers=(await db.query(`SELECT task_id,by,account_id FROM owner_task_writers WHERE field='title' AND task_id=ANY($1::text[])`,[[sign,light]])).rows;
    assert.deepEqual(new Map(writers.map(({task_id,by,account_id})=>[task_id,[by,account_id]])),new Map([[sign,['person',DANA]],[light,['person',DANA]]]));

    // The same request once more does only what is left, and one that no model answers says so and changes nothing.
    model.finds=()=>[];
    assert.equal((await s.taskRewords.run(owner,{project,apply:false}) as any).tasks,2);
    model.finds=()=>{throw new HttpError(503,'auth_unavailable');};
    await assert.rejects(run(),{status:503});
    await db.query(`INSERT INTO task_scans(id,project_id,groups,until,fresh) VALUES($1,$2,$3,now(),true)`,[digest(key+':scan'),project,[YARD]]);
    await assert.rejects(run(),{status:409,code:'task_scan_running'});
    await db.query('DELETE FROM task_scans WHERE project_id=$1',[project]);
    for(const bad of [{},{project},{project:'yard',apply:false},{project,apply:true},{project,apply:false,operation_id:'x'},{project,apply:true,operation_id:'x',after:'sign'},{project,apply:false,days:3},{project,apply:false,group:7}])
      await assert.rejects(s.taskRewords.run(owner,bad),{status:400,code:'invalid_task_words_run'},JSON.stringify(bad));
    await assert.rejects(s.taskRewords.run(owner,{project:'f'.repeat(64),apply:false}),{status:404,code:'task_scope_not_found'});
    await assert.rejects(s.taskRewords.run({admin:false,scope:OWNER},{project,apply:false}),{status:403});

    // All of it is taken back at once, through the owner's own page; a task that got another title since keeps that one. Then it can be done again.
    await s.tasks.update(owner,light,{operation_id:key+':later',expected_revision:await revision(light),title:'A lamp at the gate'});
    assert.deepEqual(await ask('POST','/v1/tasks/words/undo',{operation_id:key+':undo',run:key+':run'}),[200,{undone:2,changed:1}]);
    assert.deepEqual(await ask('POST','/v1/tasks/words',{project,apply:false}),[200,{apply:false,tasks:4,model_calls:'24 to 32'}]);
    assert.equal((await ask('POST','/v1/tasks/words/undo',{operation_id:key+':undo-2',run:'no such run'}))[0],404);
    assert.deepEqual([await keeps(sign),(await keeps(light)).title,await keeps(seat)],[{title:'Implement gate sign improvement',said:[],notes:'Improve the readability of the sign.'},'A lamp at the gate',
      {title:'Provide seating',said:[],notes:''}]);
    assert.equal(new Date((await s.tasks.get(owner,sign)).updated_at).getTime(),new Date(before).getTime());
  } finally {await yard_.close();}
});
