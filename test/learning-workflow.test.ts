import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/archive.js';
import {HttpError} from '../src/http.js';
import {learningQuery as askWithin} from '../src/stores/learning-engine.js';
import {HonchoEngine,honchoInputTokens,honchoQueryBytes,honchoQueryCharacters} from '../src/memory/honcho.js';
import {storageWorkflowOperations} from '../src/stores/workflow-operations.js';
import {safeMetadata} from '../src/workflows/boundary.js';
import {observation} from '../src/workflows/pipeline.js';

/** The learning query within Honcho's question limits, as the learning engine asks it. */
const learningQuery=(instruction:Parameters<typeof askWithin>[0],context:Parameters<typeof askWithin>[1])=>
  askWithin(instruction,context,new HonchoEngine(async()=>({})).questionLimits);

test('an unusable saved learning result closes its workflow while other learning failures stay retryable',async()=>{
  let failure:Error=new HttpError(422,'invalid_interpretation_result');
  const services:any={stores:{control:{query:async()=>({rows:[{attempts:3}]})}},learning:{run:async()=>{throw failure;}}};
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no runtime calls');});
  const job='interpret:'+digest('synthetic-learning-job'),authority={owner:'inngest' as const,epoch:1};
  const closed=await operations.memory_review!(job,authority);
  assert.deepEqual([closed.state,closed.stage,closed.attempts,closed.waiting_reason],['failed','review',3,'invalid_model_output']);
  safeMetadata(closed);
  failure=new HttpError(413,'learning_query_limit');
  const oversized=await operations.memory_review!(job,authority);
  assert.deepEqual([oversized.state,oversized.waiting_reason],['failed','input_limit'],'an input too large to ask is not retried');
  failure=new HttpError(503,'memory_engine_unavailable');
  await assert.rejects(operations.memory_review!(job,authority),{code:'memory_engine_unavailable'},'provider outages keep the normal retry path');
  failure=new HttpError(422,'unavailable_interpretation_evidence');
  await assert.rejects(operations.memory_review!(job,authority),{code:'unavailable_interpretation_evidence'});
});

test('closing workflow reasons pass the workflow data boundary',()=>{
  for(const reason of ['native_review_unconfirmed','invalid_model_output','input_limit'])safeMetadata(observation('failed','review',1,Date.now(),reason));
  assert.throws(()=>safeMetadata(observation('failed','review',1,Date.now(),'unlisted_reason')));
});

