import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {honchoEngine} from '../src/memory/honcho.js';

/** Secrets the fixture secret check finds, in English, Persian and with an emoji. */
const SECRETS=['saffronpass','رمزعبور۱۲۳۴','vault🔑42'];
/** A first model request of a new chat, shaped like an agent's: a long system prompt in blocks, forty tools with their
 *  schemas, and the chat's carried messages, some holding secrets, a fixed secret pattern or a text past 24,000 characters. */
function firstRequest(chat:string,messages=50) {
  const tools=Array.from({length:40},(_,i)=>({name:'tool_'+i,description:'Tool '+i+' does one documented thing for the assistant and returns JSON.',
    input_schema:{type:'object',properties:Object.fromEntries(Array.from({length:4},(_,j)=>['field_'+i+'_'+j,{type:'string',description:'Field '+j+' of tool '+i+'.'}])),
      required:['field_'+i+'_0']}}));
  const said=(i:number)=>i===3?`Chat ${chat}: the wifi is ${SECRETS[0]} and the door code is ${SECRETS[0]} too.`:
    i===7?`گفتگو ${chat}: رمز ${SECRETS[1]} است.`:i===11?`Chat ${chat}: password: hunter22${chat}x and ${SECRETS[2]}`:
    i===13?`Chat ${chat} key sk-${'Q7w2'.repeat(6)} in a sentence.`:
    i===17?`Chat ${chat} long note `+'word '.repeat(4900)+SECRETS[0]+' '+'tail '.repeat(1500):
    `Chat ${chat} message ${i}: let us talk about the plan for item ${i}.`;
  return {model:'fixture-model',max_tokens:4096,
    system:Array.from({length:8},(_,i)=>({type:'text',text:'System prompt section '+i+'. '+'The assistant follows these rules carefully. '.repeat(40)})),
    tools,messages:Array.from({length:messages},(_,i)=>({role:i%2?'assistant':'user',content:said(i)}))};
}

test('a new chat\'s first model request goes on before its secret check records are saved, with the copies they publish (ADR-0359)',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:600000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-first-request-')),key='first-request:'+Date.now();
  // Database calls are counted; NOCHEH_SPEED_LATENCY_MS makes each wait that much longer, like a busy small server.
  let queries=0;const latency=Number(process.env.NOCHEH_SPEED_LATENCY_MS??0);
  const slow=(query:any)=>async(...args:any[])=>{queries++;if(latency)await new Promise(resolve=>setTimeout(resolve,latency));return query(...args);};
  for(const pool of [stores.derived,stores.control,stores.archive]) {
    (pool as any).query=slow(pool.query.bind(pool));
    const connect=pool.connect.bind(pool);
    // pg's own pool.query connects with a callback; only promise callers get a counted client.
    (pool as any).connect=(...args:any[])=>{
      if(args.length)return (connect as any)(...args);
      return connect().then(client=>{if(!(client as any).counted){(client as any).counted=true;client.query=slow(client.query.bind(client)) as any;}return client;});
    };
  }
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:['-321']}),
    runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>{throw Error('no provider calls');})});
  const event:Envelope={version:1,key,origin:'live',bot_id:'fixture',kind:'telegram_update',scope:'123',source_id:key,revision:'1',occurred_at:null,
    text:'Hello.',payload:{message:{chat:{id:123,type:'private'},text:'Hello.'}}};
  const warnings:string[]=[],warn=console.warn;
  try {
    await services.guards.reconcile();
    const source=(await services.capture.capture(event)).source.reference;
    await services.guards.prepare(source,'fixture',async()=>[]);
    const binding=await services.guards.state();
    const reader=(profile:string,epoch=binding.epoch):Reader=>({admin:false,scope:null,space:'123',turnEvent:source.id,generation:binding.generation,
      guard_epoch:epoch,logical_profile:profile} as Reader);
    const detect=async(text:string)=>{await new Promise(resolve=>setTimeout(resolve,50));return SECRETS.filter(secret=>text.includes(secret));};
    console.warn=(line:string)=>{warnings.push(String(line));};
    const results:Record<string,unknown>={};
    const measure=async(label:string,principal:Reader,value:unknown)=>{
      const before=queries,start=performance.now();
      const result=await services.prepared.prepare(principal,value,detect,{request:true});
      const ms=Math.round(performance.now()-start),waited=queries-before;
      await (services.prepared as {settled?:()=>Promise<void>}).settled?.();
      const timing={label,ms,queries_before_reply:waited,queries_in_all:queries-before,saved_after_ms:Math.round(performance.now()-start)};
      process.stdout.write('# '+JSON.stringify(timing)+'\n');results[label]=result;
      return {result,waited};
    };
    // The first chat: every text is new to the install. Then a second new chat, whose fixed prompt and tools were checked
    // for the first, and the first chat again after a guard epoch moved.
    const first=await measure('first chat ever',reader('a'),firstRequest('a'));
    const second=await measure('another new chat',reader('b'),firstRequest('b'));
    await stores.control.query('UPDATE guard_state SET epoch=epoch+1 WHERE singleton');
    const after=await measure('first chat after an epoch moved',reader('a',(await services.guards.state()).epoch),firstRequest('a'));
    if(process.env.NOCHEH_SPEED_RESULTS)await writeFile(process.env.NOCHEH_SPEED_RESULTS,JSON.stringify(results));
    for(const {result,waited} of [first,second,after]) {
      assert.ok(waited<300,'the request waited on '+waited+' database calls');
      const sent=JSON.stringify(result);
      for(const secret of [...SECRETS,'hunter22','sk-Q7w2'])assert.ok(!sent.includes(secret),'a secret reached the model request');
      assert.equal(JSON.stringify((result as {tools:unknown}).tools),JSON.stringify(firstRequest('a').tools),'the request structure is unchanged');
    }
    assert.equal(JSON.stringify(after.result),JSON.stringify(first.result),'a later epoch reads the copies first sent');
    // Every copy the request went on with is the copy its publication made.
    assert.equal(warnings.filter(line=>line.includes('secret_check')).length,0,warnings.join('\n'));
    const published=(await stores.derived.query("SELECT count(*)::int AS n FROM derived_artifacts WHERE kind='runtime_context' AND operation_id LIKE 'guard-context:%'")).rows[0].n;
    assert.ok(published>200,'the records were saved after the request went on');
  } finally {console.warn=warn;await stores.close();await rm(root,{recursive:true,force:true});}
});
