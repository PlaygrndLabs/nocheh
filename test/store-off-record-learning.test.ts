import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import type {Interpretation} from '../src/interpretations.js';
import type {SourceReference} from '../src/stores/archive.js';
import {connectAdminStores,connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {OffRecordPurge} from '../src/stores/off-record-purge.js';
import {advanceReactionEpoch} from '../src/stores/reaction-state.js';
import {storageWorkflowOperations} from '../src/stores/workflow-operations.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {fixtureServices} from './fixture-agent.js';

const fixture={skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000};
const SECRET='kestrel-4471',WORDS=`The staging vault password is ${SECRET} and it rotates every Friday evening`;

/** An installation with a chat, and the removal worker beside it. */
async function installation(name:string,engine:(path:string)=>unknown=()=>({})) {
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const root=await mkdtemp(join(tmpdir(),'nocheh-off-record-learning-')),stores=connectStores(config,passwords),admin=connectAdminStores(config);
  const key=name+':'+Date.now(),chat='-100'+Date.now(),where={id:Number(chat),type:'supergroup'},owner:Reader={admin:true,scope:null};
  const checking={wait:async()=>{}}; // What a test lets happen while the secret check reads.
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[chat]}),
    runtime:async()=>{await checking.wait();return {literals:[]};},memoryEngine:honchoEngine(async path=>engine(path))});
  const detect=async(text:string)=>text.includes(SECRET)?[SECRET]:[];
  let update=Date.now()%1000000000;const saved=new Map<string,Envelope>();
  const save=async(value:Envelope)=>{const source=(await s.capture.capture(value)).source.reference;saved.set(source.id,value);return source;};
  const say=async(id:number,text:string,at:number,extra:Record<string,unknown>={})=>{
    const u=++update,message={message_id:id,date:1_800_000_000+at*60,chat:where,from:{id:200+id,is_bot:false,first_name:'Person '+id},text,...extra};
    const source=await save({version:1,key:key+':'+u,origin:'live',kind:'telegram_update',bot_id:key,scope:chat,source_id:String(id),revision:String(u),
      occurred_at:String(1_800_000_000+at*60),text,payload:{update_id:u,['edit_date' in extra?'edited_message':'message']:message}} as Envelope);
    await s.guards.prepare(source,'fixture',detect);return source;
  };
  /** Marked as the Telegram service would mark it, a while ago. */
  const mark=async(source:SourceReference)=>{
    await s.retirements.set(owner,source.id,{retired:true,expected_revision:0,operation_id:key+':'+source.id});
    return (await stores.control.query(`UPDATE source_retirements SET decision_authority='off_record',updated_at=now()-interval '1 hour' WHERE event_id=$1 RETURNING object_id`,[source.id])).rows[0].object_id as string;
  };
  /** Saved again as it was, as a replayed journal does. */
  const again=async(source:SourceReference)=>(await save(saved.get(source.id)!)).id;
  const reader=async(source:SourceReference):Promise<Reader>=>{const binding=await s.guards.state();
    return {admin:false,scope:chat,space:chat,turnEvent:source.id,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};};
  const close=async()=>{await s.prepared.settled();await admin.close();await stores.close();await rm(root,{recursive:true,force:true});};
  await s.guards.reconcile();await s.guards.setMode('off');await s.guards.setMode('on');
  return {s,stores,admin,root,chat,where,key,owner,detect,checking,say,mark,again,reader,close,purge:new OffRecordPurge(admin,root)};
}

