import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import type {AssistantPolicy} from '../src/assistant-policy.js';
import {honchoEngine} from '../src/memory/honcho.js';
import type {SourceReference} from '../src/stores/archive.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';

test('the agent searches and reads an edited message only as it is now; the owner keeps every version (ADR-0451)',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-edited-search-'));
  // A synthetic group; the owner is account 123.
  const run=Date.now(),A='-100'+run,old='kestrel'+run,now='falcon'+run,between='heron'+run;
  const policy:AssistantPolicy={enabled:true,owner_id:'123',owner_chat:'123',group_ids:[A],topic_memory:'group'};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>policy,
    runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>{throw Error('no provider');})});
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    let serial=0;
    const capture=async(payload:Record<string,any>):Promise<SourceReference>=>{
      const update=++serial,inner=payload.message??payload.edited_message;
      const value={version:1,key:`edited-search:${run}:${update}`,origin:'live',kind:'telegram_update',bot_id:'123456',scope:A,source_id:String(inner.message_id),
        revision:String(update),occurred_at:String(inner.edit_date??inner.date),text:inner.text??null,payload:{update_id:update,...payload}} as Envelope;
      const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
    };
    const T=1762179120,chat={id:Number(A),type:'supergroup',title:'GP1'},bob={id:456,is_bot:false,first_name:'Bob'};
    const line=(id:number,text:string,more:Record<string,unknown>={})=>({message_id:id,date:T+id,chat,from:bob,text,...more});
    // Message 1 is edited twice: its first words, then words in between, then its words now.
    const first=await capture({message:line(1,`Meet ${old} on Monday`)});
    const middle=await capture({edited_message:line(1,`Meet ${between} on Monday`,{edit_date:T+100})});
    const last=await capture({edited_message:line(1,`Meet ${now} on Tuesday`,{edit_date:T+200})});
    // Message 2 was never edited; message 3's only edit changed nothing but its edit time.
    const plain=await capture({message:line(2,`The ${old} notes are here`)});
    const same=await capture({message:line(3,`Same ${now} words`)});
    const resent=await capture({edited_message:line(3,`Same ${now} words`,{edit_date:T+300})});

    // A message that replies to message 1 as it was first sent.
    const reply=await capture({message:line(4,'Which day was that?',{reply_to_message:line(1,`Meet ${old} on Monday`)})});

    const versions=await s.retirements.versions([first.id,middle.id,last.id,plain.id,same.id,resent.id,reply.id]);
    assert.deepEqual(Object.fromEntries(versions),{[first.id]:{at:first.id,now:last.id},[middle.id]:{at:first.id,now:last.id},[last.id]:{at:first.id,now:last.id},
      [same.id]:{at:same.id,now:resent.id},[resent.id]:{at:same.id,now:resent.id}},'a message captured once is not listed');
    assert.deepEqual(Object.fromEntries(await s.retirements.versions([middle.id])),{[middle.id]:{at:first.id,now:last.id}},'one revision asked alone');
    assert.equal((await s.retirements.versions([])).size,0);

    const binding=await s.guards.state();
    const asked=(await capture({message:line(9,'What did we say?')})).id;
    const group:Reader={admin:false,scope:A,space:A,turnEvent:asked,generation:binding.generation,guard_epoch:binding.epoch};
    const ids=(hits:any[])=>hits.map(hit=>hit.id??String(hit.source).slice('nocheh:event:'.length)).sort();

    // archive_search: an earlier version's words find nothing of its message; the words it has now find it once.
    assert.deepEqual(ids(await s.sources.search(group,old,10)),[plain.id],'the first words of an edited message are no hit');
    assert.deepEqual(ids(await s.sources.search(group,between,10)),[],'nor the words of an edit made since');
    assert.deepEqual(ids(await s.sources.search(group,now,10)),[last.id,resent.id].sort(),'each message once, as it is now');
    assert.deepEqual(ids(await s.sources.search(group,`${now} Tuesday`,10)),[last.id]);

    // memory_search: what memory still holds of an earlier version is left out; the rest keeps its order.
    const found=await s.sources.found(group,[first.id,plain.id,middle.id,last.id],10);
    assert.deepEqual(found.map(hit=>hit.source),['nocheh:event:'+plain.id,'nocheh:event:'+last.id]);

    // archive_page: each message once, where it was sent, as it is now, marked edited.
    const page=await s.sources.page(group,{chat:'',from:'',to:'',after:'',count:50});
    const items=page.items as any[],of=(ref:SourceReference)=>items.filter(item=>item.source==='nocheh:event:'+ref.id);
    assert.deepEqual([first,middle,same].map(ref=>of(ref).length),[0,0,0],'earlier revisions are not shown');
    assert.equal(of(last).length,1);
    assert.deepEqual([of(last)[0].type,of(last)[0].edited,of(last)[0].at,of(last)[0].text],['message',true,new Date((T+1)*1000).toISOString(),`Meet ${now} on Tuesday`],
      'message 1 stands where it was sent, as it is now');
    assert.deepEqual([of(resent)[0].type,of(resent)[0].edited],['message',true]);
    assert.equal(of(plain)[0].edited,undefined,'a message never edited is not marked');
    assert.equal(of(reply)[0].reply_source,undefined,'what it replies to is on the page');
    assert.ok(!JSON.stringify(items).includes(old+' on Monday')&&!JSON.stringify(items).includes(between),'no earlier words on the page');
    const later=await s.sources.page(group,{chat:'',from:new Date((T+3)*1000).toISOString(),to:'',after:'',count:50});
    assert.equal((later.items as any[]).find(item=>item.source==='nocheh:event:'+reply.id).reply_source,'nocheh:event:'+last.id,'off the page, a reply opens the message as it is now');

    // archive_read: any revision opens the message as it is now; what a reply answers reads as it is now too.
    assert.equal(await s.sources.now(group,first.id),last.id);
    assert.equal(await s.sources.now(group,plain.id),plain.id);
    const opened=await s.sources.opened(group,last.id,{replies:3,chain:1}) as any;
    assert.deepEqual([opened.edited,opened.event.text],[true,`Meet ${now} on Tuesday`]);
    assert.deepEqual(opened.replies.items.map((item:any)=>item.source),['nocheh:event:'+reply.id]);
    const answering=await s.sources.opened(group,reply.id,{replies:3,chain:1}) as any;
    assert.deepEqual([answering.edited,answering.reply_to.source,answering.reply_to.text],[undefined,'nocheh:event:'+last.id,`Meet ${now} on Tuesday`]);
    const quoted=await s.sources.repliedTo(group,[{id:reply.id,payload:{message:line(4,'Which day was that?',{reply_to_message:line(1,`Meet ${old} on Monday`)})}}],{text:true});
    assert.equal(quoted.get(reply.id)?.text,`Meet ${now} on Tuesday`,'a reply quote reads the message as it is now');

    // The owner's dashboard keeps every version: in search, memory hits, pages and opened records.
    const owner={admin:true,scope:null} as Reader;
    assert.deepEqual(ids(await s.sources.search(owner,old,10)),[first.id,plain.id].sort());
    assert.deepEqual(ids(await s.sources.search(owner,between,10)),[middle.id]);
    assert.deepEqual(ids(await s.sources.found(owner,[first.id,last.id],10)),[first.id,last.id].sort());
    const all=(await s.sources.page(owner,{chat:A,from:'',to:'',after:'',count:50})).items as any[];
    assert.deepEqual([first,middle,last].map(ref=>all.filter(item=>item.source==='nocheh:event:'+ref.id).map(item=>item.type)),[['message'],['edit'],['edit']]);
    assert.equal(await s.sources.now(owner,first.id),first.id);
  } finally {
    await Promise.all([stores.archive.end(),stores.derived.end(),stores.control.end()]);await rm(root,{recursive:true,force:true});
  }
});