test('a learning query fits Honcho\'s limits by trimming other evidence, then rules, then the trigger\'s payload, then leaving out other evidence',()=>{
  const limit=honchoQueryBytes;
  const observation=(id:string,size:number)=>({source:{id,revision:1},value:{text:'Synthetic note '+id,payload:{padding:'p'.repeat(size)}},derivatives:[]});
  const rule=(index:number)=>({scope:'conversation',kind:'meaning',subject:'s'+index,conflict:false,text:'r'.repeat(400),selected:['v'+index],superseded:[]});
  const context=(trigger:number,other:number,rules:number)=>({source:{id:'trigger',revision:1},space:'synthetic',projects:[],entities:{} as any,limitations:[],
    observations:[observation('trigger',trigger),observation('other',other)],rules:Array.from({length:rules},(_,index)=>rule(index))}) as any;
  const parse=(query:string)=>JSON.parse(query.slice(query.indexOf('\n')+1));
  const small=learningQuery('Instruction',context(100,100,2));
  assert.deepEqual(parse(small).limitations,[],'a query within the limit is unchanged');
  const trimmed=parse(learningQuery('Instruction',context(limit/10,limit,6)));
  assert.equal(trimmed.observations[1].value.payload,undefined);assert.equal(trimmed.observations[1].value.text,'Synthetic note other');
  assert.equal(trimmed.observations[0].value.payload.padding.length,limit/10,'the trigger keeps its payload while it fits');
  assert.equal(trimmed.rules.length,6);assert.deepEqual(trimmed.limitations,['other_evidence_text_only']);
  const ruled=learningQuery('Instruction',context(limit/10,limit,300));
  assert.ok(Buffer.byteLength(ruled)<=limit);assert.ok(parse(ruled).rules.length<300&&parse(ruled).rules.length>0);
  assert.deepEqual(parse(ruled).limitations,['other_evidence_text_only','rules_omitted']);
  const bare=parse(learningQuery('Instruction',context(limit+1000,0,1)));
  assert.equal(bare.observations[0].value.payload,undefined);assert.equal(bare.observations[0].value.text,'Synthetic note trigger');
  assert.deepEqual(bare.rules,[]);assert.deepEqual(bare.limitations,['other_evidence_text_only','rules_omitted','trigger_text_only']);
  // The budget counts bytes: Persian text takes two a character, so it is trimmed far below Honcho's character limit.
  const persian=parse(learningQuery('Instruction',{...context(0,0,0),observations:[{...observation('trigger',0),value:{text:'Synthetic note',payload:{padding:'ی'.repeat(limit/2)}}}]}));
  assert.deepEqual(persian.limitations,['other_evidence_text_only','trigger_text_only']);
  // Many related messages that don't fit even as text are left out from the end; the instruction cites only those shown.
  const crowded={...context(limit+1000,0,1),observations:[observation('trigger',limit+1000),...Array.from({length:30},(_,index)=>
    ({source:{id:'other'+index,revision:1},value:{text:'t'.repeat(limit/20)},derivatives:[]}))]};
  let cited:string[]=[];
  const omitted=learningQuery(ids=>{cited=ids;return 'Instruction '+ids.join(',');},crowded);
  assert.ok(Buffer.byteLength(omitted)<=limit);
  const kept=parse(omitted).observations.map((item:{source:{id:string}})=>item.source.id);
  assert.ok(kept.length>1&&kept.length<31);assert.equal(kept[0],'trigger');assert.deepEqual(kept,crowded.observations.slice(0,kept.length).map((item:any)=>item.source.id));
  assert.deepEqual(cited,kept);
  assert.deepEqual(parse(omitted).limitations,['other_evidence_text_only','rules_omitted','trigger_text_only','other_evidence_omitted']);
  assert.throws(()=>learningQuery('i'.repeat(limit+1),context(0,0,0)),{code:'learning_query_limit'});
  // Waiting cards give way first: other names, then cards from the end, before any evidence is trimmed.
  const card=(index:number)=>({id:digest('card:'+index),kind:'project',name:'Synthetic card '+index,also_called:['n'.repeat(limit/50)]});
  const withWaiting=(count:number)=>({...context(limit/10,limit/10*7,2),entities:{waiting:Array.from({length:count},(_,index)=>card(index))}});
  const roomy=parse(learningQuery('Instruction',withWaiting(2)));
  assert.equal(roomy.entities.waiting[0].also_called.length,1,'cards that fit keep their other names');
  const shed=parse(learningQuery('Instruction',withWaiting(300)));
  assert.ok(shed.entities.waiting.length>0&&shed.entities.waiting.length<300);
  assert.ok(shed.entities.waiting.every((item:{also_called:string[]})=>item.also_called.length===0));
  assert.equal(shed.entities.waiting[0].name,'Synthetic card 0','the newest cards stay');
  assert.deepEqual(shed.limitations,['waiting_omitted']);assert.equal(shed.observations[1].value.payload.padding.length,limit/10*7);
  // Saved claims give way before waiting cards, from the end (the oldest), as they only help leave out repeats (ADR-0358).
  const claim=(index:number)=>({subject_id:digest('synthetic-person'),predicate:'p'+index,content:'c'.repeat(limit/50)});
  const withClaims=(count:number)=>{const base=withWaiting(2);return {...base,entities:{...base.entities,claims:Array.from({length:count},(_,index)=>claim(index))}};};
  assert.equal(parse(learningQuery('Instruction',withClaims(2))).entities.claims.length,2,'claims that fit stay');
  const lean=parse(learningQuery('Instruction',withClaims(300)));
  assert.ok(lean.entities.claims.length>0&&lean.entities.claims.length<300);assert.equal(lean.entities.claims[0].predicate,'p0','the newest claims stay');
  assert.equal(lean.entities.waiting.length,2);assert.equal(lean.entities.waiting[0].also_called.length,1,'waiting cards stay whole while claims make room');
  assert.deepEqual(lean.limitations,['claims_omitted']);
});