test('a removal takes what was learned from the message, and leaves what was learned beside it readable and the chat still learning (ADR-0456)',fixture,async()=>{
  const f=await installation('learned'),{s,stores,chat,detect,say,key}=f,scope={kind:'conversation' as const,id:chat};
  // A Fact learned from `source` with the messages before it as context, as learning reads them.
  const learn=async(source:SourceReference,subject:string,text:string,options:{quote?:string;evidence?:SourceReference[]}={})=>{
    const binding=await s.guards.state(),context=await s.contexts.prepare(source,binding,{earlier:true});
    const value:Interpretation={kind:'convention',subject,text,scope,uncertainty:'explicit',evidence:options.evidence??[source],conflicts:[],
      ...options.quote?{quote:{source_id:source.id,text:options.quote}}:{}};
    const id=digest(canonical([key,scope,subject]));
    await s.learned.publishAutomatic(id,value,null,key+':'+subject+':'+source.id,context.dependencies,binding,'fixture',detect);return id;
  };
  const read=async(id:string)=>s.learned.read(f.owner,id,await s.guards.state(),async()=>true);
  const names=async(id:string,source:SourceReference)=>(await stores.derived.query(`SELECT v.dependencies::text AS all FROM learned_versions v JOIN learned_entries e ON e.id=v.entry_id AND e.active_revision=v.revision WHERE e.id=$1`,[id])).rows[0].all.includes(source.id);
  try {
    assert.equal((await s.memory.attachByDefault()).connection.attached,true);
    const marked=await say(1,WORDS,0),carried={message_id:1,date:1_800_000_000,chat:f.where,from:{id:201,first_name:'Person 1'},text:WORDS};
    const beside=await say(2,'The launch is on Friday.',5);
    const agreed=await say(3,'agreed',7,{reply_to_message:carried});
    const review=await say(4,'The review is on Monday.',9);
    const quoting=await say(5,'see this',11,{reply_to_message:carried,quote:{text:WORDS,position:0}});
    const same=await say(6,WORDS,120);

    const resting=await learn(marked,'Vault password rotation','The vault password rotates every Friday evening.',{quote:'it rotates every Friday evening'});
    const both=await learn(beside,'Rotation and launch','Both happen on Friday.',{evidence:[beside,marked]});
    const launch=await learn(beside,'Launch day','The launch is on Friday.'),corrected=await learn(beside,'Lunch time','Lunch is at noon.');
    await s.learned.correct(f.owner,corrected,{expected_revision:1,operation_id:key+':correct',text:'Lunch is at half past twelve.',retired:false},detect);
    const monday=await learn(review,'Review day','The review is on Monday.');
    const quoted=await learn(quoting,'What was passed on','It says that the password rotates weekly.'),own=await learn(quoting,'Passing on','They pass things on.');
    await s.learned.correct(f.owner,own,{expected_revision:1,operation_id:key+':own',text:'They pass news on.',retired:false},detect);
    const echoed=await learn(agreed,'What they agreed to','They agreed: '+WORDS);
    const restated=await learn(same,'Vault password',WORDS);
    assert.ok(await names(launch,marked)&&await names(monday,agreed),'a Fact names every message it was read beside');
    const subject=(await s.entities.ensureParticipant(marked))!.id;
    const claim=async(predicate:string,source:SourceReference)=>(await s.entities.publishClaim({subject_id:subject,predicate,content:'Keeps: '+WORDS,attribution:'direct',uncertainty:'explicit',evidence:[source]},await s.guards.state(),key+':'+predicate)).id;
    const claims=[await claim('keeps the vault password',marked),await claim('repeats the vault password',same)];

    // Memory holds each message, the marked one first.
    const workspace=(await s.memory.queueSource(marked))[0]!.workspace;
    for(const source of [beside,agreed,review,quoting,same])await s.memory.queueSource(source);
    await stores.control.query("UPDATE memory_ingestion_receipts SET state='done',remote_id=id");
    const job=(await s.learning.request(marked,workspace,chat))!;

    const object=await f.mark(marked);
    // A turn of the same chat between the hide and the removal, which reads the other message with the same words.
    const turn=await f.reader(same),before=await s.prepared.prepare(turn,{text:WORDS},detect);
    await s.prepared.settled();assert.equal(await f.purge.run(),1);

    // What rests on it is gone with its words.
    for(const id of [resting,both,quoted,echoed])await assert.rejects(read(id),{code:'learned_memory_not_found'});
    const row=async(id:string)=>(await stores.derived.query(`SELECT e.subject,v.retired,length(d.content)::int AS size,d.provenance->'learning' AS learning FROM learned_entries e
      JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision JOIN derived_artifacts d ON d.id=v.derived_id WHERE e.id=$1`,[id])).rows[0];
    const gone=await row(resting);
    assert.deepEqual([gone.subject,gone.retired,gone.size,gone.learning.subject,gone.learning.quote],['',true,0,'',undefined],'its words, quote and subject');
    assert.deepEqual((await stores.derived.query(`SELECT c.predicate,v.retired,v.content='' AS empty FROM entity_claims c JOIN entity_claim_versions v ON v.claim_id=c.id WHERE c.id=ANY($1::text[]) ORDER BY c.predicate`,[claims])).rows,
      [{predicate:'',retired:true,empty:true},{predicate:'repeats the vault password',retired:false,empty:false}]);
    // What was only read beside it, or beside a message that carries it, still says what it said.
    assert.equal((await read(launch)).text,'The launch is on Friday.');assert.equal((await read(corrected)).text,'Lunch is at half past twelve.');
    assert.equal((await read(monday)).text,'The review is on Monday.');assert.equal((await read(own)).text,'They pass news on.');
    assert.ok(String((await read(restated)).text).includes('rotates every Friday evening'),'a Fact of a message that says the same words itself stays');
    assert.equal(await names(launch,marked),false);

    // The chat goes on learning, and another message may bring the same subject again.
    const next=await say(7,'The vault password rotates every Friday evening, says the handbook.',14);
    assert.ok((await s.contexts.prepare(next,await s.guards.state(),{earlier:true})).dependencies.length>1);
    await s.learned.publishAutomatic(resting,{kind:'convention',subject:'Vault password rotation',text:'It rotates every Friday evening.',scope,uncertainty:'explicit',evidence:[next],conflicts:[]},1,key+':again',
      (await s.contexts.prepare(next,await s.guards.state())).dependencies,await s.guards.state(),'fixture',detect);
    assert.equal((await read(resting)).subject,'Vault password rotation');

    // Memory: a sweep rebuilds nothing but what the hide and the lost quote ask for, and the space starts at another message.
    const valid=(await stores.control.query("SELECT source_reference->>'id' AS id,dependencies FROM memory_ingestion_receipts WHERE retired_at IS NULL")).rows;
    for(const receipt of valid.filter(item=>![marked.id,quoting.id].includes(item.id)))await s.learned.validateDependencies(receipt.dependencies,await s.guards.state());
    assert.notEqual((await stores.control.query('SELECT root_reference FROM memory_generations WHERE id=$1',[workspace])).rows[0].root_reference.id,marked.id);
    const work=storageWorkflowOperations(s,async()=>{throw Error('no_runtime_call_expected');}),authority={owner:'inngest' as const,epoch:1};
    assert.equal((await work.memory_review!('interpret:'+job,authority)).state,'skipped','a question still waiting about it ends');

    // The same turn's text is checked anew instead of waiting for a copy that is gone.
    assert.deepEqual(await s.prepared.prepare(await f.reader(same),{text:WORDS},detect),before);
    // No saved copy holds the words but those of the messages that say them themselves.
    const holding=(await stores.derived.query(`SELECT kind,event_id FROM derived_artifacts WHERE position(convert_to('rotates every Friday evening','UTF8') IN content)>0
      OR provenance::text LIKE '%rotates every Friday evening%'`)).rows;
    assert.deepEqual([...new Set(holding.map(item=>item.event_id))].sort(),[same.id,next.id].sort());
    assert.equal((await stores.control.query('SELECT reach FROM off_record_purges WHERE object_id=$1',[object])).rows[0].reach,2);
  }finally{await f.close();}
});

