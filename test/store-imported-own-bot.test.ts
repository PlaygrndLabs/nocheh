import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {ensureConnection} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {modelSourceWords} from '../src/source-labels.js';
import {assistantPeer} from '../src/stores/native-memory.js';
import {fixtureServices} from './fixture-agent.js';

// ADR-0385: a Telegram Desktop export names Nocheh's own bot only by its account id. An imported message of that account
// is Nocheh's own, written as Nocheh's delivered replies are, never as a person's.
test('an imported message of Nocheh\'s own bot account is learned as Nocheh\'s, never as a person\'s',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-imported-own-bot-'));
  const run=Date.now(),bare=Number(String(run).slice(-9)),group='-100'+bare,dana=Number(String(run).slice(-8))+1,bot=dana+1;
  const asked:Record<string,unknown>[]=[];let sequence=0;
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',owner_chat:'123',group_ids:[group]}),
    runtime:async(operation,input:any)=>{
      if(operation!=='telegram.member_status')return {literals:[]};
      asked.push(input);return {state:'done',status:'member',name:input.user_id===String(bot)?'Helper Bot':'Dana Example'};
    },memoryEngine:honchoEngine(async(path,body:any)=>{
      if(path.endsWith('/messages/list'))return {items:[]};
      if(path.endsWith('/messages'))return [{...body.messages[0],id:String(++sequence).padStart(21,'m')}];
      if(path.includes('/queue/status'))return {pending_work_units:0,in_progress_work_units:0};
      if(path.includes('/nocheh/queue-health'))return {failed_items:false};
      return {};
    })});
  try {
    await s.guards.reconcile();await s.guards.setMode('off');await s.guards.setMode('on');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,include_history=true,attached_at=now() WHERE singleton');
    // A fixture database is shared: no other bot account is Nocheh's here.
    await stores.control.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    const owner={admin:true,scope:null},chat={id:bare,type:'public_supergroup'};let serial=0;
    const imported=async(from:string,user:number,text:string)=>{
      const message={type:'message',id:++serial,date:'2026-01-01T00:00:00',date_unixtime:String(1767225600+serial),from,from_id:'user'+user,text};
      const event:Envelope={version:1,key:`telegram-desktop:${chat.type}:${chat.id}:${serial}:`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',
        scope:group,source_id:String(serial),revision:digest(JSON.stringify(message)),occurred_at:null,text,payload:{chat:{...chat,name:'Example group'},message}};
      const result=await s.imports.record(owner,{event,artifacts:[],derived:[]}) as any;
      await s.imports.approveLearning(owner,{batch:'fixture',approved:true,event_ids:[result.id]});
      const source=(await s.access.archive.captured(result.id)).reference;await s.guards.prepare(source,'fixture',s.detect);return source;
    };
    const receipts=async(source:{id:string})=>{
      const rows=(await stores.control.query(`SELECT prepared_id,peer_id,peer_ids,speaker_entity_id FROM memory_ingestion_receipts
        WHERE source_reference->>'id'=$1 AND retired_at IS NULL`,[source.id])).rows;
      const texts=(await stores.derived.query('SELECT content FROM derived_artifacts WHERE id=ANY($1::text[])',[rows.map(row=>row.prepared_id)])).rows.map(row=>row.content.toString());
      return {rows,texts};
    };

    // Before Nocheh knows its own account, the export's bot message reads as anyone's: written on a person.
    const unknown=await imported('Helper Bot',bot,'Saved: the pipes are fixed.');
    await s.memory.queueSource(unknown);
    const before=await receipts(unknown);
    assert.equal(before.rows.length,1);assert.notEqual(before.rows[0].peer_id,assistantPeer);assert.ok(before.rows[0].speaker_entity_id);

    // Once a live update named the bot's account, its exported messages are Nocheh's, like a delivered reply.
    await ensureConnection(stores.control as any,'telegram',String(bot));
    const own=await imported('Helper Bot',bot,'Saved: invoice tomorrow.');
    asked.length=0;
    await s.memory.queueSource(own);
    const after=await receipts(own);
    assert.equal(after.rows.length,1);
    assert.equal(after.rows[0].peer_id,assistantPeer,'written by the assistant, which memory never learns about');
    assert.deepEqual(after.rows[0].peer_ids,[assistantPeer]);assert.equal(after.rows[0].speaker_entity_id,null);
    assert.ok(after.texts[0]!.includes('"source":"'+modelSourceWords.honcho.reply+'"')&&!after.texts[0]!.includes('sender_name'),after.texts[0]);
    assert.deepEqual(asked,[],'Telegram is not asked to name Nocheh\'s own account');

    // Someone else's message in the same export stays theirs, and Nocheh's account is never listed among its people.
    const dana1=await imported('Dana',dana,'Thanks!');
    await s.memory.queueSource(dana1);
    const theirs=await receipts(dana1);
    assert.notEqual(theirs.rows[0].peer_id,assistantPeer);assert.ok(theirs.texts[0]!.includes('"sender_name":"Dana Example"'),theirs.texts[0]);
    const facts=(await s.memory.sources.factsFor([own.id,dana1.id]));
    assert.deepEqual([facts.get(own.id)?.author,facts.get(dana1.id)?.author],['nocheh','person']);
  } finally {await stores.close();await rm(root,{recursive:true,force:true});}
});
