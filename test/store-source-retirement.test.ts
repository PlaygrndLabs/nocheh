import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {canonical,digest,type Envelope} from '../src/archive.js';
import {initializeStoreDatabases,connectStores,connectAdminStores} from '../src/stores/connections.js';
import {OffRecordPurge,withoutMessage} from '../src/stores/off-record-purge.js';
import {installMembersForTest} from '../src/members.js';
import {telegramAccount} from '../src/assistant-policy.js';
import {fixtureServices} from './fixture-agent.js';
import {OwnerStorageApi} from '../src/stores/owner-api.js';
import {SourceRetirementRepository} from '../src/stores/source-retirement.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {drainSourceSpool} from '../src/stores/capture.js';
import {captureEvidence} from '../src/stores/generated-capture.js';
import {storageWorkflowOperations} from '../src/stores/workflow-operations.js';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('owner retirement covers every message revision, preserves evidence and delivery, and can be undone',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},check=new pg.Pool(config);
  try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),group=String(-Date.now()),owner={admin:true,scope:null};
  const cancelled:string[]=[];
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-retirement-fixture',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'42',group_ids:[group]}),
    runtime:async(operation,input)=>{if(operation==='run.cancel'){cancelled.push(String(input.event_id));return {state:'cancelled'};}throw Error('runtime_not_expected');},
    memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const prefix='retirement:'+Date.now();
  const event=(label:string,id:number,update:number,body:any,kind='telegram_update'):Envelope=>({version:1,key:prefix+':'+label,origin:'live',bot_id:'fixture',
    kind,scope:group,source_id:String(id),revision:String(update),occurred_at:null,text:body.message?.text??body.edited_message?.text??null,payload:{update_id:update,...body}});
  const capture=async(value:Envelope)=>(await s.capture.capture(value)).source.reference;
  try{
    const originals=[
      event('text',1,1,{message:{message_id:1,chat:{id:group,type:'group'},from:{id:7},text:'old text'}}),
      event('voice',2,2,{message:{message_id:2,chat:{id:group,type:'group'},from:{id:7},voice:{file_id:'voice-fixture'}}}),
      event('media',3,3,{message:{message_id:3,chat:{id:group,type:'group'},from:{id:7},photo:[{file_id:'photo-fixture'}]}}),
      event('assistant',4,4,{message:{message_id:4,chat:{id:group,type:'group'},from:{id:99,is_bot:true},text:'Sent reply'}},'telegram_delivered_message'),
    ];
    for(const original of originals){
      const ref=await capture(original),before=(await stores.archive.query('SELECT payload FROM events WHERE id=$1',[ref.id])).rows[0].payload;
      const manifests=(await s.archive.captured(ref.id)).artifact_ids;
      const result=await s.retirements.set(owner,ref.id,{retired:true,expected_revision:0,operation_id:prefix+':retire:'+ref.id});
      assert.equal(result.retired,true);assert.equal(await s.retirements.isRetired(ref),true);
      assert.equal((await s.retirements.get(owner,ref.id)).history[0]?.decision_authority,'owner');
      assert.equal(await s.access.canRead({admin:false,scope:null,space:group},ref,await s.guards.state()),false);
      assert.equal(await s.access.canLearn(ref,await s.guards.state()),false);
      assert.deepEqual((await stores.archive.query('SELECT payload FROM events WHERE id=$1',[ref.id])).rows[0].payload,before);
      assert.deepEqual((await s.archive.captured(ref.id)).artifact_ids,manifests);
      assert.deepEqual(await s.retirements.set(owner,ref.id,{retired:true,expected_revision:0,operation_id:prefix+':retire:'+ref.id}),result);
      await assert.rejects(s.retirements.set(owner,ref.id,{retired:false,expected_revision:0,operation_id:prefix+':stale:'+ref.id}),{code:'source_retirement_conflict'});
      await assert.rejects(s.retirements.set({admin:false,scope:null},ref.id,{retired:false,expected_revision:1,operation_id:prefix+':denied:'+ref.id}),{status:403});
      if(original===originals[0]){
        assert.equal((await s.sources.search(owner,'old text')).find(hit=>hit.id===ref.id)?.retired,true);
        const edit=await capture(event('edit',1,10,{edited_message:{message_id:1,chat:{id:group,type:'group'},from:{id:7},text:'revised'}}));
        assert.equal(await s.retirements.isRetired(edit),true);
        assert.equal((await s.retirements.get(owner,edit.id)).revision,1);
        await s.retirements.set(owner,edit.id,{retired:false,expected_revision:1,operation_id:prefix+':undo'});
        assert.equal(await s.retirements.isRetired(ref),false);assert.equal((await s.retirements.get(owner,ref.id)).history.length,2);
        assert.equal(await s.access.canRead({admin:false,scope:null,space:group},ref,await s.guards.state()),true);
        assert.equal(await s.access.canLearn(ref,await s.guards.state()),true);
        assert.equal((await s.sources.search(owner,'old text')).find(hit=>hit.id===ref.id)?.retired,false);
      }
    }
    const pending=await capture(event('pending',5,5,{message:{message_id:5,chat:{id:group,type:'group'},from:{id:7},text:'Waiting'}}));
    const done=await capture(event('done',6,6,{message:{message_id:6,chat:{id:group,type:'group'},from:{id:7},text:'Already answered'}}));
    const uncertain=await capture(event('uncertain',7,7,{message:{message_id:7,chat:{id:group,type:'group'},from:{id:7},text:'Unknown delivery'}}));
    const running=await capture(event('running',8,8,{message:{message_id:8,chat:{id:group,type:'group'},from:{id:7},text:'Turn in progress'}}));
    for(const [ref,state] of [[pending,'pending'],[done,'done'],[uncertain,'ambiguous']] as const)
      await stores.control.query('INSERT INTO dispatches(event_id,source_reference,state) VALUES($1,$2,$3)',[ref.id,ref,state]);
    await stores.control.query("INSERT INTO dispatches(event_id,source_reference,state,attempts) VALUES($1,$2,'running',1)",[running.id,running]);
    for(const ref of [pending,done,uncertain])await s.retirements.set(owner,ref.id,{retired:true,expected_revision:0,operation_id:prefix+':dispatch:'+ref.id});
    const api=new OwnerStorageApi(s),url=new URL('http://local/v1/sources/'+running.id+'/retirement');
    await assert.rejects(api.request({admin:false,scope:null},'GET',url),{status:403});
    const action=await api.request(owner,'POST',url,{retired:true,expected_revision:0,operation_id:prefix+':running'});
    assert.equal((action as any).retired,true);assert.deepEqual(cancelled,[running.id]);
    assert.equal((await stores.control.query('SELECT state FROM dispatches WHERE event_id=$1',[running.id])).rows[0].state,'running',
      'running delivery is never mislabeled cancelled before its native receipt');
    const rows=(await stores.control.query('SELECT event_id,state FROM dispatches WHERE event_id=ANY($1::text[])',[[pending.id,done.id,uncertain.id]])).rows;
    assert.equal(rows.find(row=>row.event_id===pending.id)?.state,'cancelled');
    assert.equal(rows.find(row=>row.event_id===done.id)?.state,'done');
    assert.equal(rows.find(row=>row.event_id===uncertain.id)?.state,'ambiguous');
    const restarted=connectStores(config,passwords);
    try{
      const recovered=new SourceRetirementRepository(restarted,new ArchiveRepository(restarted.archive));
      assert.equal(await recovered.isRetired(pending),true,'retirement survives fresh store pools');
      assert.equal((await recovered.get(owner,pending.id)).authority,'owner');
    }finally{await restarted.close();}
  }finally{await stores.close();}
});