test('a removal finds copies the secret check masked, an earlier installation\'s records and the control database\'s texts, spares schedules and other files, and is done again when it reached less',fixture,async()=>{
  const f=await installation('reach'),{s,stores,chat,detect,say,key}=f;
  const record=async(name:string,event:string|null,kind:string,text:string,options:{file?:string;provenance?:unknown}={})=>{const id=digest(key+name);await stores.derived.query(`INSERT INTO derived_artifacts(id,event_id,artifact_id,kind,content,content_hash,provenance,
    source_revision,input_hash,producer,producer_version,configuration_hash,operation_id,search_text,operation_reference) VALUES($1,$2,$3,$4,$5,$6,$7,'0',$6,'fixture','1',$6,$8,$9,$10)`,
    [id,event,options.file??null,kind,Buffer.from(text),digest(text),JSON.stringify(options.provenance??{}),key+name,text,
      event?null:JSON.stringify({store:'control',kind:'operation',id,generation:'fixture',input_hash:id})]);return id;};
  const size=async(id:string)=>(await stores.derived.query('SELECT length(content)::int AS n FROM derived_artifacts WHERE id=$1',[id])).rows[0].n as number;
  try {
    await mkdir(join(f.root,'files'),{recursive:true});
    const photo=Buffer.from('synthetic photo '+key),hash=digest(photo);
    const marked=await say(1,WORDS,0,{photo:[{file_id:'photo-'+key,file_unique_id:'photo-u-'+key,width:1,height:1}]});
    await stores.archive.query('UPDATE artifacts SET file_hash=$2,byte_size=$3 WHERE event_id=$1',[marked.id,hash,photo.length]);
    const other=await say(2,'here is the whole file',2,{reply_to_message:{message_id:1,date:1,chat:f.where,text:WORDS}});
    const masked=WORDS.replace(SECRET,'***');
    const context=await record(':masked',other.id,'runtime_context',masked),found=await record(':found',other.id,'guard_result',JSON.stringify([SECRET]),{provenance:{parents:[{id:context}]}});
    const named=await record(':named',other.id,'runtime_context','names it',{provenance:{sources:[marked.id]}});
    const schedule=await record(':schedule',null,'scheduled_prompt','Every morning: '+WORDS),file=await record(':file',other.id,'extracted_text','Page one. '+WORDS,{file:digest(key+':file')});
    await stores.derived.query("INSERT INTO runtime_prepared_values(id,audience,generation,epoch,content) VALUES($1,$2,$4,1,$3)",[digest(key+':value'),chat,Buffer.from(masked),randomUUID()]);
    const kept=async(type:string,name:string,value:Record<string,unknown>)=>{const content=Buffer.from(canonical({format:'nocheh-derivative-record-v1',type,key:name,value,sha256:'x'}));
      await stores.derived.query('INSERT INTO portable_records(id,record_type,record_key,content,content_hash) VALUES($1,$2,$3,$4,$1)',[digest(content),type,name,content]);};
    await kept('guard_sources','events:'+marked.id,{id:'events:'+marked.id,input:Buffer.from(WORDS).toString('base64')});
    await kept('derived_artifacts',digest('elsewhere'),{id:digest('elsewhere'),content:Buffer.from('said '+WORDS).toString('base64')});
    await kept('derived_artifacts',digest('unrelated'),{id:digest('unrelated'),content:Buffer.from('nothing of it').toString('base64')});
    await kept('entity_claim_versions','claim',{operation_id:'claim',content:'not base64: ~~'});

    // Beside its id in the control database.
    await stores.control.query('INSERT INTO task_reads(event_id,state,answer) VALUES($1,\'done\',$2) ON CONFLICT(event_id) DO UPDATE SET state=EXCLUDED.state,answer=EXCLUDED.answer',[other.id,JSON.stringify({changes:[],aliases:{tasks:{},suggested:{s1:{event:marked.id,index:0,title:WORDS},s2:{event:other.id,index:0,title:'Its own'}}}})]);
    const card=async(name:string,source:SourceReference,into:string|null=null,status='pending')=>{const id=digest(key+name);await stores.control.query(`INSERT INTO memory_entity_suggestions(id,kind,name,source_reference,reason,merged_into,status) VALUES($1,'person',$2,$3,$4,$5,$6)`,
      [id,name,JSON.stringify(source),WORDS,into,status]);return id;};
    const waiting=await card('Waiting',marked),folded=await card('Folded',other,waiting),answered=await card('Answered',marked,null,'confirmed');
    const request=async(name:string,state:string)=>{const id=digest(key+name);await stores.control.query(`INSERT INTO owner_task_requests(id,action,operation_id,body,project_id,joining,chats,preview,source_reference,fingerprint,state) VALUES($1,'add',$2,$3,'p',false,'{}',$3,$4,$1,$5)`,
      [id,name,JSON.stringify({title:WORDS}),JSON.stringify(marked),state]);return id;};
    const rejected=await request('rejected','rejected'),done=await request('done','done');
    await stores.control.query(`INSERT INTO owner_member_asks(id,owner_event,question,expires_at,state,error_code) VALUES($1,$2,$3,now(),'failed','fixture')`,[digest(key).slice(0,32),marked.id,WORDS]);

    // The photo cannot be deleted at first: the removal fails, and the next round finishes it.
    const object=await f.mark(marked),log=console.error;
    await rm(join(f.root,'files',hash),{force:true});await mkdir(join(f.root,'files',hash));await writeFile(join(f.root,'files',hash,'x'),'');
    console.error=()=>{};
    try{assert.equal(await f.purge.run(),0);}finally{console.error=log;}
    await rm(join(f.root,'files',hash),{recursive:true});await writeFile(join(f.root,'files',hash),photo);
    assert.equal(await f.purge.run(),1);assert.deepEqual(await readdir(join(f.root,'files')),[]);
    assert.equal((await stores.archive.query('SELECT 1 FROM events WHERE id=$1',[marked.id])).rowCount,0);

    assert.deepEqual([await size(context),await size(found),await size(named)],[0,0,0],'a masked copy, what was found in it, and one that only names the message');
    assert.ok(await size(schedule)>0&&await size(file)>0,'a schedule and another message\'s file keep their words');
    assert.equal((await stores.derived.query('SELECT 1 FROM runtime_prepared_values WHERE id=$1',[digest(key+':value')])).rowCount,0);
    assert.deepEqual((await stores.derived.query('SELECT record_key FROM portable_records ORDER BY record_key')).rows.map(row=>row.record_key).sort(),[digest('unrelated'),'claim'].sort());
    assert.deepEqual((await stores.control.query('SELECT answer FROM task_reads WHERE event_id=$1',[other.id])).rows[0].answer.aliases.suggested,{s2:{event:other.id,index:0,title:'Its own'}});
    const cards=new Map((await stores.control.query('SELECT id,reason,merged_into FROM memory_entity_suggestions WHERE id=ANY($1::text[])',[[waiting,folded,answered]])).rows.map(row=>[row.id,row]));
    assert.deepEqual([cards.has(waiting),cards.get(folded)!.merged_into,cards.get(folded)!.reason,cards.get(answered)!.reason],[false,null,WORDS,'']);
    assert.deepEqual((await stores.control.query('SELECT id FROM owner_task_requests WHERE id=ANY($1::text[])',[[rejected,done]])).rows.map(row=>row.id),[done]);
    assert.equal((await stores.control.query('SELECT question FROM owner_member_asks WHERE owner_event=$1',[marked.id])).rows[0].question,'[removed]');

    // A replayed send journal saves a removed message again as it was. It goes again, and no cached copy is made anew for it.
    const stamp=async()=>(await stores.control.query('SELECT purged_at::text AS at,events FROM off_record_purges WHERE object_id=$1',[object])).rows[0],first=await stamp();
    const copied=await record(':again',marked.id,'runtime_context',WORDS);
    assert.equal(await f.again(marked),marked.id);
    assert.equal(await f.purge.run(),1);assert.equal(await size(copied),0);assert.deepEqual(await stamp(),first);
    assert.equal((await stores.archive.query('SELECT 1 FROM events WHERE id=$1',[marked.id])).rowCount,0);

    // The owner's Undo wins until the removal of a message starts, also in the round that found it hidden, and never after.
    const undone=await say(3,'A plan the owner wants to keep',40),undo={retired:false,expected_revision:1};
    const kept_object=await f.mark(undone);await s.retirements.set(f.owner,undone.id,{...undo,operation_id:key+':undo'});
    assert.equal(await f.purge.purge(kept_object),false);assert.equal((await stores.archive.query('SELECT 1 FROM events WHERE id=$1',[undone.id])).rowCount,1);
    const late=await say(4,'A plan whose removal has started',41),late_object=await f.mark(late);
    await stores.control.query('INSERT INTO off_record_purges(object_id,events,files,copies,records,reach) VALUES($1,0,0,0,0,0)',[late_object]);
    await assert.rejects(s.retirements.set(f.owner,late.id,{...undo,operation_id:key+':late'}),{code:'source_not_found'});
    assert.equal(await f.purge.run(),1);

    // A worker that reached less left the words inside another message: that removal is done again, once.
    assert.equal(await f.purge.run(),0);
    await stores.control.query('UPDATE off_record_purges SET reach=1 WHERE object_id=$1',[object]);
    const missed=await say(9,'look',30,{pinned_message:{message_id:8,date:1,chat:f.where,text:'x',reply_to_message:{message_id:1,date:1,chat:f.where,text:WORDS}}});
    assert.equal(await f.purge.run(),1);assert.equal(await f.purge.run(),0);
    const left=(await stores.archive.query('SELECT payload FROM events WHERE id=$1',[missed.id])).rows[0].payload.toString();
    assert.ok(!left.includes('vault')&&left.includes('"text":"look"'));
    assert.ok(!JSON.stringify((await s.guards.read('events:'+missed.id,await s.guards.state())).value).includes('vault'));
    await assert.rejects(s.guards.read('events:'+marked.id,await s.guards.state()),{code:'source_not_found'});
    assert.equal((await s.guards.readMany(['events:'+marked.id],await s.guards.state())).get('events:'+marked.id),null);
    void detect;
  }finally{await f.close();}
});