test('the learning query budget follows the Honcho limits that setup writes',()=>{
  const setup=readFileSync(new URL('../../tools/operations/memory/honcho_setup.py',import.meta.url),'utf8');
  assert.equal(Number(setup.match(/^QUERY_CHARACTERS=(\d+)$/m)?.[1]),honchoQueryCharacters);
  assert.equal(Number(setup.match(/^INPUT_TOKENS=(\d+)$/m)?.[1]),honchoInputTokens);
  assert.ok(honchoQueryBytes<=honchoQueryCharacters,'a query within the byte budget is within Honcho\'s character limit');
});

test('sources outside any conversation close instead of waiting, and refresh sweeps leave wire batches out',async()=>{
  const registered:string[]=[];
  const client={release:()=>{},query:async(sql:string,params:unknown[]=[])=>{
    if(sql.includes('pg_try_advisory_lock_shared'))return {rows:[{locked:true}]};
    if(sql.includes('FROM workflow_owners'))return {rows:[{owner:'inngest',admission:true,epoch:1}]};
    if(sql.includes('FROM guard_state'))return {rows:[{mode:'on',epoch:1}]};
    if(sql.includes('SELECT * FROM learning_refresh_sweeps'))return {rows:[{stage:'sources',source_after_sequence:'0',learned_after:''}]};
    if(sql.includes('INSERT INTO workflow_registry'))registered.push(String(params[2]));
    return {rows:[]};
  }};
  let observed:{audience:unknown;reaction:unknown}={audience:null,reaction:null};
  const wire=digest('synthetic-wire'),update=digest('synthetic-update');
  const services:any={stores:{control:{connect:async()=>client,query:client.query}},guards:{state:async()=>({generation:'1',epoch:1,mode:'on'})},
    archive:{captured:async(id:string)=>({reference:{id}}),page:async()=>[{reference:{id:wire},kind:'telegram_wire',sequence:'1'},{reference:{id:update},kind:'telegram_update',sequence:'2'}]},
    access:{space:async()=>null,relationships:{describe:async()=>observed}}};
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no runtime calls');});
  const authority={owner:'inngest' as const,epoch:1},job='source:'+update;
  const closed=await operations.memory_review!(job,authority);
  assert.deepEqual([closed.state,closed.waiting_reason],['skipped','no_conversation'],'a button press or import manifest never gets a conversation');
  safeMetadata(closed);
  observed={audience:null,reaction:{sequence:1}};
  assert.deepEqual(await operations.memory_review!(job,authority).then(r=>[r.state,r.waiting_reason]),['waiting','prerequisite'],'a reaction can still find its message');
  observed={audience:{chat_id:'-100',topic_state:'unknown'},reaction:null};
  assert.equal((await operations.memory_review!(job,authority)).state,'waiting');
  assert.equal((await operations.memory_review!('refresh',authority)).state,'completed');
  assert.deepEqual(registered,[update,'source:'+update],'only the update is prepared and reviewed again');
});

