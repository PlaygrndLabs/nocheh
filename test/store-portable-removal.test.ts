import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {access,mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {canonical,digest,type Envelope} from '../src/archive.js';
import type {Interpretation} from '../src/interpretations.js';
import {reader,type Reader} from '../src/access.js';
import {HttpError,json} from '../src/http.js';
import {retiredSources} from '../src/stores/agent-routes.js';
import type {SourceReference} from '../src/stores/archive.js';
import {storeSchemas} from '../src/stores/schema.js';
import {connectAdminStores,connectStores,initializeStoreDatabases,storeNames,type StorePools} from '../src/stores/connections.js';
import {OffRecordPurge,removals} from '../src/stores/off-record-purge.js';
import {OwnerStorageApi} from '../src/stores/owner-api.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {fixtureServices} from './fixture-agent.js';

const fixture={skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000};
const LONELY='The alarm code of the back door is osprey-8812 until Sunday';
const SECRET='kestrel-4471',WORDS=`The staging vault password is ${SECRET} and it rotates every Friday evening`;
const FILE='Page one of the spare vault codes: heron-2290';
const owner:Reader={admin:true,scope:null};

/** Which of these words a package holds, in any of its files and in what its records keep encoded. */
async function found(folder:string,words:readonly string[]):Promise<string[]> {
  const seen=new Set<string>(),look=(text:string|Buffer)=>{for(const word of words)if(text.includes(word))seen.add(word);};
  const inside=(value:unknown):void=>{
    if(typeof value==='string'){look(value);if(value.length%4===0&&/^[A-Za-z0-9+/]{8,}={0,2}$/.test(value))look(Buffer.from(value,'base64'));}
    else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){look(key);inside(item);}
  };
  for(const entry of await readdir(folder,{recursive:true,withFileTypes:true})) {
    if(!entry.isFile())continue;
    const bytes=await readFile(join(entry.parentPath,entry.name));look(bytes);
    if(entry.name.endsWith('.ndjson'))for(const line of bytes.toString().split('\n').filter(Boolean))inside(JSON.parse(line));
  }
  return [...seen].sort();
}