test('reaction state rejects superseded and delayed observations while keeping anonymous counts separate',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},check=new pg.Pool(config);
  try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),group=String(-Date.now()),prefix='reactions:'+Date.now();
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-reaction-fixture',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'42',group_ids:[group]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const checkmark={type:'emoji',emoji:'✅'},heart={type:'emoji',emoji:'❤️'};
  const capture=async(label:string,update:number,body:any)=>{
    const value:Envelope={version:1,key:prefix+':'+label,origin:'live',bot_id:'fixture',kind:'telegram_update',scope:group,source_id:'1',revision:String(update),
      occurred_at:null,text:body.message?.text??null,payload:{update_id:update,...body}};
    return (await s.capture.capture(value)).source.reference;
  };
  try{
    await s.guards.reconcile();await s.guards.setMode('on');
    const target=await capture('target',1,{message:{message_id:1,chat:{id:group,type:'group'},from:{id:7},text:'Old task'}});
    const change=(old:any[],next:any[])=>({chat:{id:group},message_id:1,date:1700000000,user:{id:7},old_reaction:old,new_reaction:next});
    const added=await capture('add',10,{message_reaction:change([],[checkmark])});
    for(const reference of [target,added])await s.guards.prepare(reference,'fixture',async()=>[]);
    const initialBinding=await s.guards.state(),dependencies=[];
    for(const reference of [target,added]){
      const guarded=await s.guards.read('events:'+reference.id,initialBinding);
      dependencies.push({source_id:'events:'+reference.id,revision:guarded.revision,value_hash:digest(canonical(guarded.value))});
    }
    const learnedId=digest(prefix+':learned'),principal=s.access.principal(group);
    await s.learned.publishAutomatic(learnedId,{kind:'state',subject:'Old task',text:'The old task appears done.',
      scope:{kind:'conversation',id:group},uncertainty:'supported',evidence:[added,target],conflicts:[]},null,
      prefix+':inference',dependencies,initialBinding,'fixture',async()=>[]);
    assert.equal((await s.learned.read(principal,learnedId,await s.guards.state(),reference=>
      s.access.canRead(principal,reference,initialBinding))).text,'The old task appears done.');
    const replaced=await capture('replace',11,{message_reaction:change([checkmark],[heart])});
    const removed=await capture('remove',12,{message_reaction:change([heart],[])});
    const delayed=await capture('delayed',9,{message_reaction:change([],[checkmark])});
    const counts=await capture('counts',13,{message_reaction_count:{chat:{id:group},message_id:1,date:1700000001,reactions:[{type:heart,total_count:2}]}});
    const binding=await s.guards.state();
    for(const stale of [added,replaced,delayed])assert.equal(await s.reactions.isCurrent(stale),false);
    assert.equal(await s.reactions.isCurrent(removed),true);assert.equal(await s.reactions.isCurrent(counts),true);
    assert.equal(await s.access.canLearn(added,binding),false);
    assert.equal(await s.access.canLearn(removed,binding),true);
    assert.equal(await s.access.canLearn(counts,binding),true);
    await assert.rejects(s.learned.read(principal,learnedId,binding,reference=>s.access.canRead(principal,reference,binding)),
      {code:'learned_memory_not_found'},'removed reaction retires stale inferred meaning even without a replacement');
    await s.retirements.set({admin:true,scope:null},target.id,{retired:true,expected_revision:0,operation_id:prefix+':retire'});
    assert.equal(await s.access.canLearn(removed,await s.guards.state()),false);
    assert.equal(await s.access.canLearn(counts,await s.guards.state()),false);
  }finally{await stores.close();}
});

test('retirement offers delivered replies that repeat the message without retiring them',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),chat=String(Date.now()%1000000000+1000),owner={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-retirement-related',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:chat,group_ids:[]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const prefix='related:'+Date.now();
  const capture=async(label:string,id:number,text:string,kind='telegram_update')=>(await s.capture.capture({version:1,key:prefix+':'+label,origin:'live',bot_id:'fixture',
    kind,scope:chat,source_id:String(id),revision:String(id),occurred_at:null,text,
    payload:{update_id:id,message:{message_id:id,chat:{id:Number(chat),type:'private'},from:kind==='telegram_update'?{id:Number(chat)}:{id:99,is_bot:true},text}}} as Envelope)).source.reference;
  try{
    const fact=await capture('fact',1,'My sister\'s favourite colour is turquoise. Remember it.');
    const quoting=await capture('quote',2,'Search result: "My sister\'s favourite colour is turquoise" from earlier.','telegram_delivered_message');
    await capture('other',3,'Unrelated answer about the weather.','telegram_delivered_message');
    const short=await capture('short',4,'ok');await capture('short-reply',5,'ok, noted','telegram_delivered_message');
    const related=(await s.retirements.get(owner,fact.id)).related_replies;
    assert.deepEqual(related.map(reply=>[reply.event_id,reply.relation,reply.retired,reply.revision]),[[quoting.id,'quote',false,0]]);
    assert.deepEqual((await s.retirements.get(owner,short.id)).related_replies,[],'short text is not treated as a quotation');
    await s.retirements.set(owner,fact.id,{retired:true,expected_revision:0,operation_id:prefix+':fact'});
    assert.equal(await s.retirements.isRetired(quoting),false,'retiring a message never retires a reply implicitly');
    await s.retirements.set(owner,quoting.id,{retired:true,expected_revision:0,operation_id:prefix+':quote'});
    assert.equal((await s.retirements.get(owner,fact.id)).related_replies[0]?.retired,true);
  }finally{await stores.close();}
});

test('native history learns which recorded turns are retired or answered by a retired reply',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),chat=String(Date.now()%1000000000+2000),owner={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-retirement-history',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:chat,group_ids:[]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const prefix='history:'+Date.now(),base=Date.now()%1000000000,update=(id:number)=>'telegram:fixture:update:'+(base+id);
  const capture=async(key:string,id:number,text:string,kind='telegram_update')=>(await s.capture.capture({version:1,key,origin:'live',bot_id:'fixture',
    kind,scope:chat,source_id:String(id),revision:String(id),occurred_at:null,text,
    payload:{update_id:base+id,message:{message_id:id,chat:{id:Number(chat),type:'private'},from:kind==='telegram_update'?{id:Number(chat)}:{id:99,is_bot:true},text}}} as Envelope)).source.reference;
  try{
    const fact=await capture(update(1),1,'My kite is named Synthetic Juniper.');
    const question=await capture(update(2),2,'What is my kite called?');
    const unrelated=await capture(update(3),3,'Will it rain?');
    const answer=await capture(prefix+':answer',4,'It is Synthetic Juniper.','telegram_delivered_message');
    const weather=await capture(prefix+':weather',5,'Rain is expected on Friday.','telegram_delivered_message');
    for(const [parent,reply] of [[2,answer],[3,weather]] as const) {
      const id=digest(prefix+':delivery:'+parent);
      await stores.control.query(`INSERT INTO content_operations(id,generation,operation_key,kind,scope,input_hash)
        VALUES($1,$2,$3,'outbound_result',$4,$5)`,[id,randomUUID(),'outbound:fixture:'+update(parent)+':sendMessage:'+id,chat,id]);
      await stores.control.query(`INSERT INTO capture_effect_receipts(operation_id,derived_id,state,sources) VALUES($1,$1,'delivered',$2)`,
        [id,JSON.stringify([{id:reply.id}])]);
    }
    const recorded=[fact.id,question.id,unrelated.id,'e'.repeat(64)];
    const before=await s.retirements.historyRetirements(recorded);
    assert.deepEqual([before.retired,before.answered],[[],{}]);
    await s.retirements.set(owner,fact.id,{retired:true,expected_revision:0,operation_id:prefix+':fact'});
    await s.retirements.set(owner,answer.id,{retired:true,expected_revision:0,operation_id:prefix+':answer'});
    const after=await s.retirements.historyRetirements(recorded);
    assert.notEqual(after.revision,before.revision,'every decision invalidates checked native history');
    assert.deepEqual(after.retired,[fact.id]);
    assert.deepEqual(after.answered,{[question.id]:[answer.id]},'a turn whose delivered answer is retired names that reply');
    assert.equal((await s.retirements.historyRetirements([])).revision,after.revision);
    await s.retirements.set(owner,fact.id,{retired:false,expected_revision:1,operation_id:prefix+':restore'});
    const restored=await s.retirements.historyRetirements(recorded);
    assert.notEqual(restored.revision,after.revision);assert.deepEqual(restored.retired,[]);
  }finally{await stores.close();}
});

