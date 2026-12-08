import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {honchoEngine} from '../src/memory/honcho.js';

test('hiding the first message memory learned from, or any one message, keeps the memory working (ADR-0353)',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Pool(config);try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-memory-anchor-')),key='anchor:'+Date.now(),group='-'+Date.now();
  const owner:Reader={admin:true,scope:null};
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>({}))});
  const said=async(id:number,text:string)=>{
    const event:Envelope={version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:key,scope:group,source_id:key+':'+id,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:id,date:id,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:200+id},text}}};
    const source=(await services.capture.capture(event)).source.reference;
    await services.guards.prepare(source,'fixture',services.detect);return source;
  };
  const hide=async(id:string,retired:boolean,revision:number)=>services.retirements.set(owner,id,{retired,expected_revision:revision,operation_id:`${key}:${id}:${revision}`});
  const anchor=async(workspace:string)=>(await services.memory.current(workspace)).principal.turnEvent;
  const request=(workspace:string,input:string)=>services.memory.prepareRequest({workspace,route:'/v1/embeddings',background:true,payload:{model:'fixture',input}});
  try {
    await services.guards.reconcile();await services.guards.setMode('off');await services.guards.setMode('on');
    assert.equal((await services.memory.attachByDefault()).connection.attached,true);
    // The first message learned (here Nocheh's own join notice in a group, say) is the memory's first message.
    const first=await said(1,'Nocheh joined the group.');
    const workspace=(await services.memory.queueSource(first))[0]!.workspace;
    const second=await said(2,'The launch moved to Thursday.');
    await services.memory.queueSource(second);
    assert.equal(await anchor(workspace),first.id,'memory names its first message while the owner can read it');
    assert.ok(await request(workspace,'before the hide'));

    await hide(first.id,true,0);
    assert.equal(await anchor(workspace),second.id,'a hidden first message gives way to the earliest learned message still readable');
    assert.ok(await request(workspace,'after hiding the first message'),'Honcho\'s model calls still pass');
    const third=await said(3,'Budget review is on Friday.');
    assert.equal((await services.memory.queueSource(third))[0]!.workspace,workspace,'a group message is still learned into the same memory');
    const reader:Reader={admin:false,scope:group,space:group,turnEvent:third.id,...await services.guards.state().then(binding=>({generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch}))};
    assert.ok(await services.memory.recall(reader,'When is the launch?'),'and recall answers');

    await hide(second.id,true,0);
    assert.equal(await anchor(workspace),third.id,'each hide moves on to the next readable message');
    assert.ok(await request(workspace,'after hiding two messages'));

    await hide(first.id,false,1);
    assert.equal(await anchor(workspace),first.id,'undoing the hide brings the first message back');

    await hide(first.id,true,2);await hide(third.id,true,0);
    assert.equal(await anchor(workspace),first.id,'with nothing learned left to read, the first message stays named, as before');
    await assert.rejects(request(workspace,'nothing readable'),{code:'turn_source_denied'});
  } finally {
    await stores.close();await rm(root,{recursive:true,force:true});
  }
});
