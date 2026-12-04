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
import {savePolicy} from '../src/security/store.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {recordTurnReads} from '../src/stores/turn-reads.js';

test('owner freedom lets only the owner\'s live private requests approve themselves, never for a group, defaults to approval and keeps deny rules',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-owner-autonomy-')),key='owner-autonomy:'+Date.now(),group='-'+Date.now();
  const owner:Reader={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=0;
  const capture=async(scope:string,from:number,text:string)=>{
    const label=String(++serial),value:Envelope={version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope,source_id:label,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:serial,date:1700000000,chat:{id:Number(scope),type:scope==='123'?'private':'supergroup',is_forum:false},from:{id:from},text}}};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const actor=async(source:string,scope:string|null,space:string):Promise<Reader>=>{
    const binding=await s.guards.state(),turn:Reader={admin:false,scope,space,turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
    // The agent's runtime reports a conversation with nothing outside in it (ADR-0293).
    if(scope===null)await recordTurnReads(stores.control,turn,'conversation',[]);
    return turn;
  };
  const state=async(id:string)=>(await stores.control.query('SELECT state FROM telegram_action_requests WHERE id=$1',[id])).rows[0].state;
  const queued=async(id:string)=>Number((await stores.control.query("SELECT count(*) FROM workflow_registry WHERE family='actions' AND job_id=$1",[id])).rows[0].count);
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    const initial=await s.ownerAutonomy.get(owner);assert.equal(initial.mode,'approval_required','approval is the default');
    await assert.rejects(s.ownerAutonomy.get({admin:false,scope:null}),{status:403});
    const asked=await s.telegramActions.request(await actor((await capture('123',123,'Send a note')).id,null,'123'),{destination:group,text:'Default waits'});
    assert.equal(await state(asked.id),'proposed');assert.equal(await queued(asked.id),0);

    const enabled=await s.ownerAutonomy.save(owner,{mode:'owner_requests_execute',expected_revision:initial.revision,operation_id:key+':enable'});
    assert.deepEqual(await s.ownerAutonomy.save(owner,{mode:'owner_requests_execute',expected_revision:initial.revision,operation_id:key+':enable'}),enabled,'idempotent');
    await assert.rejects(s.ownerAutonomy.save(owner,{mode:'approval_required',expected_revision:initial.revision,operation_id:key+':stale'}),{code:'owner_autonomy_conflict'});
    const epoch=(await s.guards.state()).epoch;
    const toGroup=await s.telegramActions.request(await actor((await capture('123',123,'Post it in the group')).id,null,'123'),{destination:group,text:'Group waits for its card'});
    assert.equal(toGroup.state,'proposed');assert.equal(await state(toGroup.id),'proposed');assert.equal(await queued(toGroup.id),0,'freedom never posts to a group without its card');
    const toTopic=await s.telegramActions.request(await actor((await capture('123',123,'Post it in the topic')).id,null,'123'),{destination:group+'/topic/5',text:'Topic waits for its card'});
    assert.equal(await state(toTopic.id),'proposed');assert.equal(await queued(toTopic.id),0,'nor to one of its topics');
    const direct=await s.telegramActions.request(await actor((await capture('123',123,'Send it now')).id,null,'123'),{destination:'123',text:'Owner request runs'});
    assert.equal(direct.state,'approved');assert.equal(await state(direct.id),'approved');assert.equal(await queued(direct.id),1);
    const rule=(await stores.control.query("SELECT rule,origin FROM security_events WHERE state='allowed' AND effect_id=(SELECT effect_id FROM security_events WHERE rule LIKE 'owner_autonomy:%' LIMIT 1)")).rows[0];
    assert.deepEqual(rule,{rule:'owner_autonomy:'+enabled.revision,origin:'grant'},'the decision records the setting revision that authorized it');
    const current=await s.telegramActions.request(await actor((await capture('123',123,'Send it here')).id,null,'123'),{destination:'current',text:'Owner chat runs'});
    assert.equal(await state(current.id),'approved','the owner\'s own chat, named as current, needs no card');
    assert.equal((await s.guards.state()).epoch,epoch,'changing the setting and approving a request revoke no context');

    const fromGroup=await s.telegramActions.request(await actor((await capture(group,123,'Owner in a group')).id,group,group),{destination:'123',text:'To my private chat'});
    assert.equal(await state(fromGroup.id),'approved','the owner\'s own request from a group for their private chat needs no approval');
    const memberToOwner=await s.telegramActions.request(await actor((await capture(group,456,'Member in a group')).id,group,group),{destination:'123',text:'Member waits'});
    assert.equal(await state(memberToOwner.id),'proposed','anyone else\'s request for the owner\'s private chat waits');
    const sameGroup=await s.telegramActions.request(await actor((await capture(group,123,'Owner posts here')).id,group,group),{destination:'current',text:'Posted here'});
    assert.equal(await state(sameGroup.id),'approved','a post in the same group needs no approval');
    // A message the person asked to see first waits for its card even where it would go at once (ADR-0340): the owner's
    // own chat under freedom, the owner's request from a group for their private chat, and a post in the same group.
    const shownFirst=[
      await s.telegramActions.request(await actor((await capture('123',123,'Show me first and wait')).id,null,'123'),{destination:'current',text:'Preview mine',ask_first:true}),
      await s.telegramActions.request(await actor((await capture(group,123,'Show me before it goes')).id,group,group),{destination:'123',text:'Preview private',ask_first:true}),
      await s.telegramActions.request(await actor((await capture(group,123,'Show me the post first')).id,group,group),{destination:'current',text:'Preview here',ask_first:true})];
    for(const asked of shownFirst){assert.equal(asked.state,'proposed');assert.equal(await state(asked.id),'proposed');assert.equal(await queued(asked.id),0,'nothing goes before its card');}
    const unasked=await s.telegramActions.request(await actor((await capture('123',123,'Send it, no preview')).id,null,'123'),{destination:'current',text:'Sent at once',ask_first:false});
    assert.equal(await state(unasked.id),'approved','ask_first false changes nothing');
    for(const ask_first of ['true',1,null])await assert.rejects(s.telegramActions.request(await actor((await capture('123',123,'Bad flag '+ask_first)).id,null,'123'),
      {destination:'current',text:'Bad flag',ask_first}),{status:400,code:'invalid_action'});
    const tool=await s.controlledActions.propose(await actor((await capture('123',123,'Run a tool')).id,null,'123'),{kind:'shell',arguments:{command:'printf ok'}});
    assert.equal(tool.state,'approved');assert.match(tool.message,/answer will follow here as a reply/);
    const groupTool=await s.controlledActions.propose(await actor((await capture(group,123,'Group tool')).id,group,group),{kind:'shell',arguments:{command:'printf group'}});
    assert.equal(groupTool.state,'proposed');
    // Each says why it ran, quoting the owner's own words; one still waiting says only who asked (ADR-0294).
    const said=(words:string)=>({kind:'said',who:'owner',name:null,words});
    assert.deepEqual(await s.actionBecause.describe('telegram',direct.id),{because:said('Send it now'),asked:said('Send it now')});
    assert.deepEqual((await s.actionBecause.describe('telegram',sameGroup.id)).because,said('Owner posts here'));
    assert.deepEqual((await s.actionBecause.describe('controlled',tool.id)).because,said('Run a tool'));
    assert.deepEqual(await s.actionBecause.describe('telegram',asked.id),{because:null,asked:said('Send a note')});
    assert.deepEqual(await s.actionBecause.describe('controlled',groupTool.id),{because:null,asked:said('Group tool')});

    const security=(await stores.control.query('SELECT revision FROM security_policy WHERE singleton')).rows[0].revision;
    await savePolicy(stores.control,owner,{expected_revision:Number(security),policy:{version:1,rules:[{id:key+':deny',kind:'telegram.send',outcome:'deny'}]}});
    const denied=await s.telegramActions.request(await actor((await capture('123',123,'Denied send')).id,null,'123'),{destination:'123',text:'Deny rule wins'});
    assert.equal(await state(denied.id),'proposed');assert.equal(await queued(denied.id),0,'an explicit deny rule still blocks');
    await savePolicy(stores.control,owner,{expected_revision:Number(security)+1,policy:{version:1,rules:[]}});

    await s.ownerAutonomy.save(owner,{mode:'approval_required',expected_revision:enabled.revision,operation_id:key+':disable'});
    const after=await s.telegramActions.request(await actor((await capture('123',123,'After disabling')).id,null,'123'),{destination:'123',text:'Waits again'});
    assert.equal(await state(after.id),'proposed');
    assert.equal((await s.ownerAutonomy.get(owner)).history.length,2);
  }finally{await stores.close();await rm(root,{recursive:true,force:true});}
});
