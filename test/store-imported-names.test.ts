import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';

// ADR-0351: someone known only from an imported export is named in memory by Telegram's own name for that account,
// never by the name the export wrote (a saved contact's is the name the owner gave it).
test('an imported sender is named by the name Telegram gives the account, asked once, never by the export\'s name',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-imported-names-'));
  const run=Date.now(),bare=Number(String(run).slice(-9)),group='-100'+bare,dana=Number(String(run).slice(-8))+1,gone=dana+1,live=dana+2;
  const asked:Record<string,unknown>[]=[];let flood=false,sequence=0;
  const answers:Record<string,Record<string,unknown>>={[String(dana)]:{state:'done',status:'left',name:'Dana Example',username:'dana_example'},
    [String(gone)]:{state:'failed',error_code:'telegram_member_unknown'}};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',owner_chat:'123',group_ids:[group]}),
    runtime:async(operation,input:any)=>{
      if(operation!=='telegram.member_status')return {literals:[]};
      asked.push(input);if(flood){const {HttpError}=await import('../src/http.js');throw new HttpError(429,'quota_paused');}
      return answers[input.user_id]??{state:'failed',error_code:'telegram_member_unknown'};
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
    const owner={admin:true,scope:null},chat={id:bare,type:'public_supergroup'};let serial=0;
    const imported=async(from:string,user:number,text:string)=>{
      const message={type:'message',id:++serial,date:'2026-01-01T00:00:00',date_unixtime:String(1767225600+serial),from,from_id:'user'+user,text};
      const event:Envelope={version:1,key:`telegram-desktop:${chat.type}:${chat.id}:${serial}:`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',
        scope:group,source_id:String(serial),revision:digest(JSON.stringify(message)),occurred_at:null,text,payload:{chat:{...chat,name:'Example group'},message}};
      const result=await s.imports.record(owner,{event,artifacts:[],derived:[]}) as any;
      await s.imports.approveLearning(owner,{batch:'fixture',approved:true,event_ids:[result.id]});
      const source=(await s.access.archive.captured(result.id)).reference;await s.guards.prepare(source,'fixture',s.detect);return source;
    };
    const written=async(source:{id:string})=>{
      const rows=(await stores.control.query('SELECT prepared_id FROM memory_ingestion_receipts WHERE source_reference->>\'id\'=$1 AND retired_at IS NULL',[source.id])).rows;
      return (await stores.derived.query('SELECT content FROM derived_artifacts WHERE id=ANY($1::text[])',[rows.map(row=>row.prepared_id)])).rows.map(row=>row.content.toString());
    };
    const named=(texts:string[])=>texts.map(text=>/"sender_name":"([^"]*)"/.exec(text)?.[1]??null);

    // The export calls Dana by the owner's contact name; memory and People use Telegram's own name, asked once.
    const first=await imported('My plumber Dana',dana,'The pipes are fixed.');
    assert.ok((await s.memory.queueSource(first)).length);
    assert.deepEqual(named(await written(first)),['Dana Example']);
    assert.deepEqual(asked,[{chat_id:group,user_id:String(dana)}],'only the group and the account\'s id are sent');
    const second=await imported('My plumber Dana',dana,'Invoice tomorrow.');
    await s.memory.queueSource(second);
    assert.deepEqual(named(await written(second)),['Dana Example']);assert.equal(asked.length,1,'asked once per account');
    const people=JSON.stringify(await s.entities.list(owner,{kind:'person',query:'dana'}));
    assert.ok(people.includes('Dana Example')&&!people.includes('My plumber'),'People shows Telegram\'s name, never the contact name');
    for(const text of [...await written(first),...await written(second)])assert.ok(!text.includes('"sender_name":"My plumber'),text);

    // An account Telegram cannot name stays unnamed, and is not asked again for each message.
    const lost=await imported('Old contact',gone,'See you.');await s.memory.queueSource(lost);
    assert.deepEqual(named(await written(lost)),[null]);
    const again=await imported('Old contact',gone,'Bye.');await s.memory.queueSource(again);
    assert.deepEqual(named(await written(again)),[null]);assert.equal(asked.length,2);

    // Flood control on the bot is no answer: the write waits and asks again later, never writing without the name.
    flood=true;
    const waiting=await imported('Someone',live,'Hello.');
    await assert.rejects(s.memory.queueSource(waiting),{code:'quota_paused'});assert.deepEqual(await written(waiting),[]);
    flood=false;answers[String(live)]={state:'done',status:'in',name:'Lee Example'};
    await s.memory.queueSource(waiting);assert.deepEqual(named(await written(waiting)),['Lee Example']);
  } finally {await stores.close();await rm(root,{recursive:true,force:true});}
});