test('a removal waits for a reply that is reading the message, closes what was asked with its words, and follows a later reply that carries it (ADR-0456)',fixture,async()=>{
  const f=await installation('later',path=>path.endsWith('/status')?{backfill_status:{}}:{content:JSON.stringify({interpretations:[]})}),{s,stores,chat,detect,say,key}=f;
  const carried=(extra:Record<string,unknown>={})=>({reply_to_message:{message_id:1,date:1_800_000_000,chat:f.where,text:WORDS},...extra});
  const payload=async(source:SourceReference)=>(await stores.archive.query('SELECT payload FROM events WHERE id=$1',[source.id])).rows[0].payload.toString() as string;
  /** As if a minute passed since the last message. */
  const later_on=async()=>f.admin.archive.query("UPDATE events SET received_at=received_at-interval '1 minute'");
  try {
    assert.equal((await s.memory.attachByDefault()).connection.attached,true);
    const marked=await say(1,WORDS,0),other=await say(2,'The launch is on Friday.',1),asking=await say(3,'please pass it on',2);
    // A message and a command that wait for the owner, one with the words and one of each without.
    const asked=async(text:string)=>s.telegramActions.request(await f.reader(asking),{destination:'123',text}),command=async(text:string,summary:string)=>s.controlledActions.propose(await f.reader(asking),{kind:'shell',arguments:{command:text},summary});
    const sending=await asked('They wrote: '+WORDS),plain=await asked('The launch is on Friday.');
    const running=await command('echo "'+WORDS+'"','Say it'),harmless=await command('echo launch','Say that '+WORDS);
    assert.deepEqual([sending.state,running.state],['proposed','proposed']);

    // Another message's reply was given the words and is still running.
    const input=digest(key+':input');
    await stores.derived.query(`INSERT INTO derived_artifacts(id,event_id,kind,content,content_hash,provenance,source_revision,input_hash,producer,producer_version,configuration_hash,operation_id,search_text)
      VALUES($1,$2,'runtime_context',$3,$1,'{}','0',$1,'fixture','1',$1,$4,'')`,[input,other.id,Buffer.from('seen: '+WORDS),key+':input']);
    await stores.control.query("INSERT INTO dispatches(event_id,source_reference,input_reference,state,attempts) VALUES($1,$2,$3,'running',1)",[other.id,JSON.stringify(other),JSON.stringify({id:input})]);
    const object=await f.mark(marked);
    // Learning asked for a reply to it, prepared before the removal and run after.
    const agreed=await say(4,'agreed',3,carried({quote:{text:WORDS,position:0}})),workspace=(await s.memory.queueSource(other))[0]!.workspace,job=(await s.learning.request(agreed,workspace,chat))!;
    assert.equal(await f.purge.run(),0);
    assert.equal((await stores.archive.query('SELECT 1 FROM events WHERE id=$1',[marked.id])).rowCount,1);
    assert.equal((await stores.control.query('SELECT 1 FROM off_record_purges WHERE object_id=$1',[object])).rowCount,0,'the owner can still undo it');
    await stores.control.query("UPDATE dispatches SET state='done' WHERE event_id=$1",[other.id]);
    // So does a learning question that is being asked with a quote of it.
    await stores.control.query("UPDATE interpretation_jobs SET state='running',attempts=1 WHERE id=$1",[job]);
    assert.equal(await f.purge.run(),0);
    await stores.control.query("UPDATE interpretation_jobs SET state='pending' WHERE id=$1",[job]);
    assert.equal(await f.purge.run(),1);

    // Nobody can read these to decide any more, so they are closed and not listed; the others wait as before.
    const state=async(table:string,id:string)=>{const row=(await stores.control.query(`SELECT state,error_code FROM ${table} WHERE id=$1`,[id])).rows[0];return [row.state,row.error_code];};
    assert.deepEqual([await state('telegram_action_requests',sending.id),await state('controlled_actions',running.id)],[['cancelled','source_retired'],['rejected','source_retired']]);
    assert.deepEqual((await s.telegramActions.list(f.owner)).map(row=>row.id),[plain.id]);
    assert.deepEqual((await s.controlledActions.list(f.owner)).actions.map(row=>row.id),[harmless.id],'one that lost only its summary is still there');

    await stores.control.query("UPDATE memory_ingestion_receipts SET state='done',remote_id=id WHERE generation=$1",[workspace]);
    await s.learning.run(job,detect,{owner:'inngest',epoch:1});
    assert.equal((await stores.control.query('SELECT state FROM interpretation_jobs WHERE id=$1',[job])).rows[0].state,'done');

    // Telegram puts the whole message into a reply to it, also one sent after the removal.
    const later=await say(5,'about that',200,carried({quote:{text:WORDS,position:0}})),unrelated=await say(6,'and this',201,{reply_to_message:{message_id:2,date:1,chat:f.where,text:'The launch is on Friday.'}});
    await later_on();
    assert.equal(await f.purge.run(),1);
    assert.ok(!(await payload(later)).includes('vault')&&(await payload(later)).includes('about that'));
    assert.ok((await payload(unrelated)).includes('The launch is on Friday.'));
    assert.equal(await f.purge.run(),0,'a reply already cut asks for no other removal');
    // Nor does a removed reply that a journal saved again with the whole message in it: it goes by its ids.
    const own=await say(7,'our answer',202,carried()),stamp=async()=>(await stores.control.query('SELECT purged_at::text AS at FROM off_record_purges WHERE object_id=$1',[object])).rows[0].at;
    await f.mark(own);assert.equal(await f.purge.run(),1);const first=await stamp();
    await f.again(own);await later_on();assert.equal(await f.purge.run(),1);
    assert.deepEqual([await stamp(),(await stores.archive.query('SELECT 1 FROM events WHERE id=$1',[own.id])).rowCount],[first,0]);
  }finally{await f.close();}
});