/** Installations side by side, each with its own tables, folder and owner API, as two machines would have. */
interface Installation {s:ReturnType<typeof fixtureServices>;stores:StorePools;admin:StorePools;port:number;purge:OffRecordPurge}
async function installations(count:number) {
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const root=await mkdtemp(join(tmpdir(),'nocheh-portable-removal-')),token=digest(root),chat='-100'+Date.now(),closing:(()=>Promise<unknown>)[]=[];
  const made:Installation[]=[];
  for(let index=0;index<count;index++) {
    const schema='removal_'+randomUUID().replaceAll('-','');
    for(const name of storeNames) {
      const db=new pg.Client({...config,database:'nocheh_'+name});await db.connect();
      try {
        await db.query(`CREATE SCHEMA ${schema} AUTHORIZATION nocheh_${name}_owner; SET search_path=${schema},pg_catalog; SET ROLE nocheh_${name}_owner`);
        await db.query(storeSchemas[name]);if(name==='control')await db.query('INSERT INTO installation(singleton,generation) VALUES(true,$1)',[randomUUID()]);
        await db.query(`GRANT USAGE ON SCHEMA ${schema} TO nocheh_${name}; GRANT SELECT,INSERT ON ALL TABLES IN SCHEMA ${schema} TO nocheh_${name}; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO nocheh_${name}`);
        await db.query(name==='archive'?'GRANT UPDATE(file_hash,byte_size) ON artifacts TO nocheh_archive':`GRANT UPDATE,DELETE ON ALL TABLES IN SCHEMA ${schema} TO nocheh_${name}`);
      }finally{await db.end();}
    }
    const options='-c search_path='+schema+',pg_catalog',dataDir=join(root,String(index));
    const stores=connectStores({...config,options},passwords),admin=connectAdminStores({...config,options});
    const s=fixtureServices(stores,{dataDir,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[chat]}),runtime:async()=>({literals:[]}),
      memoryEngine:honchoEngine(async()=>({}))});
    await s.guards.reconcile();
    const api=new OwnerStorageApi(s),server=createServer((req,res)=>{void(async()=>{
      if(req.url==='/internal/sources/retired'&&reader(req,token).admin)return json(res,200,await retiredSources(s,req));
      if(!await api.handle(reader(req,token),req,res,new URL(req.url!,'http://fixture')))throw new HttpError(404,'not_found');
    })().catch(error=>json(res,error instanceof HttpError?error.status:503,{error:error instanceof HttpError?error.code:'service_unavailable'}));});
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address==='object');
    made.push({s,stores,admin,port:address.port,purge:new OffRecordPurge(admin,dataDir)});
    closing.push(async()=>{
      await new Promise<void>(resolve=>server.close(()=>resolve()));await s.prepared.settled();await admin.close();await stores.close();
      for(const name of storeNames){const db=new pg.Client({...config,database:'nocheh_'+name});await db.connect();try{await db.query(`DROP SCHEMA ${schema} CASCADE`);}finally{await db.end();}}
    });
  }
  /** Runs the transfer tools against installation `at`: `body` prints one JSON answer, or fails with a code. */
  const tool=async(at:number,body:string)=>{
    const script=`import json,os,sqlite3,urllib.request
from pathlib import Path
from tools.operations.archive.archive import export_archive,import_archive,removed_messages
from tools.operations.archive.portable import export_all,import_all
root=Path(os.environ['TRANSFER_ROOT'])
class API:
 storage_layout='original-only-v1'
 def call(self,path,body=None,binary=False,timeout=60):
  request=urllib.request.Request('http://127.0.0.1:${made[at]!.port}'+path,data=None if body is None else json.dumps(body).encode(),headers={'Authorization':'Bearer '+os.environ['TRANSFER_TOKEN']})
  with urllib.request.urlopen(request,timeout=timeout) as response:return response.read() if binary else json.load(response)
none=lambda *_:{'included':False,'reason':'not_configured'}
${body}`;
    const child=spawn('python3',['-c',script],{env:{...process.env,TRANSFER_ROOT:root,TRANSFER_TOKEN:token},stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    if(code)throw Error(stderr.trim().split('\n').at(-1));
    return JSON.parse(stdout);
  };
  const send=(at:number,name:string)=>tool(at,`print(json.dumps(export_all(root/'state${at}',root/'${name}',API(),honcho_export=none)))`);
  const take=(at:number,name:string,into:string)=>tool(at,`print(json.dumps(import_all(root/'${name}',root/'${into}',API())))`);
  /** A pin that Telegram sent installation `at` a minute ago, with the whole message in it, after all it has. */
  const pin=async(at:number,id:number,message:Record<string,unknown>)=>{
    const {s,admin}=made[at]!,where={id:Number(chat),type:'supergroup'},from={id:300,is_bot:false,first_name:'Someone'};
    const payload={update_id:5000+id,message:{message_id:id,date:1_900_000_000,chat:where,from,pinned_message:{date:1,chat:where,from,...message}}};
    const saved=(await s.capture.capture({version:1,key:'other:'+id,origin:'live',kind:'telegram_update',bot_id:'other',scope:chat,source_id:String(id),revision:'1',occurred_at:'1900000000',text:null,payload} as Envelope)).source.reference;
    await admin.archive.query("UPDATE events SET received_at=now()-interval '1 minute'");return saved;
  };
  return {root,chat,made,tool,send,take,pin,close:async()=>{for(const end of closing)await end();await rm(root,{recursive:true,force:true});}};
}

/** One chat of installation `at`, with the marked message, others that carry it, and what was made of them all. */
async function chat(f:Awaited<ReturnType<typeof installations>>,at:number) {
  const {s,stores}=f.made[at]!,chat=f.chat,key='bot',where={id:Number(chat),type:'supergroup'},detect=async()=>[],saved=new Map<string,Envelope>();let update=1000;
  const save=async(value:Envelope)=>{const captured=(await s.capture.capture(value)).source;saved.set(captured.reference.id,value);await s.guards.prepare(captured.reference,'fixture',detect);return captured;};
  const say=async(id:number,text:string,extra:Record<string,unknown>={})=>{
    const u=++update,at=1_800_000_000+id*60,message={message_id:id,date:at,chat:where,from:{id:200+id,is_bot:false,first_name:'Person '+id},text,...extra};
    return save({version:1,key:key+':'+u,origin:'live',kind:'telegram_update',bot_id:key,scope:chat,source_id:String(id),revision:String(u),occurred_at:String(at),text,payload:{update_id:u,message}} as Envelope);
  };
  const scope={kind:'conversation' as const,id:chat};
  const learn=async(source:SourceReference,subject:string,text:string)=>{
    const binding=await s.guards.state(),context=await s.contexts.prepare(source,binding,{earlier:true});
    const value:Interpretation={kind:'convention',subject,text,scope,uncertainty:'explicit',evidence:[source],conflicts:[]},id=digest(canonical([scope,subject]));
    await s.learned.publishAutomatic(id,value,null,subject,context.dependencies,binding,'fixture',detect);return id;
  };
  const claim=async(predicate:string,content:string,source:SourceReference)=>(await s.entities.publishClaim({subject_id:(await s.entities.ensureParticipant(source))!.id,predicate,content,
    attribution:'direct',uncertainty:'explicit',evidence:[source]},await s.guards.state(),predicate)).id;
  const marked=await say(1,WORDS,{document:{file_id:'codes',file_unique_id:'codes-u',file_name:'spare-codes.txt',mime_type:'text/plain'}});
  const carried={message_id:1,date:1_800_000_060,chat:where,from:{id:201,first_name:'Person 1'},text:WORDS},reply=(await say(2,'agreed',{reply_to_message:carried})).reference;
  const beside=(await say(3,'The launch is on Friday.')).reference;
  // Nocheh's own answer to it, with what Telegram said back when it was sent.
  const sent={message_id:4,date:1_800_000_240,chat:where,from:{id:9,is_bot:true,first_name:'Nocheh'},text:'Noted.',reply_to_message:carried};
  const answer=(await save({version:1,key:key+':sent:4',origin:'live',kind:'telegram_delivered_message',bot_id:key,scope:chat,source_id:'4',revision:'1',occurred_at:'1800000240',text:'Noted.',
    payload:{result:sent},wire_base64:Buffer.from(JSON.stringify({ok:true,result:sent})).toString('base64')} as Envelope)).reference;
  const file=await s.attachments.commit(marked.artifact_ids[0]!,Buffer.from(FILE));
  const read=await s.derived.record({operation_id:'read',source:marked.reference,file,kind:'extracted_text',content:Buffer.from(FILE),producer:'fixture',producer_version:'1',configuration:{}});
  await s.guards.prepare(read,'fixture',detect);await s.selections.activate(read,null,'read:first');
  const summary=await s.derived.record({operation_id:'summary',source:marked.reference,kind:'memory_context',content:Buffer.from('They said: '+WORDS),producer:'fixture',producer_version:'1',configuration:{}});
  const result=await s.derived.record({operation_id:'result',source:beside,kind:'memory_result',content:Buffer.from('nothing new'),producer:'fixture',producer_version:'1',configuration:{},parents:[summary]});
  const facts={resting:await learn(marked.reference,'Vault password rotation','The vault password rotates every Friday evening.'),launch:await learn(beside,'Launch day','The launch is on Friday.')};
  const claims={vault:await claim('keeps the vault password','Keeps: '+WORDS,marked.reference),launch:await claim('leads the launch','Leads the launch on Friday',beside)};
  await stores.control.query(`INSERT INTO memory_entity_suggestions(id,kind,name,source_reference,reason,status) VALUES($1,'person','Vault keeper',$2,$3,'confirmed')`,[digest('card'),JSON.stringify(marked.reference),WORDS]);
  /** Marked as the Telegram service would mark it, a while ago. */
  const mark=async(source:SourceReference)=>{
    await s.retirements.set(owner,source.id,{retired:true,expected_revision:0,operation_id:'mark:'+source.id});
    await stores.control.query("UPDATE source_retirements SET decision_authority='off_record',updated_at=now()-interval '1 hour' WHERE event_id=$1",[source.id]);
  };
  return {marked:marked.reference,reply,beside,answer,result,facts,claims,say,mark,saved};
}

test('after a removal the portable export works, holds nothing of the message, and another installation takes it whole (ADR-0531)',fixture,async()=>{
  const f=await installations(3),[from,to,third]=f.made as [Installation,Installation,Installation];
  const words=[SECRET,'osprey-8812','rotates every Friday','heron-2290','spare-codes.txt','keeps the vault password'];
  const count=async(at:Installation,sql:string,args:unknown[]=[])=>(await at.stores.derived.query(sql,args)).rowCount;
  try {
    const c=await chat(f,0),profile='nocheh-'+'a'.repeat(24);
    // An import's record with the export file it kept, which has everyone's messages in it, and what was read from that file.
    const kept=(await from.s.imports.record(owner,{event:{version:1,key:'bot:import',origin:'import',bot_id:'desktop-export',kind:'import_manifest',scope:'import:x',source_id:'x',revision:'1',occurred_at:null,text:null,
      payload:{messages:2}},artifacts:[{source_ref:'original-export',kind:'telegram_export',metadata:{}}],derived:[]}) as any).reference as SourceReference;
    const file=await from.s.attachments.commit(digest(kept.id+':original-export'),Buffer.from(JSON.stringify({messages:[WORDS,'gull']})));
    const reading=await from.s.derived.record({operation_id:'export:read',source:kept,file,kind:'extracted_text',content:Buffer.from('gull'),producer:'fixture',producer_version:'1',configuration:{}});
    const lonely=(await c.say(5,LONELY)).reference;
    // The chat's own Hermes history and notes, last checked before the removal.
    await f.tool(0,`from services.hermes.test_retired_history import SCHEMA,marker
home=root/'state0/hermes/profiles/${profile}';(home/'memories').mkdir(parents=True)
(home/'.memory.lock').touch();(home/'memories/MEMORY.md').write_text('Launch is on Friday.\\n§\\n${WORDS} nocheh:event:${c.marked.id}')
db=sqlite3.connect(home/'state.db');db.executescript(SCHEMA);db.execute("INSERT INTO sessions VALUES('chat','${WORDS}','llm')")
for role,text in (('user','${WORDS}'+marker('${c.marked.id}')),('assistant','Noted: ${WORDS}'),('user','When is the launch?'+marker('${c.beside.id}')),('assistant','On Friday.')):
 db.execute('INSERT INTO messages(session_id,role,content,timestamp) VALUES(?,?,?,1)',('chat',role,text))
db.commit();db.close();print('{}')`);
    await f.send(0,'before');assert.deepEqual(await found(join(f.root,'before'),words),[...words].sort(),'every place is looked into');

    // Not while the message is still being removed: no package, and no folder of one.
    await c.mark(lonely);await c.mark(c.marked);await assert.rejects(f.send(0,'early'),/removal_in_progress/);await assert.rejects(access(join(f.root,'early')));
    assert.equal(await from.purge.run(),2);
    const manifest=await f.send(0,'after');
    assert.deepEqual(await found(join(f.root,'after'),words),[]);
    assert.equal(manifest.archive.events,4);assert.deepEqual(manifest.archive.chat_export_files_left_out,[file.id]);assert.ok(manifest.derivatives.left_out>5);
    // What is live stays as it was: only copies are brought current.
    assert.ok((await readFile(join(f.root,'state0/hermes/profiles',profile,'memories/MEMORY.md'),'utf8')).includes(SECRET));
    const notes=await readFile(join(f.root,'after/native',profile,'memories/MEMORY.md'),'utf8');assert.equal(notes,'Launch is on Friday.');

    // Another installation takes the package whole: the messages that carried it, what was learned beside it, and the person.
    assert.equal(await to.purge.run(),0);
    const taken=await f.take(1,'after','taken');assert.equal(taken.complete,true);assert.equal(taken.sources.imported,4);
    assert.equal(await count(to,'SELECT 1 FROM derived_artifacts WHERE id=$1',[reading.id]),0);
    for(const source of [c.reply,c.beside,c.answer])assert.deepEqual(await to.s.sourcePortability.record(owner,source.id),await from.s.sourcePortability.record(owner,source.id));
    assert.equal((await to.s.sourcePortability.record(owner,c.reply.id)).cut,true);
    assert.equal(await count(to,'SELECT 1 FROM learned_entries WHERE id=$1',[c.facts.launch]),1);assert.equal(await count(to,'SELECT 1 FROM learned_entries WHERE id=$1',[c.facts.resting]),0);
    assert.deepEqual((await to.stores.derived.query('SELECT id FROM entity_claims')).rows.map(row=>row.id),[c.claims.launch]);
    assert.equal(await count(to,'SELECT 1 FROM derived_artifacts WHERE id=$1',[c.result.id]),0,'what was made from an emptied record stays behind');
    const people=async(at:Installation)=>(await at.stores.control.query('SELECT e.id,e.name,b.source_object_id FROM memory_entities e JOIN memory_entity_bindings b ON b.entity_id=e.id ORDER BY b.id')).rows;
    assert.ok((await people(from)).some(row=>row.name==='Person 1'));assert.deepEqual(await people(to),await people(from),'a person whose only message was removed is still that person');
    assert.equal((await to.stores.control.query('SELECT 1 FROM memory_entity_suggestions')).rowCount,0);
    // It knows what was removed, so an older export or a new import of the chat does not bring the message back.
    assert.ok((await f.tool(1,'print(json.dumps(sorted(removed_messages(API()))))')).includes(c.marked.id));
    assert.equal((await f.take(1,'after','taken')).bundle,taken.bundle,'the same package again changes nothing');
    await assert.rejects(f.take(1,'before','old'),/portable_package_holds_removed/);await assert.rejects(access(join(f.root,'old')));
    assert.deepEqual(await f.tool(1,"print(json.dumps(import_archive(API(),root/'before/archive')))"),{imported:4,left_out:2,telegram_replies:0});
    // Nobody had answered one of them. Pinned on the new installation, before its own first look, it is cut there as well.
    const pin=await f.pin(1,9,{message_id:5,text:LONELY});assert.equal(await to.purge.run(),2);assert.equal(await to.purge.run(),0);
    assert.ok(!JSON.stringify(await to.s.sourcePortability.record(owner,pin.id)).includes('osprey'));
    assert.equal((await to.stores.archive.query('SELECT 1 FROM events')).rowCount,5);

    // And its own export goes on to a third one.
    await f.send(1,'onward');assert.deepEqual(await found(join(f.root,'onward'),words),[]);
    assert.equal((await f.take(2,'onward','onward-taken')).sources.imported,5);assert.equal((await third.stores.archive.query('SELECT 1 FROM events')).rowCount,5);
  }finally{await f.close();}
});

test('a message removed after a first package was taken goes from the other installation too, and a newer package is taken there (ADR-0531)',fixture,async()=>{
  const f=await installations(3),[from,to,third]=f.made as [Installation,Installation,Installation];
  try {
    const c=await chat(f,0);await to.purge.run();
    await f.send(0,'first');assert.equal((await f.take(1,'first','first-taken')).sources.imported,4);
    await c.mark(c.marked);assert.equal(await from.purge.run(),1);await f.send(0,'second');
    // It still has the message, so what was made without it waits until the message is gone there.
    await assert.rejects(f.take(1,'second','second-taken'),/removal_in_progress/);assert.equal((await removals(to.stores)).held,true);
    assert.equal(await to.purge.run(),1);assert.equal((await removals(to.stores)).held,false);
    assert.equal((await f.take(1,'second','second-taken')).complete,true);
    assert.deepEqual(await to.s.sourcePortability.record(owner,c.reply.id),await from.s.sourcePortability.record(owner,c.reply.id));
    // The first package's copies of records that say something else now do not go on with the export of what they are.
    await f.send(1,'onward');assert.deepEqual(await found(join(f.root,'onward'),[SECRET,'heron-2290']),[]);
    const facts=(await readFile(join(f.root,'onward/derivatives/records.ndjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(record=>record.type==='learned_versions');
    assert.equal(new Set(facts.map(record=>record.key)).size,facts.length);assert.ok(facts.length);
    assert.equal((await f.take(2,'onward','onward-taken')).complete,true);
    assert.equal((await third.stores.derived.query('SELECT 1 FROM learned_entries WHERE id=$1',[c.facts.launch])).rowCount,1);
  }finally{await f.close();}
});

test('an export waits for a removal that is asked for, back or carried again, and for memory that still forgets (ADR-0531)',fixture,async()=>{
  const f=await installations(1),[at]=f.made as [Installation],{s,stores,purge}=at;
  const state=async()=>{const {waiting,memory_waiting:memory}=await removals(stores);return {waiting,memory};};
  try {
    await s.memory.attachByDefault();
    assert.deepEqual(await removals(stores),{removed:false,waiting:false,held:false,memory_waiting:false,revision:'0::0',events:[]});
    const c=await chat(f,0);assert.equal((await removals(stores)).removed,false);
    await c.mark(c.marked);assert.deepEqual(await state(),{waiting:true,memory:false});
    assert.equal(await purge.run(),1);assert.deepEqual(await state(),{waiting:false,memory:false});
    const first=await removals(stores);assert.deepEqual([first.removed,first.events],[true,[c.marked.id]]);

    // A later reply carries the whole message again until the next round finds it.
    const later=await c.say(8,'look',{reply_to_message:{message_id:1,date:1,chat:{id:Number(f.chat),type:'supergroup'},text:WORDS}});
    assert.deepEqual(await state(),{waiting:true,memory:false});
    await at.admin.archive.query("UPDATE events SET received_at=now()-interval '1 minute' WHERE id=$1",[later.reference.id]);
    assert.equal(await purge.run(),1);assert.deepEqual(await state(),{waiting:false,memory:false});
    assert.notEqual((await removals(stores)).revision,first.revision);

    // The message back under the id it had is left out as it is; under another id it is still to be removed.
    const back=async(key:string)=>s.capture.capture({...c.saved.get(c.marked.id)!,key});
    assert.equal((await back('bot:1001')).source.reference.id,c.marked.id);assert.deepEqual(await state(),{waiting:false,memory:false});
    await f.tool(0,"print(json.dumps(export_archive(API(),root/'back',True)))");
    assert.deepEqual((await readFile(join(f.root,'back/events.ndjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line).id),[c.reply.id,c.beside.id,c.answer.id,later.reference.id].sort());
    assert.deepEqual(await found(join(f.root,'back'),[SECRET]),[]);
    await back('bot:other');assert.deepEqual(await state(),{waiting:true,memory:false});
    assert.equal(await purge.run(),1);assert.deepEqual(await state(),{waiting:false,memory:false});

    // Memory forgets in its own time.
    const workspace=(await s.memory.queueSource(c.beside))[0]!.workspace;
    const receipt=(await stores.control.query('SELECT id,session_id,session_key FROM memory_ingestion_receipts LIMIT 1')).rows[0];
    assert.deepEqual(await state(),{waiting:false,memory:false});
    const change=(source:string)=>stores.control.query("UPDATE memory_ingestion_receipts SET source_reference=jsonb_set(source_reference,'{id}',to_jsonb($1::text))",[source]);
    await change(c.marked.id);assert.deepEqual(await state(),{waiting:false,memory:true});
    await stores.control.query('UPDATE memory_ingestion_receipts SET retired_at=now()');assert.deepEqual(await state(),{waiting:false,memory:false});
    await stores.control.query('INSERT INTO memory_session_deletions(session_id,workspace,session_key) VALUES($1,$2,$3)',[receipt.session_id,workspace,receipt.session_key]);
    assert.deepEqual(await state(),{waiting:false,memory:true});
    await change(c.beside.id);assert.deepEqual(await state(),{waiting:false,memory:false});
    await stores.control.query('INSERT INTO memory_write_deletions(receipt_id,workspace,session_id,session_key,removed) VALUES($1,$2,$3,$4,true)',[receipt.id,workspace,receipt.session_id,receipt.session_key]);
    assert.deepEqual(await state(),{waiting:false,memory:true});
    await assert.rejects(f.send(0,'forgetting'),/memory_still_forgetting/);await assert.rejects(access(join(f.root,'forgetting')));
  }finally{await f.close();}
});