test('Nocheh\'s own cards, notices and reminders close every learning step unlearned, and a review already waiting for one never runs',async()=>{
  const calls:string[]=[];let skip:'nocheh_message'|null='nocheh_message';
  const client={release:()=>{},query:async(sql:string)=>{
    if(sql.includes('pg_try_advisory_lock_shared'))return {rows:[{locked:true}]};
    if(sql.includes('FROM workflow_owners'))return {rows:[{owner:'inngest',admission:true,epoch:1}]};
    if(sql.includes('FROM memory_engine_connection'))return {rows:[{attached:true}]};
    if(sql.includes('INSERT INTO workflow_registry'))calls.push('submit');
    return {rows:[]};
  }};
  const card=digest('synthetic-card'),binding={generation:'1',epoch:1,mode:'on'};
  const waitingReview={id:digest('synthetic-review'),state:'pending',paused:false,source_reference:{id:card},binding,attempts:0,next_attempt:new Date()};
  const services:any={stores:{control:{connect:async()=>client,query:client.query}},guards:{state:async()=>binding,assertCurrent:async()=>{}},
    archive:{captured:async(id:string)=>({reference:{id},origin:'live'})},
    // canLearn still says yes: a card stays context for the owner's reply to it.
    access:{space:async()=>'owner-chat',canLearn:async()=>true,notLearned:async()=>skip},
    preparation:{status:async()=>({state:'completed'})},
    reviews:{queue:async()=>{calls.push('queue');return [];},withdraw:async(source:{id:string})=>{calls.push('withdraw:'+source.id);},
      unwanted:async()=>skip,inspect:async()=>waitingReview,run:async()=>{calls.push('run');}},
    learning:{renew:async()=>{calls.push('renew');},request:async()=>{calls.push('request');}},
    memory:{latest:async(id:string)=>id,ingested:async()=>false,queueSource:async()=>{calls.push('honcho');return [];}}};
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no runtime calls');});
  const authority={owner:'inngest' as const,epoch:1};
  // The source step, Honcho's write and an ingest requeue (as a sweep or a rebuild asks) all close the same way.
  for(const [family,job] of [['memory_review','source:'+card],['honcho','source:'+card],['honcho','ingest:'+card]] as const) {
    const closed=await operations[family]!(job,authority);
    assert.deepEqual([closed.state,closed.waiting_reason],['skipped','nocheh_message'],job);safeMetadata(closed);
  }
  const native=await operations.memory_review!('native:'+waitingReview.id,authority);
  assert.deepEqual([native.state,native.waiting_reason],['skipped','nocheh_message'],'a review queued before the class was read');safeMetadata(native);
  assert.deepEqual(calls,Array(4).fill('withdraw:'+card),'nothing is reviewed, renewed, written to Honcho or interpreted');
  // A learned class, or the owner's yes on that one message, leaves notLearned silent and learning goes on.
  skip=null;calls.length=0;
  assert.equal((await operations.memory_review!('source:'+card,authority)).state,'completed');
  assert.deepEqual(calls,['queue','renew','submit']);
  // A review waiting for a message whose sender is no longer allowed there, or for a reaction to one, is withdrawn the
  // same way (ADR-0257).
  for(const reason of ['sender_not_allowed','target_not_allowed'] as const) {
    services.reviews.unwanted=async()=>reason;calls.length=0;
    const left=await operations.memory_review!('native:'+waitingReview.id,authority);
    assert.deepEqual([left.state,left.waiting_reason,calls],['skipped',reason,['withdraw:'+card]]);safeMetadata(left);
  }
});