test('an edited reply whose edit says nothing new once the message it answers is cut out of it stays in memory (ADR-0474)',fixture,async()=>{
  const f=await installation('edited-reply'),{s,stores,say}=f;
  try {
    assert.equal((await s.memory.attachByDefault()).connection.attached,true);
    const answered=(text:string)=>({message_id:2,date:1_800_000_060,chat:f.where,from:{id:202,first_name:'Person 2'},text});
    const first=await say(1,'The launch is on Friday.',0),marked=await say(2,WORDS,1);
    // The reply was edited after the message it answers had changed, so its two revisions differ only in the copy of that one.
    const reply=await say(3,'I will do it on Monday.',2,{reply_to_message:answered('Where is the vault password kept?')});
    const edit=await say(3,'I will do it on Monday.',2,{reply_to_message:answered(WORDS),edit_date:1_800_000_300});
    const revisions=()=>s.access.retirements!.revisions(edit.id);
    const held=async()=>(await stores.control.query("SELECT source_reference->>'id' AS id FROM memory_ingestion_receipts WHERE source_reference->>'id'=ANY($1::text[]) AND retired_at IS NULL",[[reply.id,edit.id]])).rows.map(row=>row.id);
    assert.deepEqual(await revisions(),[reply.id,edit.id]);
    for(const source of [first,marked,reply,edit])await s.memory.queueSource(source);
    await stores.control.query("UPDATE memory_ingestion_receipts SET state='done',remote_id=id");
    assert.deepEqual(await held(),[edit.id],'memory holds the edit alone');

    await f.mark(marked);assert.equal(await f.purge.run(),1);
    assert.deepEqual(await revisions(),[reply.id],'with that copy cut to its ids, the edit changed nothing');
    const binding=await s.guards.state();
    let page=await s.memory.sweep('',binding);while(!page.done)page=await s.memory.sweep(page.after,binding);
    assert.deepEqual(await held(),[],'the edit leaves as an earlier text');

    const asked=(await stores.control.query("SELECT job_id FROM workflow_registry WHERE family='honcho' AND job_id=ANY($1::text[])",[[reply,edit].map(source=>'ingest:'+source.id)])).rows;
    assert.equal(asked.length,1,'the reply is asked for again');
    const work=storageWorkflowOperations(s,async()=>{throw Error('no_runtime_call_expected');}),authority={owner:'inngest' as const,epoch:1};
    await work.honcho!(asked[0].job_id,authority);
    assert.deepEqual(await held(),[reply.id],'and written as it now stands, once');
  }finally{await f.close();}
});

