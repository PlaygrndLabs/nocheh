import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {canonical,digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {ChatSendRepository,chatSend,journalRetentionDays,type ChatSend} from '../src/stores/chat-sends.js';
import {CaptureCoordinator} from '../src/stores/capture.js';
import {ChatRepository,startChatDirectory} from '../src/stores/chats.js';
import type {AssistantPolicy} from '../src/assistant-policy.js';

const record=(fields:Partial<ChatSend>={}):ChatSend=>({version:2,key:'send:telegram:4242:'+randomUUID().replace(/-/g,''),channel:'telegram',account:'4242',
  at:new Date().toISOString(),kind:'reply',method:'sendMessage',chat:'-1001234',thread:null,message_id:'7',detail:null,state:'sent',status:200,
  error_code:null,reference:'telegram:4242:update:1',ms:120,...fields});

test('a send record has a closed, content-free shape',()=>{
  const valid=record();
  assert.deepEqual(chatSend(valid),valid);
  assert.deepEqual(chatSend(JSON.parse(canonical(valid))),valid,'canonical JSON reads back the same');
  const {account,thread,detail,...required}=valid;void account;void thread;void detail;
  assert.equal(chatSend({...required,account:'4242'})?.thread,null,'an absent nullable field reads as null');
  // A record older front doors wrote names the topic and message as numbers; it reads as version 2, with text ids.
  const {thread:_thread,...older}=valid;
  assert.deepEqual(chatSend({...older,version:1,topic:7,message_id:7}),{...valid,thread:'7',message_id:'7'});
  assert.equal(chatSend({...older,version:1,topic:'7',message_id:7}),null,'version 1 numbers stay numbers');
  // An app other than Telegram names its chat, thread and message its own way (ADR-0252).
  const slack=record({channel:'slack',key:'send:slack:T0EXAMPLE:'+'b'.repeat(32),account:'T0EXAMPLE',chat:'C0EXAMPLE1',
    thread:'1700000000.000200',message_id:'1700000000.000300'});
  assert.deepEqual(chatSend(slack),slack);
  const reaction=record({kind:'reaction',method:'setMessageReaction',detail:'👀',reference:null});
  assert.equal(chatSend(reaction)?.detail,'👀');assert.equal(chatSend({...reaction,detail:'clear'})?.detail,'clear');
  const failed=record({state:'failed',status:400,error_code:'reaction_not_allowed'});assert.ok(chatSend(failed));
  for(const [why,value] of Object.entries({
    'a text field':{...valid,text:'Synthetic message text'},'an unknown field':{...valid,description:'Bad Request: chat not found'},
    'a missing state':(({state,...rest})=>{void state;return rest;})(valid),'another version':{...valid,version:3},
    'a key of another account':{...valid,key:'send:telegram:999:'+'a'.repeat(32)},'a key with text':{...valid,key:'send:telegram:4242:hello'},
    'a key of another channel':{...valid,key:'send:slack:4242:'+'a'.repeat(32)},'an upper-case channel':{...valid,channel:'Telegram'},
    'a time without milliseconds':{...valid,at:'2026-11-11T18:45:35Z'},'an impossible time':{...valid,at:'2026-02-30T18:45:35.000Z'},
    'a local time':{...valid,at:'2026-11-11T18:45:35.123+01:00'},'an unknown kind':{...valid,kind:'message'},'typing, which is never recorded':{...valid,kind:'typing',method:'sendChatAction',reference:null},'an unknown state':{...valid,state:'done'},
    'a method with spaces':{...valid,method:'send message'},'a chat name':{...valid,chat:'Team chat'},'a numeric chat':{...valid,chat:-1001234},
    'a numeric message id':{...valid,message_id:7},'a topic field in version 2':{...valid,topic:7},'a thread with spaces':{...valid,thread:'7 8'},
    'detail on a reply':{...valid,detail:'👀'},
    'a reaction with words':{...reaction,detail:'looks good'},'a long reaction':{...reaction,detail:'👀'.repeat(17)},
    'a sent record with a code':{...valid,error_code:'rejected'},'an error description':{...failed,error_code:'Bad Request: chat not found'},
    'a status past 999':{...valid,status:1000},'a string status':{...valid,status:'200'},'a reference with text':{...valid,reference:'notice: your task is due'},
    'a long reference':{...valid,reference:'a'.repeat(301)},'a negative duration':{...valid,ms:-1},'an array':[valid],
  }))assert.equal(chatSend(value),null,why);
  assert.equal(journalRetentionDays(''),0);assert.equal(journalRetentionDays(' 30 '),30);assert.equal(journalRetentionDays('3650'),3650);
  for(const value of ['-1','3651','1.5','x'])assert.throws(()=>journalRetentionDays(value),/invalid_journal_retention/);
});

test('send records drain once from the spool, list newest first with chat names, sum problems for Health and expire',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-chat-sends-')),spool=join(root,'spool','sends');
  const policy:AssistantPolicy={enabled:true,owner_id:'123',group_ids:[]},chats=new ChatRepository(stores,()=>policy);
  const sends=new ChatSendRepository(stores.control,chats),owner:Reader={admin:true,scope:null};
  await startChatDirectory(stores.control,()=>policy);
  const write=async(value:unknown,name=digest((value as ChatSend).key)+'.json')=>{await mkdir(spool,{recursive:true});await writeFile(join(spool,name),canonical(value));return name;};
  const count=async()=>(await stores.control.query('SELECT count(*)::int AS count FROM chat_sends')).rows[0].count as number;
  try {
    assert.deepEqual(await sends.drain(root),{recorded:0,rejected:0},'no spool directory is nothing to do');
    assert.deepEqual(await sends.summary(),{window_hours:24,sent:0,failed:0,uncertain:0,not_sent:0,problems:0,problem_kinds:{},last_problem_at:null,latest_problems:[]});

    // Drain: valid records enter once; anything that can never become valid is removed without a row.
    const first=record(),second=record({kind:'reaction',method:'setMessageReaction',detail:'👍',reference:null,message_id:'9'});
    const firstName=await write(first);await write(second);
    await write({...record(),text:'Synthetic message text'});await write(record(),'0'.repeat(64)+'.json');
    await writeFile(join(spool,'f'.repeat(64)+'.json'),'{not json');await writeFile(join(spool,'.pending.tmp'),'{}');
    assert.deepEqual(await sends.drain(root),{recorded:2,rejected:3});
    assert.deepEqual((await readdir(spool)).sort(),['.pending.tmp'],'inserted and invalid files are removed; other names are left alone');
    assert.equal(await count(),2);
    const saved=(await stores.control.query('SELECT * FROM chat_sends WHERE record_key=$1',[second.key])).rows[0];
    assert.equal(saved.detail,'👍');assert.equal(saved.account,'4242');assert.equal(saved.at.toISOString(),second.at);
    // A repeat of the same file, as after a crash between insert and unlink, adds nothing.
    assert.equal(await write(first),firstName);
    assert.deepEqual(await sends.drain(root),{recorded:0,rejected:0});assert.equal(await count(),2);assert.deepEqual(await readdir(spool),['.pending.tmp']);
    // A database outage keeps valid records for the next pass and still drops invalid ones.
    const down=new Proxy(stores.control,{get(target,key){
      const value=Reflect.get(target,key);return key==='query'?async()=>{throw Error('fixture database outage');}:typeof value==='function'?value.bind(target):value;
    }});
    const waiting=record({state:'uncertain',status:0,error_code:'timed_out'}),waitingName=await write(waiting);await write({...record(),version:3});
    await assert.rejects(new ChatSendRepository(down).drain(root),/fixture database outage/);
    assert.deepEqual((await readdir(spool)).sort(),['.pending.tmp',waitingName]);
    assert.deepEqual(await sends.drain(root),{recorded:1,rejected:0});assert.equal(await count(),3);
    await stores.control.query('DELETE FROM chat_sends');

    // Health: the last day's counts; harmless codes, such as a group that takes no reactions, are listed but never problems.
    const now=Date.now(),ago=(minutes:number)=>new Date(now-minutes*60000).toISOString(),group='-100'+(now%1000000000),other='-100'+(now%1000000000+1);
    const rows=[
      record({at:ago(60*24*30),state:'failed',status:403,error_code:'bot_blocked',chat:'123'}),
      record({at:ago(50),chat:group}),record({at:ago(40),chat:group,thread:'7'}),
      record({at:ago(30),kind:'reaction',method:'setMessageReaction',detail:'👀',state:'failed',status:400,error_code:'reaction_not_allowed',chat:group,reference:null}),
      // A reaction to a message its sender deleted first is listed, never a problem; a reply to a missing message stays one below.
      record({at:ago(28),kind:'reaction',method:'setMessageReaction',detail:'👍',state:'failed',status:400,error_code:'message_not_found',chat:group,reference:null}),
      record({at:ago(25),kind:'card_update',method:'editMessageText',state:'failed',status:400,error_code:'message_not_modified',chat:other}),
      record({at:ago(20),kind:'button_answer',method:'answerCallbackQuery',state:'failed',status:400,error_code:'button_answer_expired',chat:null,message_id:null}),
      record({at:ago(15),state:'not_sent',status:0,error_code:'rate_limited',chat:other}),
      record({at:ago(10),state:'uncertain',status:0,error_code:'timed_out',chat:other,message_id:null}),
      record({at:ago(5),kind:'setup',method:'deleteWebhook',state:'uncertain',status:502,error_code:'server_error',chat:null,message_id:null,reference:null}),
    ];
    for(const value of rows)await write(value);
    assert.deepEqual(await sends.drain(root,4),{recorded:4,rejected:0},'one pass takes at most its limit');
    assert.deepEqual(await sends.drain(root),{recorded:rows.length-4,rejected:0});
    // Names come from the chat records: a captured message's title, or the owner's refresh; a chat Nocheh never saw
    // stays unnamed. Each send names its Nocheh chat, found by the chat's Telegram id (ADR-0252).
    const capture=new CaptureCoordinator(new ArchiveRepository(stores.archive),stores.control,undefined,chats);
    for(const [scope,title,id] of [[group,'Captured name',1],[other,'Other group',2]] as const) {
      const event:Envelope={version:1,key:'chat-sends:'+now+':'+id,origin:'live',kind:'telegram_update',bot_id:'4242',scope,source_id:String(id),revision:'1',occurred_at:null,
        text:'Synthetic',payload:{update_id:id,message:{message_id:'1',date:1,chat:{id:Number(scope),type:'supergroup',title},from:{id:123},text:'Synthetic'}}};
      await capture.capture(event);
    }
    const ids=new Map((await stores.control.query('SELECT external_id,chat_id FROM chat_ids WHERE external_id=ANY($1::text[])',[[group,other]])).rows.map(row=>[row.external_id,row.chat_id]));
    assert.equal(ids.size,2);
    const summary=await sends.summary(new Date(now));
    assert.deepEqual({...summary,latest_problems:undefined},{window_hours:24,sent:2,failed:4,uncertain:2,not_sent:1,problems:2,
      problem_kinds:{reply:1,setup:1},last_problem_at:ago(5),latest_problems:undefined});
    assert.deepEqual(summary.latest_problems.map(row=>[row.kind,row.error_code,row.chat_title]),
      [['setup','server_error',null],['reply','timed_out','Other group']]);
    const reply=summary.latest_problems[1]!;
    assert.deepEqual(Object.keys(reply),['id','at','channel','kind','method','chat','chat_id','chat_title','thread','topic','message_id','detail','state','status','error_code','reference','ms','problem','recovered']);
    assert.equal(reply.chat_id,ids.get(other),'a send drained before the chat was recorded gets its chat when listed');
    assert.equal(typeof reply.id,'string');assert.equal(reply.problem,true);assert.equal(reply.recovered,false);assert.equal(reply.at,ago(10));
    assert.equal(JSON.stringify(summary).includes('Synthetic'),false,'no message content reaches Health');
    // The newest problem of any age, even with none in the last day.
    const later=await sends.summary(new Date(now+86400000*2));
    assert.equal(later.problems,0);assert.deepEqual(later.latest_problems,[]);assert.equal(later.last_problem_at,ago(5));

    // The owner's list: newest first, paged by id, filtered to problems or one kind.
    const all:any[]=[];let before='';
    for(;;){const page=await sends.list(owner,{limit:4,before});all.push(...page.records);if(!page.next)break;assert.equal(page.records.length,4);before=page.next;}
    assert.deepEqual(all.map(row=>row.at),[...rows].map(row=>row.at).sort().reverse());
    assert.equal(new Set(all.map(row=>row.id)).size,rows.length);
    const inTopic=all.find(row=>row.thread==='7');
    assert.deepEqual([inTopic?.topic,inTopic?.chat_title,inTopic?.chat_id],[7,'Captured name',ids.get(group)],'a topic with no row is its chat');
    const reactions=all.filter(row=>row.kind==='reaction'),reaction=reactions.find(row=>row.detail==='👀');
    assert.deepEqual([reaction.detail,reaction.message_id,reaction.chat_title,reaction.problem],['👀','7','Captured name',false]);
    assert.deepEqual(reactions.map(row=>[row.detail,row.state,row.error_code,row.problem]),
      [['👍','failed','message_not_found',false],['👀','failed','reaction_not_allowed',false]],'kept in the records, never a problem');
    // A send drained once its chat is recorded holds the chat in its row.
    const known=record({at:ago(1),chat:group,thread:'7'});await write(known);
    assert.deepEqual(await sends.drain(root),{recorded:1,rejected:0});
    assert.equal((await stores.control.query('SELECT chat_id,topic,message_id FROM chat_sends WHERE record_key=$1',[known.key])).rows[0].chat_id,ids.get(group));
    await stores.control.query('DELETE FROM chat_sends WHERE record_key=$1',[known.key]);
    assert.deepEqual(all.filter(row=>row.problem).map(row=>row.error_code),['server_error','timed_out','bot_blocked']);
    const problems=await sends.list(owner,{filter:'problems'});
    assert.deepEqual(problems.records.map(row=>row.error_code),['server_error','timed_out','bot_blocked']);assert.equal(problems.next,null);
    const firstProblem=await sends.list(owner,{filter:'problems',limit:1}),nextProblem=await sends.list(owner,{filter:'problems',limit:1,before:firstProblem.next!});
    assert.deepEqual([firstProblem.records[0]!.error_code,nextProblem.records[0]!.error_code],['server_error','timed_out']);
    assert.deepEqual((await sends.list(owner,{kind:'card_update'})).records.map(row=>row.error_code),['message_not_modified']);
    assert.deepEqual((await sends.list(owner,{filter:'problems',kind:'card_update'})).records,[]);
    for(const query of [{filter:'failed'},{kind:'message'},{before:'abc'},{before:'0'},{limit:0},{limit:101}])
      await assert.rejects(sends.list(owner,query),{status:400,code:'invalid_chat_send_query'},JSON.stringify(query));
    await assert.rejects(sends.list({admin:false,scope:'123'}),{status:403});

    // Retention: only rows sent before the cutoff go; zero days keeps everything.
    assert.equal(await sends.expire(now,0),0);assert.equal(await count(),rows.length);
    assert.equal(await sends.expire(now,14),1);
    assert.deepEqual((await sends.list(owner,{filter:'problems'})).records.map(row=>row.error_code),['server_error','timed_out']);
    assert.equal(await sends.prune(new Date(Date.parse(ago(22)))),5);assert.equal(await sends.prune(new Date(Date.parse(ago(22)))),0,'a repeated pass is a no-op');
    assert.deepEqual((await sends.list(owner)).records.map(row=>row.at),[ago(5),ago(10),ago(15),ago(20)]);
    assert.equal(await sends.prune(new Date(now),2),2,'one batch is bounded');

    // An attempt that a later try of the same send delivered is listed as recovered, never a problem: a plain-text
    // resend after a formatting refusal, a short rate-limit wait, a fresh retry after a timeout. One that nothing
    // delivered stays a problem, as does one whose only later success is another send or came too late.
    await stores.control.query('DELETE FROM chat_sends');
    const retries=[
      record({at:ago(9),state:'failed',status:400,error_code:'formatting_rejected',reference:'telegram:4242:update:20',message_id:null}),
      record({at:ago(9),reference:'telegram:4242:update:20',message_id:'21'}),
      record({at:ago(8),state:'failed',status:429,error_code:'rate_limited',reference:'notice:'+'a'.repeat(64),chat:'123',message_id:null}),
      record({at:ago(8),reference:'notice:'+'a'.repeat(64),chat:'123',message_id:'22'}),
      record({at:ago(7),state:'uncertain',status:0,error_code:'timed_out',reference:'telegram:4242:update:30',message_id:null}),
      record({at:ago(7),reference:'telegram:4242:update:30:retry:1',message_id:'23'}),
      record({at:ago(6),state:'failed',status:400,error_code:'chat_not_found',reference:'telegram:4242:update:40',message_id:null}),
      record({at:ago(6),reference:'telegram:4242:update:41',message_id:'24'}),
      record({at:ago(90),state:'failed',status:400,error_code:'message_not_found',reference:'telegram:4242:update:50',message_id:null}),
      record({at:ago(60),reference:'telegram:4242:update:50',message_id:'25'}),
    ];
    // Each try of a leave has its own id after the add's: a later try that left, or that found Nocheh gone already,
    // recovers the one whose answer never came. Found gone is harmless; a refusal stays a problem, and recovers nothing.
    const leave=(event:string,at:number,fields:Partial<ChatSend>)=>record({at:ago(at),kind:'leave',method:'leaveChat',chat:'-1009876',message_id:null,
      reference:'leave:'+event.repeat(64)+':'+randomUUID().replace(/-/g,''),...fields});
    const leaves=[
      leave('a',5,{state:'uncertain',status:0,error_code:'timed_out'}),leave('a',4.5,{state:'failed',status:403,error_code:'already_left'}),
      leave('b',4.8,{state:'uncertain',status:502,error_code:'server_error'}),leave('b',4.3,{status:200}),
      leave('c',4.7,{state:'uncertain',status:0,error_code:'timed_out'}),leave('c',4.2,{state:'failed',status:400,error_code:'no_permission'}),
      leave('d',4.1,{state:'failed',status:400,error_code:'already_left'}),
    ];
    for(const value of [...retries,...leaves])await write(value);
    assert.deepEqual(await sends.drain(root),{recorded:retries.length+leaves.length,rejected:0});
    const recovering=await sends.summary(new Date(now));
    assert.deepEqual([recovering.failed,recovering.uncertain,recovering.problems,recovering.problem_kinds],[7,4,4,{leave:2,reply:2}]);
    assert.deepEqual(recovering.latest_problems.map(row=>[row.kind,row.error_code]),[['leave','no_permission'],['leave','timed_out'],
      ['reply','chat_not_found'],['reply','message_not_found']]);
    assert.equal(recovering.latest_problems[1]!.reference,leaves[4]!.reference,'a refusal recovers nothing');
    const leaving=(await sends.list(owner,{kind:'leave'})).records.filter(row=>row.state!=='sent');
    assert.deepEqual(leaving.map(row=>[row.reference!.slice(6,7),row.error_code,row.problem,row.recovered]),[['d','already_left',false,false],
      ['c','no_permission',true,false],['a','already_left',false,false],['c','timed_out',true,false],['b','server_error',false,true],['a','timed_out',false,true]]);
    // A try whose answer was lost is recovered too once the stage settled that add's leave as left, however long after:
    // Nocheh's own update said it left, so no later try went. So is a refusal at a basic group's old id, such as Telegram
    // saying the group was upgraded, once the leave at the new id settled as left. One the stage found Nocheh could not
    // leave stays a problem.
    const settled=[leave('e',40,{state:'failed',status:400,error_code:'rejected',chat:'-7654321'}),
      leave('e',30,{state:'uncertain',status:0,error_code:'timed_out'}),leave('f',3.9,{state:'uncertain',status:0,error_code:'timed_out'})];
    for(const [event,outcome] of [['e','left'],['f','could_not_leave']] as const)await stores.control.query(`INSERT INTO chat_state_events(event_id,chat_id,external_id,kind,action,state,outcome)
      VALUES($1,$2,$3,'added','leave','done',$4)`,[event.repeat(64),ids.get(group),group,outcome]);
    for(const value of settled)await write(value);
    assert.deepEqual(await sends.drain(root),{recorded:3,rejected:0});
    const leftAlready=await sends.summary(new Date(now));
    assert.deepEqual([leftAlready.uncertain,leftAlready.problems,leftAlready.problem_kinds],[6,5,{leave:3,reply:2}]);
    assert.equal(leftAlready.latest_problems[0]!.reference,settled[2]!.reference,'only the leave that could not go counts');
    assert.deepEqual((await sends.list(owner,{kind:'leave'})).records.filter(row=>'ef'.includes(row.reference!.slice(6,7)))
      .map(row=>[row.reference!.slice(6,7),row.chat,row.error_code,row.problem,row.recovered]),[['f','-1009876','timed_out',true,false],
      ['e','-1009876','timed_out',false,true],['e','-7654321','rejected',false,true]]);
    await stores.control.query('DELETE FROM chat_state_events WHERE event_id=ANY($1::text[])',[['e'.repeat(64),'f'.repeat(64)]]);
    await stores.control.query("DELETE FROM chat_sends WHERE kind='leave'");
    const listed=(await sends.list(owner)).records.filter(row=>row.state!=='sent');
    assert.deepEqual(listed.map(row=>[row.error_code,row.problem,row.recovered]),[['chat_not_found',true,false],['timed_out',false,true],
      ['rate_limited',false,true],['formatting_rejected',false,true],['message_not_found',true,false]]);
    assert.deepEqual((await sends.list(owner,{filter:'problems'})).records.map(row=>row.error_code),['chat_not_found','message_not_found']);

    // A task reminder Telegram refused is recorded by the store itself (ADR-0255): a problem of its own kind in Health,
    // once however often it is recorded.
    const reminder={kind:'notice' as const,chat:'123',state:'failed' as const,status:400,error_code:'reminder_refused' as const,reference:'notice:'+'b'.repeat(64)};
    await sends.recordLocal(reminder);await sends.recordLocal(reminder);
    const reminded=await sends.summary();
    assert.deepEqual([reminded.problems,reminded.problem_kinds],[3,{notice:1,reply:2}]);
    assert.deepEqual(reminded.latest_problems.map(row=>[row.kind,row.state,row.error_code]).find(row=>row[2]==='reminder_refused'),['notice','failed','reminder_refused']);
    assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM chat_sends WHERE reference=$1',[reminder.reference])).rows[0].count,1,'a repeated reference adds nothing');

    // A reaction that a later reaction of the same bot to the same message replaced is recovered, however long after: the
    // app keeps only the newest, so the one before would no longer show (ADR-0344). One whose later reaction failed too,
    // one followed only by a reaction to another message or from another bot, and one after a reaction that went stay problems.
    await stores.control.query('DELETE FROM chat_sends');
    const react=(at:number,message:string,fields:Partial<ChatSend>={})=>record({at:ago(at),kind:'reaction',method:'setMessageReaction',
      detail:'👀',reference:null,chat:'123',message_id:message,...fields});
    const unanswered={state:'uncertain' as const,status:0,error_code:'timed_out'};
    const reacting=[
      react(30,'31',unanswered),react(5,'31',{detail:'👍'}),
      react(20,'32',unanswered),react(19,'32',{detail:'👍',state:'failed',status:400,error_code:'rejected'}),
      react(18,'33',{state:'failed',status:502,error_code:'server_error'}),react(17,'34',{detail:'👍'}),
      react(16,'35',{detail:'👍'}),react(15,'35',unanswered),
      react(14,'36',unanswered),react(13,'36',{detail:'👍',account:'5151',key:'send:telegram:5151:'+randomUUID().replace(/-/g,'')}),
    ];
    for(const value of reacting)await write(value);
    assert.deepEqual(await sends.drain(root),{recorded:reacting.length,rejected:0});
    const replaced=await sends.summary(new Date(now));
    assert.deepEqual([replaced.uncertain,replaced.failed,replaced.problems,replaced.problem_kinds],[4,2,5,{reaction:5}]);
    assert.deepEqual((await sends.list(owner,{kind:'reaction'})).records.filter(row=>row.state!=='sent')
      .map(row=>[row.message_id,row.detail,row.error_code,row.problem,row.recovered]),
      [['36','👀','timed_out',true,false],['35','👀','timed_out',true,false],['33','👀','server_error',true,false],
        ['32','👍','rejected',true,false],['32','👀','timed_out',true,false],['31','👀','timed_out',false,true]]);

    // An edit is recovered once a later edit of the same message by the same method went or changed nothing, however long
    // after: the message shows that later edit (ADR-0347). One whose later edit failed too, one followed only by an edit of
    // another message or from another bot, and one after an edit that went stay problems.
    await stores.control.query('DELETE FROM chat_sends');
    const edit=(at:number,message:string,fields:Partial<ChatSend>={})=>record({at:ago(at),kind:'notice_update',method:'editMessageText',
      reference:'notice-edit:notice-'+'c'.repeat(64)+':'+randomUUID().replace(/-/g,''),chat:'123',message_id:message,...fields});
    const editing=[
      edit(30,'51',unanswered),edit(29,'51'),
      edit(28,'52',unanswered),edit(27,'52',{state:'failed',status:400,error_code:'message_not_modified'}),
      edit(26,'53',{kind:'card_update',reference:'approval-settle:'+'d'.repeat(64),state:'failed',status:502,error_code:'server_error'}),
      edit(5,'53',{kind:'card_update',reference:'approval-settle:'+'d'.repeat(64)}),
      edit(20,'54',unanswered),edit(19,'54',{state:'failed',status:400,error_code:'rejected'}),
      edit(18,'55',unanswered),edit(17,'56'),
      edit(16,'57'),edit(15,'57',unanswered),
      edit(14,'58',unanswered),edit(13,'58',{account:'5151',key:'send:telegram:5151:'+randomUUID().replace(/-/g,'')}),
      edit(12,'59',unanswered),edit(11,'59',{method:'editMessageReplyMarkup'}),
    ];
    for(const value of editing)await write(value);
    assert.deepEqual(await sends.drain(root),{recorded:editing.length,rejected:0});
    const edited=await sends.summary(new Date(now));
    assert.deepEqual([edited.problems,edited.problem_kinds],[6,{notice_update:6}]);
    assert.deepEqual((await sends.list(owner,{})).records.filter(row=>row.state!=='sent'&&row.error_code!=='message_not_modified')
      .map(row=>[row.message_id,row.error_code,row.problem,row.recovered]),
      [['59','timed_out',true,false],['58','timed_out',true,false],['57','timed_out',true,false],['55','timed_out',true,false],
        ['54','rejected',true,false],['54','timed_out',true,false],['53','server_error',false,true],['52','timed_out',false,true],['51','timed_out',false,true]]);
  } finally {await stores.close();await rm(root,{recursive:true,force:true});}
});
