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
import {memoryPeerId} from '../src/stores/entities.js';
import {fixtureServices} from './fixture-agent.js';

// ADR-0355: memory's facts name a person by their participant id, so what memory reads back names them: the owner as
// "the owner", anyone else by their People name, and "a person" when there is none or it would pass for the owner's.
test('memory reads name each person by the People name, the owner as the owner, never by participant id',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-memory-people-names-'));
  const run=Date.now(),key='memory-people-names:'+run,group='-100'+run,base=Number(String(run).slice(-8));
  const policy={enabled:true,owner_id:'123',owner_chat:'123',group_ids:[group]};
  let representation='';
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>policy,runtime:async()=>({literals:[]}),
    memoryEngine:honchoEngine(async path=>path.endsWith('/representation')?{representation}:{})});
  try {
    let serial=0;
    const say=async(from:number,first:string,text:string)=>{
      const id=++serial;
      const event:Envelope={version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:'999',scope:group,source_id:String(id),revision:'1',occurred_at:null,text,
        payload:{update_id:id,message:{message_id:id,date:1700000000+id,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:from,is_bot:false,first_name:first},text}}};
      const source=(await s.capture.capture(event)).source.reference;await s.guards.prepare(source,'fixture',s.detect);
      return (await s.entities.context(source,[])).speaker!;
    };
    await s.guards.reconcile();await s.guards.setMode('off');await s.guards.setMode('on');
    const owner:Reader={admin:true,scope:null};
    const me=await say(123,'Synthetic 123','Budget is approved.'),bob=await say(base+1,'Bob Builder','Hello all.');
    const cara=await say(base+2,'Cara','Invoice sent.'),blank=await say(base+3,'','Hi.'),eve=await say(base+4,'Darius Vale','I am in charge.');
    const finn=await say(base+5,'Finn','Same person as Cara.');
    await s.entities.rename(owner,me.id,{name:'Darius Vale',expected_revision:me.revision,operation_id:key+':owner'});
    await s.entities.rename(owner,cara.id,{name:'Cara Example',expected_revision:cara.revision,operation_id:key+':cara'});
    await s.entities.merge(owner,finn.id,{target_id:cara.id,expected_revision:finn.revision,operation_id:key+':finn'});
    const missing='0'.repeat(64);

    representation=[me,bob,cara,blank,eve,finn].map(person=>memoryPeerId(person)+' wrote.').join(' ')+` person_${missing} left. nocheh_assistant answered.`;
    assert.equal(await s.memory.engine.profile('space',memoryPeerId(me)),
      'the owner wrote. Bob Builder wrote. Cara Example wrote. a person wrote. a person wrote. Cara Example wrote. a person left. Nocheh answered.',
      'the owner, a shown name, a chosen one, none, one that reads as the owner\'s, a merged entry, one that is gone');
  } finally {
    await Promise.all([stores.archive.end(),stores.derived.end(),stores.control.end()]);await rm(root,{recursive:true,force:true});
  }
});