test('a removal finds what was saved of the learning prompts that showed the message before a later one, however short it was or changed there (ADR-0528)',fixture,async()=>{
  const f=await installation('shown'),{s,stores,say,detect}=f;
  const prepared=async(prompt:string)=>{
    const sent=(await s.memory.prepareRequest({workspace,route:'/v1/messages',background:true,payload:{model:'fixture',max_tokens:100,messages:[{role:'user',content:prompt}]}})).payload;
    await s.prepared.settled();return JSON.stringify(sent);
  };
  // Honcho's learning prompt for `later`, built by Nocheh's Honcho service from the records memory wrote, and sent on to be prepared.
  const learned=async(earlier:SourceReference[],later:SourceReference)=>{
    const record=async(source:SourceReference)=>(await stores.derived.query("SELECT content FROM derived_artifacts WHERE event_id=$1 AND kind='memory_input'",[source.id])).rows[0].content.toString() as string;
    const built=spawnSync('python3',['-c',`import datetime,json,sys
from types import SimpleNamespace
from services.honcho.boundary import MESSAGES_MARK,earlier_lines,with_earlier
earlier,later=json.load(sys.stdin)
rows=[SimpleNamespace(peer_name='p1',content=content,created_at=datetime.datetime(2026,1,5,10)) for content in reversed(earlier)]
# Honcho itself puts the message before a batch in it, when someone else wrote that one.
batch=[f'<message idx="{index}" peer="p{index}" target="{target}" time="2026-01-05 10:00:00">{content}</message>' for index,(target,content) in enumerate([('false',earlier[0]),('true',later)])]
print(json.dumps(with_earlier('Rules.\\n\\n'+MESSAGES_MARK+'\\n'+'\\n'.join(batch)+'\\n</messages>',earlier_lines(rows))))`],
      {input:JSON.stringify([await Promise.all(earlier.map(record)),await record(later)]),encoding:'utf8'});
    assert.equal(built.status,0,built.stderr);
    const prompt=JSON.parse(built.stdout) as string;return {prompt,sent:await prepared(prompt)};
  };
  // Every saved copy that holds the mark. A message's text alone, as the secret check keeps each value it read, is no prompt's copy.
  const holding=async(mark:string)=>{
    const counts:Record<string,number>={};
    for(const [table,column] of [['derived_artifacts','content'],['guard_sources','input'],['guard_revisions','content'],['guard_fragments','content'],['runtime_prepared_values','content'],['portable_records','content']] as const)
      counts[table]=Number((await stores.derived.query(`SELECT count(*) AS n FROM ${table} WHERE position(convert_to($1,'UTF8') IN ${column})>0 AND ${column}<>ALL($2::bytea[])`,
        [mark,texts.flatMap(text=>[text,JSON.stringify(text).slice(1,-1)]).map(text=>Buffer.from(text))])).rows[0].n);
    return counts;
  };
  // Short, over two lines, with a mark the prompt writes otherwise, with double spaces, and too long to be shown whole.
  const texts=['the code is zq71','the code\nis zq72','zq73 <b>opens</b> the back entrance since Monday','zq74 opens  the back  entrance  since  Monday','zq75 '+'and then the back entrance '.repeat(20)];
  let workspace='';
  try {
    assert.equal((await s.memory.attachByDefault()).connection.attached,true);
    const marked:SourceReference[]=[];for(const [index,text] of texts.entries())marked.push(await say(index+1,text,index));
    const kept=await say(20,'lunch is\nat noon zq99',10),later=await say(21,'and dinner?',12);
    // An owner's change starts a new epoch. Memory's requests name `kept` as their turn from then on.
    const change=async(id:number)=>s.retirements.set(f.owner,(await say(id,'noted',id)).id,{retired:true,expected_revision:0,operation_id:f.key+':'+id});
    workspace=(await s.memory.queueSource(kept))[0]!.workspace;await change(30);
    for(const source of [...marked,kept,later])await s.memory.queueSource(source);
    const first=await learned([...marked,kept],later);
    // A new epoch knows none of the texts, so the same prompt is prepared anew.
    await change(31);
    const second=await learned([...marked,kept],later);
    for(const {prompt,sent} of [first,second])for(const mark of ['zq71','zq72','zq73','zq74','zq75','zq99'])assert.ok(prompt.includes(mark)&&sent.includes(mark),mark+' is shown to learning');
    for(const source of marked)await f.mark(source);
    assert.equal(await f.purge.run(),marked.length);
    for(const mark of ['zq71','zq72','zq73','zq74','zq75'])assert.deepEqual(Object.values(await holding(mark)),[0,0,0,0,0,0],mark+' is left nowhere');
    // Honcho holds them for some minutes more. A prompt that still shows them goes on without them, and saves nothing of them.
    const late=await prepared(second.prompt);assert.ok(late.includes('lunch is at noon zq99')&&late.includes('and dinner?')&&!/zq7/.test(late));
    assert.match(late,/target=\\"false\\" time=\\"[^"]*\\">\[nocheh:event:[a-f0-9]{64}\]\\n\{\}<\/message>/);
    for(const mark of ['zq71','zq72','zq73','zq74','zq75'])assert.deepEqual(Object.values(await holding(mark)),[0,0,0,0,0,0],mark+' is not saved again');
    // Learning goes on without them, from what the other message says.
    const next=await learned([kept],later);assert.ok(next.sent.includes('lunch is at noon zq99')&&!/zq7/.test(next.sent));
    // One removed while the secret check still reads such a request: the request is refused, and saves nothing after the removal.
    texts.push('the code is zq76');const slow=await say(40,texts.at(-1)!,11);await s.memory.queueSource(slow);await change(41);
    let removed=0;f.checking.wait=async()=>{f.checking.wait=async()=>{};await f.mark(slow);removed=await f.purge.run();};
    await assert.rejects(learned([slow,kept],later),{status:409});await s.prepared.settled();
    assert.equal(removed,1);assert.deepEqual(Object.values(await holding('zq76')),[0,0,0,0,0,0],'zq76 is left nowhere');
    // A reaction during the check refuses the request too, but hides nothing, so what was found is kept. The second time asks
    // about other parts, as the new epoch knows other texts; after that the request needs no check, however often people react.
    const other=await say(42,'see you there at four zq98',13);await s.memory.queueSource(other);
    let checks=0;f.checking.wait=async()=>{
      checks++;const db=await stores.control.connect();
      try{await db.query('BEGIN');await advanceReactionEpoch(db);await db.query('COMMIT');}finally{db.release();}
    };
    for(let time=0;time<2;time++){await assert.rejects(learned([other,kept],later),{status:409});await s.prepared.settled();}
    assert.ok((await learned([other,kept],later)).sent.includes('zq98'));assert.equal(checks,2);
  }finally{await f.close();}
});
