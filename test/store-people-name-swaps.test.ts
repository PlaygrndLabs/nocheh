import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {ensureAccount,ensureConnection} from '../src/stores/chats.js';
import {storageGuardService} from '../src/stores/guard-service.js';
import {shownNames} from '../src/stores/shown-names.js';
import {fixtureServices} from './fixture-agent.js';

// ADR-0341: a group, a topic, a member's chat or a private answer reads a line the owner wrote before their People name
// was set with that name; the owner's own chat keeps the name the chat app showed.
test('a stored line the owner wrote reads the owner\'s People name in everyone\'s conversation but the owner\'s',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-name-swaps-'));
  const run=Date.now(),key='name-swaps:'+run,group='-100'+run,bob=String(run).slice(-9),policy={enabled:true,owner_id:'123',owner_chat:'123',group_ids:[group]};
  const detected:string[]=[];
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>policy,
    runtime:async(_operation,input)=>{detected.push(String(input.text));return {literals:[]};},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  try {
    let serial=0;
    const say=async(from:number,first:string,text:string,chat=group)=>{
      const id=++serial,kind=chat===group?{type:'supergroup',is_forum:false}:{type:'private'};
      const event:Envelope={version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:'999',scope:chat,source_id:String(id),revision:'1',occurred_at:null,text,
        payload:{update_id:id,message:{message_id:id,date:1700000000+id,chat:{id:Number(chat),...kind},from:{id:from,is_bot:false,first_name:first},text}}};
      const source=(await s.capture.capture(event)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
    };
    await s.guards.reconcile();await s.guards.setMode('off');await s.guards.setMode('on');
    const connection=await ensureConnection(stores.control,'telegram');
    await ensureAccount(stores.control,connection,{external:'123',display_name:'Synthetic 123'});
    await ensureAccount(stores.control,connection,{external:bob,display_name:'Bob Builder'});
    const owner:Reader={admin:true,scope:null};
    const budget=await say(123,'Synthetic 123','The client approved a budget of 12,000.'),mine=(await s.entities.context(budget,[])).speaker!;
    const his=(await s.entities.context(await say(Number(bob),'Bob Builder','Hello all.'),[])).speaker!;
    // Until the owner names anyone, the owner's People entry shows the Telegram name, so no name differs.
    assert.deepEqual(await shownNames(stores.control,policy),[]);

    await s.entities.rename(owner,mine.id,{name:'Darius Vale',expected_revision:mine.revision,operation_id:key+':owner'});
    await s.entities.rename(owner,his.id,{name:'Robert Example',expected_revision:his.revision,operation_id:key+':bob'});
    assert.deepEqual(new Map(await shownNames(stores.control,policy)),new Map([['Synthetic 123','Darius Vale'],['Bob Builder','Robert Example']]));

    // A member's turn in the group: the owner's stored line reads the People name, and the secret check reads the request
    // as it is sent.
    const asked=await say(Number(bob),'Bob Builder','Who told this group about the budget?'),binding=await s.guards.state();
    const member:Reader={admin:false,scope:group,space:group,turnEvent:asked.id,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
    await s.turns.binding(member);
    const guard=storageGuardService(s),stored='[Group message from Synthetic 123, sent 2023-11-14 22:13 UTC] [the owner]\nThe client approved a budget of 12,000.';
    const checked=detected.length;
    const request={model:'fixture-model',messages:[{role:'user',content:stored},{role:'assistant',content:'Synthetic 123 said 12,000.'},
      {role:'user',content:'[Group message from Bob Builder, sent 2023-11-14 22:14 UTC] [a member]\nWho told this group about the budget?'}]};
    const sent=(await guard(member,{destination:'https://fixture.example/v1',payload:request})) as {guarded:boolean;payload:any};
    assert.equal(sent.guarded,true);
    assert.equal(sent.payload.messages[0].content,stored.replace('Synthetic 123','Darius Vale'));
    assert.equal(sent.payload.messages[1].content,'Synthetic 123 said 12,000.','words written before stay as written');
    assert.equal(sent.payload.messages[2].content,request.messages[2]!.content,'a member\'s line is not the owner\'s');
    assert.ok(detected.slice(checked).some(item=>item.includes('[Group message from Darius Vale, sent')),'the secret check reads what is sent');

    // The agent knows the owner as Darius Vale, and a search by that name finds what Telegram showed as Synthetic 123.
    assert.deepEqual((await s.sources.search(member,'Darius Vale budget')).map(hit=>hit.id),[budget.id]);

    // The owner's own chat keeps both names.
    const own=await say(123,'Synthetic 123','What is the budget?','123'),now=await s.guards.state();
    const ownTurn:Reader={admin:false,scope:null,space:'123',turnEvent:own.id,generation:now.generation,guard_epoch:now.epoch,revision:now.epoch};
    await s.turns.binding(ownTurn);
    const kept=(await guard(ownTurn,{destination:'https://fixture.example/v1',payload:request})) as {payload:any};
    assert.equal(kept.payload.messages[0].content,stored);
  } finally {
    await Promise.all([stores.archive.end(),stores.derived.end(),stores.control.end()]);await rm(root,{recursive:true,force:true});
  }
});