test('a message Telegram says is gone is hidden with Nocheh\'s reply, each failed send is checked once, and Undo stands',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),chat=String(Date.now()%1000000000+3000),owner={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-retirement-gone',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:chat,group_ids:[]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const prefix='gone:'+Date.now(),base=Date.now()%1000000000,update=(id:number)=>'telegram:fixture:update:'+(base+id);
  const capture=async(key:string,id:number,text:string,kind='telegram_update')=>(await s.capture.capture({version:1,key,origin:'live',bot_id:'fixture',
    kind,scope:chat,source_id:String(id),revision:String(id),occurred_at:null,text,
    payload:{update_id:base+id,message:{message_id:id,chat:{id:Number(chat),type:'private'},from:kind==='telegram_update'?{id:Number(chat)}:{id:99,is_bot:true},text}}} as Envelope)).source.reference;
  const answers=async(parent:number,reply:{id:string})=>{
    const id=digest(prefix+':delivery:'+parent);
    await stores.control.query(`INSERT INTO content_operations(id,generation,operation_key,kind,scope,input_hash)
      VALUES($1,$2,$3,'outbound_result',$4,$5)`,[id,randomUUID(),'outbound:fixture:'+update(parent)+':sendMessage:'+id,chat,id]);
    await stores.control.query(`INSERT INTO capture_effect_receipts(operation_id,derived_id,state,sources) VALUES($1,$1,'delivered',$2)`,[id,JSON.stringify([{id:reply.id}])]);
  };
  let sent=0;
  const failed=async(message:string|null,code='message_not_found',kind='reaction',state='failed')=>stores.control.query(`INSERT INTO chat_sends(record_key,channel,at,kind,method,chat,message_id,state,status,error_code)
    VALUES($1,'telegram',now(),$2,$3,$4,$5,$6,400,$7)`,[`send:telegram::${digest(prefix+':send:'+sent++).slice(0,32)}`,kind,kind==='reaction'?'setMessageReaction':'sendMessage',chat,message,state,code]);
  try{
    const deleted=await capture(update(1),1,'Synthetic note that was deleted.');
    const reply=await capture(prefix+':reply',2,'Noted the synthetic note.','telegram_delivered_message');
    await answers(1,reply);
    const kept=await capture(update(3),3,'Synthetic message the owner decided about.');
    await s.retirements.set(owner,kept.id,{retired:true,expected_revision:0,operation_id:prefix+':kept'});
    await s.retirements.set(owner,kept.id,{retired:false,expected_revision:1,operation_id:prefix+':kept-undo'});
    const waiting=await capture(update(4),4,'Synthetic question still waiting.');
    await stores.control.query('INSERT INTO dispatches(event_id,source_reference,state) VALUES($1,$2,$3)',[waiting.id,waiting,'pending']);
    const ignored=await capture(update(5),5,'Synthetic message whose send failed otherwise.');
    await failed('1');await failed('3');await failed('99');await failed('5','message_not_modified');await failed('5','message_not_found','reaction','uncertain');
    await failed('4','message_not_found','reply');

    const hidden=await s.retirements.hideGone();
    assert.deepEqual(hidden.map(events=>events.sort()),[[deleted.id,reply.id].sort(),[waiting.id]],'the message and Nocheh\'s direct reply are hidden in one decision');
    assert.equal(await s.retirements.isRetired(deleted),true);assert.equal(await s.retirements.isRetired(reply),true);
    const state=await s.retirements.get(owner,deleted.id);
    assert.deepEqual([state.authority,state.observation,state.revision,state.history[0]?.decision_authority],['telegram','telegram_said_gone',1,'telegram']);
    assert.equal(await s.retirements.isRetired(kept),false,'the owner\'s earlier decision stands');
    assert.equal(await s.retirements.isRetired(ignored),false,'only a definite message_not_found hides a message');
    assert.equal((await stores.control.query('SELECT state FROM dispatches WHERE event_id=$1',[waiting.id])).rows[0].state,'cancelled');
    assert.deepEqual((await stores.control.query('SELECT c.outcome FROM telegram_gone_checks c JOIN chat_sends s ON s.id=c.send_id WHERE s.chat=$1 ORDER BY c.send_id',[chat])).rows.map(row=>row.outcome),
      ['hidden','decided','not_archived','hidden']);
    assert.deepEqual(await s.retirements.hideGone(),[],'each failed send is checked once');

    // A reply delivered after the message was hidden follows it.
    const late=await capture(prefix+':late',6,'Synthetic late answer.','telegram_delivered_message');
    await answers(4,late);
    assert.deepEqual(await s.retirements.hideGone(),[[late.id]]);
    assert.equal(await s.retirements.isRetired(late),true);
    assert.deepEqual(await s.retirements.hideGone(),[]);

    // The owner's Undo is the owner's decision; a later failed send does not hide the message again.
    const undone=await s.retirements.set(owner,deleted.id,{retired:false,expected_revision:1,operation_id:prefix+':undo'});
    assert.equal(undone.authority,'owner');
    assert.equal((await s.retirements.get(owner,deleted.id)).authority,'owner');
    await failed('1');
    assert.deepEqual(await s.retirements.hideGone(),[]);
    assert.equal(await s.retirements.isRetired(deleted),false);
    assert.equal(await s.retirements.isRetired(reply),true,'Undo of the message leaves its reply\'s own decision');
  }finally{await stores.close();}
});