test('a pin of Nocheh\'s card alone asks for no learning, and its long-term memory step says why',async()=>{
  const client={release:()=>{},query:async(sql:string)=>{
    if(sql.includes('pg_try_advisory_lock_shared'))return {rows:[{locked:true}]};
    if(sql.includes('FROM workflow_owners'))return {rows:[{owner:'inngest',admission:true,epoch:1}]};
    if(sql.includes('FROM memory_engine_connection'))return {rows:[{attached:true}]};
    // The owner turned Facts learning on (ADR-0529), so a message is asked about unless something else stops it.
    if(sql.includes('FROM memory_facts_learning'))return {rows:[{enabled:true}]};
    return {rows:[]};
  }};
  const pin=digest('synthetic-card-pin'),binding={generation:'1',epoch:1,mode:'on'};let asked:string|null=null;const requests:string[]=[];
  let album:{parts:{id:string}[];settling:boolean}={parts:[],settling:false},prepared='completed';
  const services:any={stores:{control:{connect:async()=>client,query:client.query}},guards:{state:async()=>binding,assertCurrent:async()=>{}},
    archive:{captured:async(id:string)=>({reference:{id},origin:'live'})},
    access:{space:async()=>'5001',canLearn:async()=>true,notLearned:async()=>null,policy:()=>({owner_id:'5001'})},
    preparation:{status:async(id:string)=>id===pin?{state:'completed'}:{state:prepared,stage:'attachments',next_attempt:Date.now()+5000}},
    learning:{request:async(source:{id:string})=>{requests.push(source.id);return asked;},albumParts:async()=>album},
    memory:{editSettling:async()=>0,queueSource:async()=>[{audience:'owner',workspace:'w',receipts:['r']}],settled:async()=>true}};
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no runtime calls');});
  const authority={owner:'inngest' as const,epoch:1};
  // Learning finds nothing left once the card is cut out (null): Honcho's note that it was pinned is still written.
  const empty=await operations.honcho!('source:'+pin,authority);
  assert.deepEqual([empty.state,empty.waiting_reason],['completed','nocheh_message']);safeMetadata(empty);
  // Anything else learning asks for completes the step as before.
  asked=digest('synthetic-learning-job');
  const learned=await operations.honcho!('source:'+pin,authority);
  assert.deepEqual([learned.state,learned.waiting_reason],['completed',null]);
  assert.deepEqual(requests,[pin,pin]);
  // ADR-0377: a photo album asks once, from its lead, after every part arrived and was prepared.
  const other=digest('synthetic-album-part');
  album={parts:[{id:other},{id:pin}],settling:false};
  const part=await operations.honcho!('source:'+pin,authority);
  assert.deepEqual([part.state,part.waiting_reason],['completed','album_part'],'another part is the lead');safeMetadata(part);
  album={parts:[{id:pin},{id:other}],settling:true};
  assert.equal((await operations.honcho!('source:'+pin,authority)).state,'waiting','a part may still be on the way');
  album={parts:[{id:pin},{id:other}],settling:false};prepared='waiting';
  assert.equal((await operations.honcho!('source:'+pin,authority)).state,'waiting','a part is not prepared yet');
  prepared='failed';
  assert.deepEqual((await operations.honcho!('source:'+pin,authority)).state,'completed','a part that failed to prepare holds nothing up');
  assert.deepEqual(requests,[pin,pin,pin],'only the lead asked, once');
});

test('with Facts learning off, long-term memory still learns a message and no learning question is asked (ADR-0422)',async()=>{
  let enabled:boolean|null=false;const written:string[]=[],requests:string[]=[];
  const client={release:()=>{},query:async(sql:string)=>{
    if(sql.includes('pg_try_advisory_lock_shared'))return {rows:[{locked:true}]};
    if(sql.includes('FROM workflow_owners'))return {rows:[{owner:'inngest',admission:true,epoch:1}]};
    if(sql.includes('FROM memory_engine_connection'))return {rows:[{attached:true}]};
    if(sql.includes('FROM memory_facts_learning'))return {rows:enabled===null?[]:[{enabled}]};
    return {rows:[]};
  }};
  const source=digest('synthetic-facts-off'),binding={generation:'1',epoch:1,mode:'on'};
  const services:any={stores:{control:{connect:async()=>client,query:client.query}},guards:{state:async()=>binding,assertCurrent:async()=>{}},
    archive:{captured:async(id:string)=>({reference:{id},origin:'live'})},
    access:{space:async()=>'5001',canLearn:async()=>true,notLearned:async()=>null,policy:()=>({owner_id:'5001'})},
    preparation:{status:async()=>({state:'completed'})},
    learning:{request:async(found:{id:string})=>{requests.push(found.id);return digest('synthetic-learning-job');},albumParts:async()=>({parts:[],settling:false})},
    memory:{editSettling:async()=>0,queueSource:async(found:{id:string})=>{written.push(found.id);return [{audience:'owner',workspace:'w',receipts:['r']}];},settled:async()=>true}};
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no runtime calls');});
  const authority={owner:'inngest' as const,epoch:1};
  const off=await operations.honcho!('source:'+source,authority);
  assert.deepEqual([off.state,off.waiting_reason],['completed','facts_off']);safeMetadata(off);
  assert.deepEqual([written,requests],[[source],[]],'written to long-term memory, nothing asked');
  // Never set reads as off, the default (ADR-0529); on, the message is learned as before.
  enabled=null;
  const unset=await operations.honcho!('source:'+source,authority);
  assert.deepEqual([unset.state,unset.waiting_reason],['completed','facts_off']);
  enabled=true;
  const on=await operations.honcho!('source:'+source,authority);
  assert.deepEqual([on.state,on.waiting_reason],['completed',null]);
  assert.deepEqual(requests,[source]);
});