test('a gone message memory never learned, such as Nocheh\'s own card, is hidden with no memory pass; one memory holds asks for it',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),chat=String(Date.now()%1000000000+7000),bot=4242;
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-retirement-unlearned',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:chat,group_ids:[]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const prefix='unlearned:'+Date.now(),base=Date.now()%1000000000;
  // Nocheh's own notice as the bot captured it: its delivered original carries the class the notice route stamped.
  const notice=async(id:number)=>{
    const message={message_id:id,date:1700000000+id,chat:{id:Number(chat),type:'private'},from:{id:bot,is_bot:true,first_name:'Nocheh'},text:'Should I make this change? Synthetic.'};
    const delivered:Envelope={version:1,key:`${prefix}:notice:${id}`,origin:'generated',bot_id:'fixture',kind:'outbound_result',scope:chat,source_id:`${prefix}:notice:${id}`,
      revision:'0',occurred_at:null,text:null,payload:{intent_key:`${prefix}:intent:${id}`,method:'sendMessage',state:'delivered',status:200,send_class:'notice',
        wire_base64:Buffer.from(JSON.stringify({ok:true,result:message})).toString('base64')}};
    return (await s.capture.capture(captureEvidence(delivered).originals[0]!)).source.reference;
  };
  let sent=0;
  const failed=async(message:number,method:'editMessageText'|'setMessageReaction')=>(await stores.control.query(`INSERT INTO chat_sends(record_key,channel,at,kind,method,chat,message_id,state,status,error_code)
    VALUES($1,'telegram',now(),$2,$3,$4,$5,'failed',400,'message_not_found') RETURNING id`,[`send:telegram::${digest(prefix+':send:'+sent++).slice(0,32)}`,
      method==='editMessageText'?'edit':'reaction',method,chat,String(message)])).rows[0].id;
  // What each hide asked of memory: whether it holds memory, and which refreshes its epoch asked for.
  const asked=async(send:string,operation=`telegram-gone:${send}`)=>{
    const command=(await stores.control.query('SELECT epoch,holds_memory FROM owner_commands WHERE id=$1',[operation])).rows[0];
    const refresh=(await stores.control.query(`SELECT family FROM workflow_registry WHERE job_id='refresh' AND generation=$1 ORDER BY family`,[command.epoch])).rows.map(row=>row.family);
    const sources=(await stores.control.query(`SELECT substring(job_id FROM 8) AS id FROM workflow_registry WHERE family='memory_review' AND job_id LIKE 'source:%' AND generation=$1`,
      [command.epoch])).rows.map(row=>row.id as string).sort();
    return {holds:command.holds_memory,refresh,sources};
  };
  try{
    const card=await notice(20);
    const person=(await s.capture.capture({version:1,key:'telegram:fixture:update:'+(base+1),origin:'live',bot_id:'fixture',kind:'telegram_update',scope:chat,source_id:'1',revision:'1',
      occurred_at:null,text:'Synthetic note from the owner.',payload:{update_id:base+1,message:{message_id:1,chat:{id:Number(chat),type:'private'},from:{id:Number(chat)},text:'Synthetic note from the owner.'}}} as Envelope)).source.reference;
    const about=async(id:number,payload:Record<string,unknown>,text:string|null)=>(await s.capture.capture({version:1,key:'telegram:fixture:update:'+(base+id),origin:'live',bot_id:'fixture',
      kind:'telegram_update',scope:chat,source_id:String(id),revision:String(id),occurred_at:null,text,payload:{update_id:base+id,...payload}} as Envelope)).source.reference;
    const private_={id:Number(chat),type:'private'},from={id:Number(chat)};
    const answer=await about(2,{message:{message_id:2,chat:private_,from,text:'A synthetic answer.',reply_to_message:{message_id:1,chat:private_,from,text:'Synthetic note from the owner.'}}},'A synthetic answer.');
    const reaction=await about(3,{message_reaction:{chat:private_,message_id:1,user:from,date:1700000003,old_reaction:[],new_reaction:[{type:'emoji',emoji:'👍'}]}},null);
    await about(4,{message:{message_id:4,chat:private_,from,text:'An unrelated synthetic note.'}},'An unrelated synthetic note.');
    // A notice that memory holds as evidence: the owner's reply to it was written to long-term memory with it.
    const quoted=await notice(21),generation=digest(prefix+':generation');
    await stores.control.query(`INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience) VALUES($1,gen_random_uuid(),1,'owner')`,[generation]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,source_reference,source_references,guard_source_id,prepared_id,content_hash,state)
      VALUES($1,$2,$3,$4,'events:fixture','fixture','fixture','done')`,[digest(prefix+':receipt'),generation,JSON.stringify({id:digest(prefix+':owner-reply')}),
        JSON.stringify([{id:digest(prefix+':owner-reply')},{id:quoted.id}])]);
    const before=(await s.guards.state()).epoch;
    const cardSend=await failed(20,'editMessageText'),personSend=await failed(1,'setMessageReaction'),quotedSend=await failed(21,'editMessageText');

    assert.deepEqual((await s.retirements.hideGone()).map(events=>events.sort()),[[card.id],[person.id],[quoted.id]]);
    for(const reference of [card,person,quoted])assert.equal(await s.retirements.isRetired(reference),true);
    assert.equal((await s.guards.state()).epoch,before+3,'each hide still moves the epoch, so no reply reads the hidden message');
    assert.deepEqual(await asked(cardSend),{holds:false,refresh:[],sources:[]},'a notice memory never learned asks for no Honcho sweep or archive pass');
    assert.deepEqual(await asked(personSend),{holds:true,refresh:['honcho'],sources:[person.id,answer.id,reaction.id].sort()},
      'a person\'s message is corrected in memory, and asked again with what answers it and reacts to it, not the whole archive');
    assert.deepEqual(await asked(quotedSend),{holds:true,refresh:['honcho'],sources:[quoted.id,digest(prefix+':owner-reply')].sort()},
      'a notice a memory write rests on is corrected as before');

    // Removing cards for good takes one Telegram said is gone too, as when the owner deleted it there: its hide becomes off
    // the record, so the purge removes it (ADR-0442). A person's message is refused, and the owner's own decision stands.
    const owner={admin:true,scope:null};
    await assert.rejects(s.retirements.removeOwnNotices('fixture-gone-person',[],false,[person.id]),(error:any)=>error.status===400&&error.code==='not_own_notice');
    assert.deepEqual(await s.retirements.removeOwnNotices('fixture-gone-cards',[],false,[card.id]),{messages:1,hidden:1});
    assert.equal((await s.retirements.get(owner,card.id)).authority,'telegram','counting changes nothing');
    assert.deepEqual(await s.retirements.removeOwnNotices('fixture-gone-cards',[],true,[card.id]),{messages:1,hidden:1});
    const taken=await s.retirements.get(owner,card.id);
    assert.deepEqual([taken.retired,taken.authority,taken.revision,taken.history[0]?.revision,taken.history[0]?.decision_authority],[true,'off_record',2,2,'off_record']);
    assert.equal((await stores.control.query('SELECT holds_memory FROM owner_commands WHERE id=$1',['fixture-gone-cards'])).rows[0].holds_memory,false,
      'a card memory never learned asks for no memory pass');
    assert.deepEqual(await s.retirements.removeOwnNotices('fixture-gone-cards-2',[],true,[card.id]),{messages:1,hidden:0},'off the record already');
    await s.retirements.set(owner,quoted.id,{retired:false,expected_revision:1,operation_id:'fixture-gone-undo'});
    assert.deepEqual(await asked('','fixture-gone-undo'),{holds:true,refresh:['honcho'],sources:[quoted.id,digest(prefix+':owner-reply')].sort()},
      'an Undo asks again for the message and what rests on it');
    assert.deepEqual(await s.retirements.removeOwnNotices('fixture-gone-cards-3',[],true,[quoted.id]),{messages:1,hidden:0});
    assert.equal(await s.retirements.isRetired(quoted),false,'the owner\'s Undo stands');
  }finally{await stores.close();}
});

test('an edit that marks a message #OTR leaves only a mark, which hides the message and Nocheh\'s reply once',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const root=await mkdtemp(join(tmpdir(),'nocheh-off-record-'));
  const stores=connectStores(config,passwords),chat=String(-(Date.now()%1000000000+5000)),owner={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'1',group_ids:[chat]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const prefix='otr:'+Date.now(),base=Date.now()%1000000000,update=(id:number)=>'telegram:fixture:update:'+(base+id);
  let restore=()=>{};
  const capture=async(key:string,id:number,text:string,kind='telegram_update')=>(await s.capture.capture({version:1,key,origin:'live',bot_id:'fixture',
    kind,scope:chat,source_id:String(id),revision:String(id),occurred_at:null,text,
    payload:{update_id:base+id,message:{message_id:id,chat:{id:Number(chat),type:'supergroup'},from:kind==='telegram_update'?{id:7}:{id:99,is_bot:true},text}}} as Envelope)).source.reference;
  // What the Telegram service writes for such an edit (services/telegram/capture.py): where and which, no words.
  const mark=async(message:number,updateId:number,by?:number)=>{
    const key=`telegram:fixture:off_record:${chat}:${message}:${updateId}`+(by===undefined?'':`:${by}`);
    await mkdir(join(root,'spool','pending'),{recursive:true});
    await writeFile(join(root,'spool','pending',digest(key)+'.json'),canonical({version:1,key,origin:'generated',bot_id:'fixture',kind:'telegram_off_record',
      scope:chat,source_id:key,revision:'0',occurred_at:null,text:null,payload:{chat_id:chat,message_id:message}}));
    await drainSourceSpool(s.capture,root);
  };
  try{
    const marked=await capture(update(1),1,'Synthetic note about a price.');
    const reply=await capture(prefix+':reply',2,'Noted the synthetic price.','telegram_delivered_message');
    const id=digest(prefix+':delivery:1');
    await stores.control.query(`INSERT INTO content_operations(id,generation,operation_key,kind,scope,input_hash)
      VALUES($1,$2,$3,'outbound_result',$4,$5)`,[id,randomUUID(),'outbound:fixture:'+update(1)+':sendMessage:'+id,chat,id]);
    await stores.control.query(`INSERT INTO capture_effect_receipts(operation_id,derived_id,state,sources) VALUES($1,$1,'delivered',$2)`,[id,JSON.stringify([{id:reply.id}])]);
    const other=await capture(update(3),3,'Synthetic message nobody marked.');
    await mark(1,base+10);
    assert.equal((await stores.archive.query('SELECT count(*)::int AS n FROM events WHERE scope=$1',[chat])).rows[0].n,3,'the mark adds nothing to the archive');
    await mark(50,base+11);

    const hidden=await s.retirements.hideOffRecord();
    assert.deepEqual(hidden.map(events=>events.sort()),[[marked.id,reply.id].sort()]);
    assert.equal(await s.retirements.isRetired(marked),true);assert.equal(await s.retirements.isRetired(reply),true);
    assert.equal(await s.retirements.isRetired(other),false);
    const state=await s.retirements.get(owner,marked.id);
    assert.deepEqual([state.authority,state.observation,state.history[0]?.decision_authority],['off_record','marked_off_record','off_record']);
    assert.deepEqual(await s.retirements.hideOffRecord(),[],'each mark is checked once; one whose message is not archived waits');
    await stores.control.query(`UPDATE content_operations SET created_at=now()-interval '1 hour' WHERE kind='telegram_off_record' AND scope=$1`,[chat]);
    assert.deepEqual(await s.retirements.hideOffRecord(),[]);
    assert.deepEqual((await stores.control.query(`SELECT c.outcome FROM telegram_off_record_checks c JOIN content_operations o ON o.id=c.operation_id
      WHERE o.scope=$1 ORDER BY o.operation_key`,[chat])).rows.map(row=>row.outcome),['hidden','not_archived']);

    // A reply that is only #OTR: its sender may remove their own message, the owner or an active member any; someone else
    // (not a member, or a paused one) none.
    const active=digest('otr-member-active'),paused=digest('otr-member-paused');
    const row=(id:string,state:'active'|'paused')=>({id,state,group_talk:false,group_jobs:true,group_post_other:true,group_tools:true,tasks:'write' as const,private_chat:true});
    restore=installMembersForTest({members:[row(active,'active'),row(paused,'paused')],chats:[],presence:[],owner_account:telegramAccount('1'),
      accounts:[{account_id:telegramAccount('9')!,member_id:active},{account_id:telegramAccount('10')!,member_id:paused}]});
    const own=await capture(update(4),4,'Synthetic message its sender takes back.'),others=await capture(update(5),5,'Synthetic message of another person.');
    const owners=await capture(update(6),6,'Synthetic message the owner removes.'),members=await capture(update(8),8,'Synthetic message a member removes.');
    const pausedOne=await capture(update(9),9,'Synthetic message a paused member cannot remove.');
    await mark(4,base+12,7);await mark(5,base+13,8);await mark(6,base+14,1);await mark(8,base+15,9);await mark(9,base+16,10);
    assert.deepEqual((await s.retirements.hideOffRecord()).map(events=>events.sort()),[[own.id],[owners.id],[members.id]]);
    assert.equal(await s.retirements.isRetired(pausedOne),false);
    assert.equal(await s.retirements.isRetired(others),false);
    assert.equal((await stores.control.query(`SELECT c.outcome FROM telegram_off_record_checks c JOIN content_operations o ON o.id=c.operation_id
      WHERE o.operation_key LIKE $1`,[`%:${chat}:5:%`])).rows[0].outcome,'not_allowed');

    // Nocheh's own notices, by the id they were sent under, are hidden as off the record so the purge removes them
    // (ADR-0434); counting changes nothing, and a message someone already decided about is left as it is.
    const card=digest(prefix+':card'),notice=await capture(prefix+':notice',20,'Should I make this change? Synthetic.','telegram_delivered_message');
    const sent=digest(prefix+':notice-delivery');
    await stores.control.query(`INSERT INTO content_operations(id,generation,operation_key,kind,scope,input_hash) VALUES($1,$2,$3,'outbound_result',$4,$5)`,
      [sent,randomUUID(),`outbound:fixture:notice:${card}:sendMessage:${sent}:result`,chat,sent]);
    await stores.control.query(`INSERT INTO capture_effect_receipts(operation_id,derived_id,state,sources) VALUES($1,$1,'delivered',$2)`,[sent,JSON.stringify([{id:notice.id}])]);
    assert.deepEqual(await s.retirements.removeOwnNotices('fixture-cards',[card,digest('no such card')],false),{messages:1,hidden:1});
    assert.equal(await s.retirements.isRetired(notice),false);
    assert.deepEqual(await s.retirements.removeOwnNotices('fixture-cards',[card],true),{messages:1,hidden:1});
    assert.equal(await s.retirements.isRetired(notice),true);
    assert.equal((await s.retirements.get(owner,notice.id)).authority,'off_record');
    assert.deepEqual(await s.retirements.removeOwnNotices('fixture-cards-2',[card],true),{messages:1,hidden:0},'decided already');
  }finally{restore();await stores.close();await rm(root,{recursive:true,force:true});}
});

test('a message hidden as off the record is removed for good: archive, files, copies in replies, saved records',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const root=await mkdtemp(join(tmpdir(),'nocheh-off-record-purge-'));
  const stores=connectStores(config,passwords),chat=String(-(Date.now()%1000000000+7000)),owner={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'1',group_ids:[chat]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const prefix='purge:'+Date.now(),base=Date.now()%1000000000,where={id:Number(chat),type:'supergroup'},cleanup:(()=>Promise<void>)[]=[];
  const secret='Synthetic secret: the blue widget costs forty two dollars';
  const photo=[{file_id:'p'+base,file_unique_id:'u'+base,width:1,height:1}];
  const marked={message_id:1,date:1700000000,chat:where,from:{id:7},caption:secret,photo};
  const capture=async(value:Record<string,unknown>)=>(await s.capture.capture({version:1,origin:'live',bot_id:'fixture',scope:chat,occurred_at:null,...value} as Envelope)).source.reference;
  try{
    const message=await capture({key:'telegram:fixture:update:'+(base+1),kind:'telegram_update',source_id:'1',revision:String(base+1),text:secret,
      payload:{update_id:base+1,message:marked}});
    const wire=await capture({key:'telegram:fixture:wire:'+prefix,kind:'telegram_wire',source_id:'wire',revision:'0',text:null,
      payload:{update_ids:[base+1,base+2]},wire_base64:Buffer.from(JSON.stringify({ok:true,result:[{update_id:base+1,message:marked}]})).toString('base64')});
    const reply=await capture({key:'telegram:fixture:update:'+(base+2),kind:'telegram_update',source_id:'2',revision:String(base+2),text:'agreed',
      payload:{update_id:base+2,message:{message_id:2,date:1700000001,chat:where,from:{id:8},text:'agreed',reply_to_message:marked,quote:{text:'blue widget',position:0}}}});
    const kept=await capture({key:'telegram:fixture:update:'+(base+3),kind:'telegram_update',source_id:'3',revision:String(base+3),text:'Synthetic unrelated note about lunch plans today',
      payload:{update_id:base+3,message:{message_id:3,date:1700000002,chat:where,from:{id:8},text:'Synthetic unrelated note about lunch plans today'}}});
    // Its photo, saved in the file store.
    const bytes=Buffer.from('synthetic photo bytes '+prefix),hash=digest(bytes);
    await mkdir(join(root,'files'),{recursive:true});await writeFile(join(root,'files',hash),bytes);
    await stores.archive.query('UPDATE artifacts SET file_hash=$2,byte_size=$3 WHERE event_id=$1',[message.id,hash,bytes.length]);
    // A guarded copy of the reply, which holds the message it answers, and saved records that hold its id or words.
    const guard=await s.guards.register(reply);
    await stores.derived.query(`INSERT INTO guard_revisions(id,source_id,revision,content,search_text,input_hash,author,preparation_version,operation_id)
      SELECT $2,id,1,input,$3,input_hash,'automatic','fixture',$4 FROM guard_sources WHERE id=$1`,[guard,digest(prefix+':rev'),secret,prefix+':rev']);
    const record=async(name:string,text:string)=>{const id=digest(prefix+name);await stores.derived.query(`INSERT INTO derived_artifacts(id,event_id,kind,content,content_hash,provenance,
      source_revision,input_hash,producer,producer_version,configuration_hash,operation_id,search_text) VALUES($1,$2,'runtime_context',$3,$4,'{}','0',$4,'fixture','1',$4,$5,$6)`,
      [id,kept.id,Buffer.from(text),digest(text),prefix+name,text]);return id;};
    const byId=await record(':id',`context [Archive source: nocheh:event:${message.id}]`),byWords=await record(':words',`earlier: ${secret}`),
      other=await record(':other','Synthetic unrelated note about lunch plans today');

    await s.retirements.set(owner,message.id,{retired:true,expected_revision:0,operation_id:prefix+':owner-hide'});
    // The app's own roles cannot delete archived rows; the worker runs under the installation administrator.
    const admin=connectAdminStores(config),purge=new OffRecordPurge(admin,root);
    cleanup.push(()=>admin.close());
    // Other tests share this database, so the worker may remove their marked messages too; only this one is checked.
    const object=(await stores.control.query('SELECT object_id FROM source_retirements WHERE event_id=$1',[message.id])).rows[0].object_id as string;
    const purged=async()=>(await stores.control.query('SELECT count(*)::int AS n FROM off_record_purges WHERE object_id=$1',[object])).rows[0].n as number;
    while(await purge.run());
    assert.equal(await purged(),0,'the owner\'s own hide is never removed for good');
    await stores.control.query(`UPDATE source_retirements SET decision_authority='off_record',updated_at=now()-interval '1 hour' WHERE event_id=$1`,[message.id]);
    while(await purge.run());
    assert.equal(await purged(),1);

    const left=(await stores.archive.query('SELECT id FROM events WHERE id=ANY($1::text[])',[[message.id,wire.id,reply.id,kept.id]])).rows.map(row=>row.id).sort();
    assert.deepEqual(left,[reply.id,kept.id].sort(),'the message and the batch that carried it are gone');
    const archived=(await stores.archive.query(`SELECT string_agg(convert_from(payload,'UTF8'),'') AS all FROM events WHERE scope=$1`,[chat])).rows[0].all as string;
    assert.ok(!archived.includes('forty two'),'no copy of its words is left in the archive');
    const carried=JSON.parse((await stores.archive.query('SELECT payload FROM events WHERE id=$1',[reply.id])).rows[0].payload.toString()).message;
    assert.deepEqual([carried.reply_to_message,carried.quote,carried.text],[{message_id:1,chat:where,date:1700000000},undefined,'agreed']);
    assert.equal((await stores.archive.query('SELECT count(*)::int AS n FROM artifacts WHERE file_hash=$1',[hash])).rows[0].n,0);
    await assert.rejects(readFile(join(root,'files',hash)),'its file is deleted');
    const guarded=(await stores.derived.query(`SELECT convert_from(s.input,'UTF8') AS input,convert_from(r.content,'UTF8') AS content,r.search_text
      FROM guard_sources s JOIN guard_revisions r ON r.source_id=s.id WHERE s.id=$1`,[guard])).rows[0];
    assert.ok(![guarded.input,guarded.content,guarded.search_text].some((text:string)=>text.includes('forty two')),'the reply\'s guarded copy is cut too');
    assert.equal((await s.guards.register(reply)),guard,'and still matches the reply');
    const contents=new Map((await stores.derived.query('SELECT id,content FROM derived_artifacts WHERE id=ANY($1::text[])',[[byId,byWords,other]])).rows.map(row=>[row.id,row.content.length]));
    assert.deepEqual([contents.get(byId),contents.get(byWords),(contents.get(other)??0)>0],[0,0,true]);
    assert.equal(await s.retirements.isRetired(message),true,'it stays hidden by id');
    assert.deepEqual([...await s.retirements.retiredEvents([message.id,kept.id])],[message.id]);
    assert.equal(await s.retirements.isRetired(kept),false);
    assert.equal(await purge.run(),0,'removed once');
    assert.equal(await purged(),1);
  }finally{for(const close of cleanup)await close();await stores.close();await rm(root,{recursive:true,force:true});}
});

test('a removed message is cut out of whatever carries it, at any depth, and out of nothing that only names it',()=>{
  const chat={id:-1005,type:'supergroup'},marked={message_id:4,date:1,chat,from:{id:7},text:'Synthetic secret'},stub={message_id:4,date:1,chat};
  const cut=(value:unknown)=>{const {payload,changed}=withoutMessage(value,'-1005','4');return {changed,payload};};
  assert.deepEqual(withoutMessage({message:{pinned_message:{...marked,caption:'and caption'}}},'-1005','4').words,['Synthetic secret','and caption'],'what is cut is known, to find it elsewhere');
  assert.deepEqual(withoutMessage({message:{reply_to_message:{...stub,rich_message:{blocks:[{type:'heading',text:'Synthetic'},{type:'paragraph',text:'secret'}]}}}},'-1005','4').words,['Synthetic\nsecret'],'also one with headings (ADR-0515)');
  assert.deepEqual(cut({update_id:1,message:{message_id:5,chat,text:'yes',reply_to_message:marked,quote:{text:'secret'}}}),
    {changed:true,payload:{update_id:1,message:{message_id:5,chat,text:'yes',reply_to_message:stub}}});
  // A reply from another chat, whose chat and first sender would say whose words they were.
  assert.deepEqual(cut({message:{message_id:9,chat:{id:-1006},external_reply:{message_id:4,chat,origin:{type:'user'}},quote:{text:'secret'}}}),
    {changed:true,payload:{message:{message_id:9,chat:{id:-1006}}}});
  // A button pressed on it, a button pressed on a message that answers it, a to-do list's and a poll's notices, and a pin
  // of a message that answers it.
  assert.deepEqual(cut({callback_query:{id:'q',message:marked}}).payload,{callback_query:{id:'q',message:stub}});
  assert.deepEqual(cut({callback_query:{id:'q',message:{message_id:5,chat,reply_to_message:marked}}}).payload,{callback_query:{id:'q',message:{message_id:5,chat,reply_to_message:stub}}});
  assert.deepEqual(cut({message:{message_id:6,chat,checklist_tasks_done:{checklist_message:marked},poll_option_added:{poll_message:marked}}}).payload,
    {message:{message_id:6,chat,checklist_tasks_done:{checklist_message:stub},poll_option_added:{poll_message:stub}}});
  assert.deepEqual(cut({message:{message_id:7,chat,pinned_message:{message_id:5,chat,reply_to_message:marked}}}).payload,
    {message:{message_id:7,chat,pinned_message:{message_id:5,chat,reply_to_message:stub}}});
  // A reaction to it, another message with the same number in another chat, and the message itself are left as they are.
  for(const value of [{message_reaction:{chat,message_id:4,new_reaction:[{type:'emoji',emoji:'👍'}]}},{message:marked},
    {message:{message_id:5,chat:{id:-1006},reply_to_message:{...marked,chat:{id:-1006}}}}])assert.deepEqual(cut(value),{changed:false,payload:value});
});

test('a removal reaches messages only an import brought and every copy inside other messages, touches no other message\'s own copies, and holds when a send is replayed',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const root=await mkdtemp(join(tmpdir(),'nocheh-off-record-reach-'));
  const bare=Date.now(),chat='-100'+bare,other='-100'+(bare+1),base=bare%1000000000,prefix='reach:'+bare,owner={admin:true,scope:null};
  const stores=connectStores(config,passwords),admin=connectAdminStores(config),purge=new OffRecordPurge(admin,root);
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'1',group_ids:[chat,other]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const where={id:Number(chat),type:'supergroup'},secret='Synthetic secret: the green kettle opens with nine four two seven';
  const marked={message_id:40,date:1700000000,chat:where,from:{id:7},text:secret};
  const update=async(id:number,body:Record<string,unknown>,text:string|null=null,scope=chat)=>(await s.capture.capture({version:1,origin:'live',bot_id:'fixture',kind:'telegram_update',scope,
    key:'telegram:fixture:update:'+(base+id),source_id:String((body.message as any)?.message_id??base+id),revision:String(base+id),occurred_at:null,text,payload:{update_id:base+id,...body}} as Envelope)).source.reference;
  // What the Telegram service writes for a send, whose answer from Telegram repeats the message it answers.
  const sendKey=(name:string)=>`outbound:fixture:${prefix}:${name}:sendMessage:${digest(name)}`;
  const send=async(name:string,id:number,text:string,answered:Record<string,unknown>)=>{
    const event=(suffix:string,kind:string,payload:Record<string,unknown>,words:string|null)=>({version:1,key:sendKey(name)+suffix,origin:'generated',bot_id:'fixture',kind,scope:chat,
      source_id:sendKey(name)+suffix,revision:'0',occurred_at:null,text:words,payload});
    const wire=Buffer.from(JSON.stringify({ok:true,result:{message_id:id,date:1700000005,chat:where,from:{id:99,is_bot:true},text,reply_to_message:answered}})).toString('base64');
    const directory=join(root,'spool','pending');await mkdir(directory,{recursive:true});
    for(const value of [event(':intent','outbound_intent',{method:'sendMessage',parameters:{chat_id:chat,text},state:'attempting'},text),
      event(':result','outbound_result',{intent_key:sendKey(name)+':intent',method:'sendMessage',state:'delivered',status:200,wire_base64:wire},null)])
      await writeFile(join(directory,digest(value.key)+'.json'),canonical(value));
    await drainSourceSpool(s.capture,root);
    assert.deepEqual(await readdir(directory),[],name+' is taken in');
    const row=(await stores.archive.query("SELECT id FROM events WHERE scope=$1 AND kind='telegram_delivered_message' AND source_id=$2",[chat,String(id)])).rows[0];
    return row?.id as string|undefined;
  };
  // Marked as an owner's mark would be, a while ago.
  const mark=async(event:string)=>{
    await s.retirements.set(owner,event,{retired:true,expected_revision:0,operation_id:prefix+':'+event});
    return (await stores.control.query(`UPDATE source_retirements SET decision_authority='off_record',updated_at=now()-interval '1 hour' WHERE event_id=$1 RETURNING object_id`,[event])).rows[0].object_id as string;
  };
  const archived=async()=>(await stores.archive.query(`SELECT string_agg(convert_from(payload,'UTF8')||coalesce(convert_from(wire,'UTF8'),'')||coalesce(convert_from(original_text,'UTF8'),''),'') AS all
    FROM events WHERE scope=ANY($1::text[]) OR kind='telegram_wire' AND bot_id='fixture'`,[[chat,other]])).rows[0].all as string;
  const size=async(id:string)=>(await stores.derived.query('SELECT length(content)::int AS n FROM derived_artifacts WHERE id=$1',[id])).rows[0].n as number;
  try{
    const imported=(await s.imports.record(owner,{event:{version:1,key:`telegram-desktop:public_supergroup:${bare}:40:`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',scope:chat,
      source_id:'40',revision:digest(secret),occurred_at:null,text:secret,payload:{chat:{id:bare,type:'public_supergroup',name:'Example group'},message:{id:40,type:'message',from:'Example',from_id:'user7',text:secret}}},
      artifacts:[],derived:[]}) as any).reference as {id:string};
    const reply=await update(1,{message:{message_id:41,date:1700000001,chat:where,from:{id:8},text:'agreed',reply_to_message:marked,quote:{text:'green kettle opens with nine',position:0}}},'agreed');
    await s.capture.capture({version:1,origin:'live',bot_id:'fixture',kind:'telegram_wire',scope:'system',key:'telegram:fixture:wire:'+prefix,source_id:'wire',revision:'0',occurred_at:null,text:null,
      payload:{update_ids:[base+1]},wire_base64:Buffer.from(JSON.stringify({ok:true,result:[{update_id:base+1,message:{reply_to_message:marked}}]})).toString('base64')} as Envelope);
    await update(2,{message:{message_id:42,date:1700000002,chat:where,from:{id:8},pinned_message:marked}});
    await update(3,{message:{message_id:7,date:1700000002,chat:{id:Number(other),type:'supergroup'},from:{id:8},text:'see there',external_reply:{message_id:40,chat:where,origin:{type:'user'}},quote:{text:secret,position:0}}},'see there',other);
    await update(4,{callback_query:{id:'q',from:{id:8},message:{message_id:43,date:1700000002,chat:where,from:{id:99,is_bot:true},text:'Synthetic card',reply_to_message:marked}}});
    const plain=await update(9,{message:{message_id:49,date:1700000002,chat:where,from:{id:8},text:'no quote',reply_to_message:marked}},'no quote');
    const reaction=await update(5,{message_reaction:{chat:where,message_id:40,date:1700000003,user:{id:8},old_reaction:[],new_reaction:[{type:'emoji',emoji:'👍'}]}});
    const before=(await stores.archive.query('SELECT payload FROM events WHERE id=$1',[reaction.id])).rows[0].payload.toString();
    // A message that says the same words itself, with its own guarded copy, memory record and transcript.
    const same=await update(6,{message:{message_id:44,date:1700000004,chat:where,from:{id:8},text:secret}},secret),copy=await s.guards.register(same);
    await stores.derived.query(`INSERT INTO guard_revisions(id,source_id,revision,content,search_text,input_hash,author,preparation_version,operation_id)
      SELECT $2,id,1,input,$3,input_hash,'automatic','fixture',$4 FROM guard_sources WHERE id=$1`,[copy,digest(prefix+':rev'),secret,prefix+':rev']);
    await stores.derived.query("UPDATE guard_sources SET active_revision=1,state='ready' WHERE id=$1",[copy]);
    const record=async(name:string,event:string,kind:string,file:string|null=null)=>{const id=digest(prefix+name);await stores.derived.query(`INSERT INTO derived_artifacts(id,event_id,artifact_id,kind,content,content_hash,provenance,
      source_revision,input_hash,producer,producer_version,configuration_hash,operation_id,search_text) VALUES($1,$2,$3,$4,$5,$6,'{}','0',$6,'fixture','1',$6,$7,$8)`,
      [id,event,file,kind,Buffer.from('said: '+secret),digest(secret),prefix+name,secret]);return id;};
    const memory=await record(':memory',same.id,'memory_input'),transcript=await record(':transcript',same.id,'transcript',digest(prefix+':file')),
      context=await record(':context',same.id,'runtime_context'),quoted=await record(':quoted',reply.id,'memory_input');
    // Nocheh's own message that answers it, kept because no send of a reply to it is on record.
    const answer=(await send('answer',45,'Synthetic answer',marked))!;
    const encoded=async()=>(await stores.derived.query(`SELECT coalesce(string_agg(convert_from(content,'UTF8'),''),'') AS all FROM derived_artifacts WHERE kind LIKE 'outbound%' AND content<>''`)).rows[0].all as string;
    const wireOf=(text:string)=>[...text.matchAll(/"wire_base64":"([^"]+)"/g)].map(match=>Buffer.from(match[1]!,'base64').toString()).join('');
    assert.ok(wireOf(await encoded()).includes(secret));
    await stores.control.query(`INSERT INTO task_reads(event_id,state,answer,applied,unsure) VALUES($1,'done',$2,$3,$3)`,[imported.id,JSON.stringify({title:secret}),JSON.stringify([{title:secret}])]);
    // Long-term memory learned the reply with its quote, and a reply with none.
    await stores.control.query(`INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience,root_reference,root_space,representation_version)
      SELECT $1,generation,1,'installation',$2,$3,'fixture' FROM installation`,[digest(prefix+':space'),JSON.stringify(reply),chat]);
    const learnt=async(source:{id:string})=>{await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,source_reference,source_references,guard_source_id,prepared_id,content_hash,state,session_id,session_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,'done',$8,$8)`,[digest(prefix+':receipt:'+source.id),digest(prefix+':space'),JSON.stringify(source),JSON.stringify([source]),'events:'+source.id,quoted,digest(secret),prefix+':session']);};
    await learnt(reply);await learnt(plain);
    // And an earlier text of the reply, which an edit replaced: a summary may still repeat the quote in it.
    await stores.control.query("INSERT INTO memory_sessions(workspace,key,audience,kind,session_id) VALUES($1,$2,$3,'conversation',$2)",[digest(prefix+':space'),prefix+':session',chat]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,source_reference,source_references,guard_source_id,prepared_id,content_hash,state,session_id,session_key,retired_at)
      SELECT $1,generation,source_reference,source_references,guard_source_id,prepared_id,content_hash,state,session_id,session_key,now() FROM memory_ingestion_receipts WHERE id=$2`,
      [digest(prefix+':receipt:earlier'),digest(prefix+':receipt:'+reply.id)]);
    await stores.control.query("INSERT INTO memory_write_deletions(receipt_id,workspace,session_id,session_key,state) VALUES($1,$2,$3,$3,'done')",[digest(prefix+':receipt:earlier'),digest(prefix+':space'),prefix+':session']);

    const object=await mark(imported.id);
    while(await purge.run());
    assert.equal((await stores.control.query('SELECT copies FROM off_record_purges WHERE object_id=$1',[object])).rows[0].copies,6,'two replies, the pin, the reply elsewhere, the button press and Nocheh\'s answer');
    assert.deepEqual((await stores.control.query("SELECT job_id FROM workflow_registry WHERE family='honcho' AND job_id=ANY($1::text[])",[[reply.id,plain.id].map(id=>'ingest:'+id)])).rows
      .map(row=>row.job_id),['ingest:'+reply.id],'memory learns the reply again without the quote; one with no quote says the same');
    assert.deepEqual((await stores.control.query('SELECT receipt_id,removed,state FROM memory_write_deletions WHERE workspace=$1 ORDER BY created_at',[digest(prefix+':space')])).rows,
      ['earlier',reply.id].map(id=>({receipt_id:digest(prefix+':receipt:'+id),removed:true,state:'pending'})),'what it learned with the quote leaves memory by itself, and the chat stays');
    const left=await archived();
    assert.equal(left.split(secret).length-1,2,'only the message that says it itself still does, in its text and its payload');
    assert.ok(!left.includes('green kettle opens with nine",')&&!left.includes('"quote"'),'no quote of it is left');
    assert.equal((await stores.archive.query('SELECT payload FROM events WHERE id=$1',[reaction.id])).rows[0].payload.toString(),before,'a reaction names it, and stays');
    assert.equal((await stores.archive.query("SELECT count(*)::int AS n FROM events WHERE kind='telegram_wire' AND source_key=$1",['telegram:fixture:wire:'+prefix])).rows[0].n,0,'the batch that brought its reply is gone');
    assert.ok(!wireOf(await encoded()).includes(secret),'the kept answer from Telegram no longer holds it');
    assert.deepEqual([await size(memory)>0,await size(transcript)>0,await size(context),await size(quoted)],[true,true,0,0]);
    const read=(await s.guards.read(copy,await s.guards.state())).value as {text:string};
    assert.equal(read.text,secret,'the other message still reads as before');
    assert.deepEqual((await stores.control.query('SELECT answer,applied,unsure FROM task_reads WHERE event_id=$1',[imported.id])).rows[0],{answer:null,applied:[],unsure:[]});
    assert.deepEqual((await s.retirements.historyRetirements([imported.id])).answered,{[imported.id]:[imported.id]},'an answer Nocheh gave it leaves native history too');
    const work=storageWorkflowOperations(s,async()=>{throw Error('no_runtime_call_expected');}),authority={owner:'inngest' as const,epoch:1};
    assert.deepEqual([(await work.preparation!(imported.id,authority)).state,(await work.memory_review!('source:'+imported.id,authority)).state],['skipped','skipped'],'work still waiting for it ends');

    // The Telegram service replays its journals at every start: the kept answer stays cut, and a removed one is removed again.
    assert.equal(await send('answer',45,'Synthetic answer',marked),answer);
    assert.equal((await archived()).split(secret).length-1,2);
    const gone=(await send('gone',46,'Synthetic answer that goes too',{message_id:44,date:1700000004,chat:where,text:secret}))!;
    await mark(gone);
    while(await purge.run());
    assert.equal((await stores.archive.query('SELECT count(*)::int AS n FROM events WHERE id=$1',[gone])).rows[0].n,0);
    assert.ok(!(await encoded()).includes('Synthetic answer that goes too'),'what the send asked for goes with it');
    assert.equal(await send('gone',46,'Synthetic answer that goes too',{message_id:44,date:1700000004,chat:where,text:secret}),gone);
    assert.equal(await purge.run(),1,'back from the journal, removed again');
    assert.equal((await stores.archive.query('SELECT count(*)::int AS n FROM events WHERE id=$1',[gone])).rows[0].n,0);
    assert.equal(await purge.run(),0);

    // One that fails holds up no other, and is tried again.
    const first=await update(7,{message:{message_id:47,date:1700000006,chat:where,from:{id:8},text:'Synthetic first'}},'Synthetic first'),second=await update(8,{message:{message_id:48,date:1700000006,chat:where,from:{id:8},text:'Synthetic second'}},'Synthetic second');
    const stuck=await mark(first.id);await mark(second.id);
    const failing=new class extends OffRecordPurge {override async purge(id:string){if(id===stuck)throw Error('fixture');return super.purge(id);}}(admin,root),log=console.error;
    console.error=()=>{};
    try{assert.equal(await failing.run(),1);}finally{console.error=log;}
    assert.deepEqual((await stores.archive.query('SELECT id FROM events WHERE id=ANY($1::text[])',[[first.id,second.id]])).rows.map(row=>row.id),[first.id]);
    assert.equal(await purge.run(),1);
  }finally{await admin.close();await stores.close();await rm(root,{recursive:true,force:true});}
});
