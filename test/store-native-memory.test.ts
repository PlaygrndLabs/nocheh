import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import pg from 'pg';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {readFileForTest,type FileReading} from './fixture-files.js';
import {storageGuardService} from '../src/stores/guard-service.js';
import {NativeMemoryRepository,assistantPeer,editSettleMs,materialPeer,materialSessionKey,recallFinishMs,searchTagged} from '../src/stores/native-memory.js';
import type {SourceReference} from '../src/stores/archive.js';
import {captureEvidence} from '../src/stores/generated-capture.js';
import {honchoPointer,honchoSource} from '../src/source-labels.js';
import {HttpError} from '../src/http.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {memoryWallName} from '../src/stores/memory-walls.js';
import {installChatsForTest} from '../src/chats.js';
import {legacyDirectory} from './fixture-groups.js';
import {failedSteps} from './memory-steps.js';
import {SUMMARY_OPENING,VOICE_ARCHIVED} from '../src/stores/reprocessing.js';

/** The chats the recall and search cases below name, as the seeder makes their rows (ADR-0252). */
const recallChats=()=>legacyDirectory(['-100','-100/topic/3','-200'],{owner:'123',served:['-100','-200']});
/** Control answers for recall cases where the owner's forwards and files hold nothing learned. */
const nothingForwarded={query:async(sql:string)=>{if(sql.includes('r.peer_id=$2'))return {rowCount:0,rows:[]};throw Error('unexpected_control_query');}};

/** Stands in for the walls store: a group reads through the wall of the chats it asks, holding these sessions (ADR-0286). */
const fakeWalls=(sessions:()=>string[],opened:string[][]=[])=>({of:async()=>[],
  open:async(workspace:string,chats:readonly string[])=>{opened.push([...new Set(chats)].sort());return {wall:memoryWallName(workspace,chats),sessions:sessions()};}});

test('reply context reads Honcho on arrival, limits other audiences to their own session and reuses identical guarded results',async()=>{
  const workspace=digest('installation-workspace'),groupSession=digest('group-session'),ownerSession=digest('owner-session');
  const root={store:'archive',kind:'event',id:digest('root'),revision:'1',input_hash:digest('root-hash')};
  const sessions:Record<string,{session_id:string;audience:string}>={[digest('group-key')]:{session_id:groupSession,audience:'-100'},[digest('owner-key')]:{session_id:ownerSession,audience:'owner'}};
  let key=digest('group-key'),fail=false,failForwards=false,uncorrected=false,deleting=false;const calls:string[]=[],records:string[]=[],contents:string[]=[];let prepared=0;
  const control={query:async(sql:string,values:any[]=[])=>{
    if(sql.includes('FROM owner_commands'))return {rowCount:uncorrected?1:0,rows:uncorrected?[{}]:[]};
    if(sql.includes('FROM off_record_purges'))return {rows:[{at:null}]};
    if(sql.includes('FROM memory_session_deletions'))return {rowCount:deleting?1:0,rows:deleting?[{}]:[]};
    if(sql.includes('FROM memory_generations WHERE installation_generation'))return {rows:[{id:workspace,state:'ready',last_ready_at:new Date()}]};
    if(sql.startsWith('SELECT * FROM memory_sessions WHERE workspace=$1 AND key=$2 AND audience=$3')) {
      const found=sessions[values[1]];return {rows:found&&found.audience===values[2]?[found]:[]};
    }
    if(sql.includes("count(*) FILTER (WHERE state='done')"))return {rows:[{done:1,pending:0}]};
    // Whether the forwards and files wrote anything is read by the writer's own column, which an index covers.
    if(sql.includes("state='done'\n      AND peer_id=$2 LIMIT 1"))return {rowCount:1,rows:[{}]};
    if(sql.includes('peer_ids ? $2 AND ($3::text IS NULL OR session_id=$3)'))return {rowCount:1,rows:[{}]};
    throw Error('unexpected_control_query '+sql);
  }};
  // A scheduled run's event is not in the archive (ADR-0266): it reads its chat's context through the newest message there.
  const anchor={store:'archive',kind:'event',id:digest('anchor'),revision:'1',input_hash:digest('anchor-hash')},anchored:string[]=[];
  let archived:any[]=[];const spaceOf:Record<string,string>={[anchor.id]:'123',[digest('topic-message')]:'-100/topic/3',[digest('hidden-message')]:'123'};
  const archive={query:async(sql:string,values:any[])=>{assert.match(sql,/kind IN \('telegram_update','whatsapp_update','slack_update'\) ORDER BY capture_sequence DESC/);anchored.push(...values[0]);return {rows:archived};}};
  const contexts={access:{stores:{control,archive},policy:()=>({owner_id:'123'}),space:async(reference:any)=>spaceOf[reference.id]??null,
    readable:async(_reader:Reader,references:any[])=>new Map(references.map(reference=>[reference.id,reference.id!==digest('hidden-message')])),
    archive:{captured:async(id:string)=>{if(id===digest('scheduled-run'))throw new HttpError(404,'source_not_found');return {reference:root};}}},
    entities:{context:async()=>({session_id:key,speaker:{id:'speaker',kind:'person'},project:null,mentioned_projects:[],mentioned_people:[]})},
    guards:{prepareContext:async()=>{prepared++;return null;},read:async()=>({value:{text:'Guarded Honcho context'}})}};
  const derived={record:async(input:any)=>{records.push(input.operation_id);contents.push(String(input.content));return {store:'derived',kind:'artifact',id:digest(input.operation_id),input_hash:digest(input.content)};}};
  const audience={assert:async()=>({generation:'fixture',epoch:1,mode:'on'})};
  const engine=honchoEngine(async(path:string)=>{
    calls.push(path);if(fail||failForwards&&path.includes(materialPeer))throw Error('honcho_down');
    return {summary:{content:'Conversation summary'},peer_representation:'What the speaker said',peer_card:['Prefers mornings'],messages:[{content:'never used'}]};
  });
  const memory=new NativeMemoryRepository(contexts as any,derived as any,{audience,allow:async()=>{}} as any,{} as any,engine,async()=>[]);
  (memory as any).current=async()=>({row:{id:workspace,root_reference:root,state:'ready'},binding:{generation:'fixture',epoch:1,mode:'on'},principal:{}});
  const group={admin:false,scope:'-100',space:'-100',turnEvent:root.id} as Reader;
  const first=await memory.context(group);
  assert.equal(first.limited_memory,false);assert.equal(first.sources[0]?.text,'Guarded Honcho context');
  assert.match(calls[0]!,new RegExp('/v3/workspaces/'+workspace+'/sessions/'+groupSession+'/context\\?'));
  assert.match(calls[0]!,/peer_target=person_speaker/);assert.match(calls[0]!,/limit_to_session=true/,'a group turn never reads the speaker\'s whole representation');
  assert.equal(calls.length,1,'a group turn reads no forwards and files');assert.equal((first.sources[0] as any).about,undefined);
  // Only the owner's block falls back to Honcho's prose; a group's prose can hold a conclusion drawn across chats (ADR-0298).
  assert.equal(contents[0],'[conversation summary]\nConversation summary');
  const before=records.length;await memory.context(group);
  assert.deepEqual(records.slice(before),records.slice(0,before),'identical Honcho output reuses its guarded result, so a prefetch serves the next turn');
  assert.equal(calls.length,2,'every turn checks Honcho freshness on arrival; nothing is saved behind a timer');
  key=digest('owner-key');const ownerStart=calls.length;
  const owner=await memory.context({admin:false,scope:null,space:'123',turnEvent:root.id} as Reader);
  const ownerRead=calls.slice(ownerStart).find(path=>path.includes('/context?'))!;
  assert.equal(owner.limited_memory,false);assert.match(ownerRead,new RegExp(ownerSession));assert.doesNotMatch(ownerRead,/limit_to_session/);
  // Before the owner's forwards session holds anything, what their participant learned is read from its profile.
  assert.deepEqual(calls.slice(ownerStart).filter(path=>!path.includes('/context?')),['/v3/workspaces/'+workspace+'/peers/'+materialPeer+'/representation']);
  // A peer card summarizes a person across every session: no context Nocheh reads carries one, even one Honcho returned.
  assert.ok(contents.some(text=>text.includes('What the speaker said')));
  assert.ok(!contents.some(text=>text.includes('Prefers mornings')),'no peer card, for the owner or a group');
  // An owner turn reads the owner's forwards and files beside the private chat, side by side, as a block of its own.
  const materialSession=digest('material-session'),ownerReader={admin:false,scope:null,space:'123',turnEvent:root.id} as Reader;
  sessions[materialSessionKey(engine.protocol)]={session_id:materialSession,audience:'owner'};
  let asked=calls.length,written=contents.length;
  const both=await memory.context(ownerReader) as any,reads=calls.slice(asked);
  assert.equal(reads.length,2);assert.ok(reads.some(path=>path.includes('/sessions/'+ownerSession+'/context?')));
  const forwards=reads.find(path=>path.includes('/sessions/'+materialSession+'/context?'))!;
  assert.match(forwards,/peer_target=nocheh_forwards_and_files/);assert.match(forwards,/tokens=2000/);assert.doesNotMatch(forwards,/limit_to_session/,'the forwards and files span the space');
  assert.deepEqual(both.sources.map((source:any)=>[source.about,source.limitations]),[['owner',['representation_has_no_exact_citations']],
    ['forwards_and_files',['representation_has_no_exact_citations']]]);
  assert.deepEqual([...new Set(contents.slice(written))].sort(),[
    '[conversation summary]\nConversation summary\n\n[what is known about the owner; it may include conclusions drawn from things the owner forwarded or sent]\nWhat the speaker said',
    '[summary of messages the owner forwarded from other people]\nConversation summary\n\n[from forwards (other people\'s words) and files the owner sent (their contents, not the owner\'s typed words)]\nWhat the speaker said'].sort(),
    'each block is guarded on its own, under a header that says what it is');
  // When only the forwards and files cannot be read, the owner's block stays and says so, so the turn's parent counts it.
  failForwards=true;
  const partial=await memory.context(ownerReader) as any;
  assert.equal(partial.limited_memory,false);assert.deepEqual(partial.sources.map((source:any)=>source.about),['owner']);
  assert.ok(partial.sources[0].limitations.includes('forwards_unavailable'));
  // A job's run reads what it read before: the private chat only.
  failForwards=false;asked=calls.length;
  const job=await memory.context({...ownerReader,logical_profile:'job-fixture'} as Reader) as any;
  assert.equal(calls.length,asked+1);assert.deepEqual(job.sources.map((source:any)=>source.about),[undefined]);
  // A scheduled run in the owner's private chat reads the same blocks, through the newest message in that chat; a message
  // in another chat or topic never stands in, nor one hidden since. With none, it reads nothing and that is no failure.
  const scheduled={...ownerReader,turnEvent:digest('scheduled-run'),keyKind:'scheduled'} as Reader;
  archived=[{id:digest('hidden-message'),revision:'1',payload_hash:digest('h')},{id:digest('topic-message'),revision:'1',payload_hash:digest('t')},{id:anchor.id,revision:anchor.revision,payload_hash:anchor.input_hash}];
  asked=calls.length;const restoreChats=installChatsForTest(recallChats());
  const brief=await memory.context(scheduled).finally(restoreChats) as any;
  assert.equal(brief.limited_memory,false);assert.equal(brief.error,undefined);
  assert.deepEqual(brief.sources.map((source:any)=>source.about),['owner','forwards_and_files']);assert.equal(calls.length,asked+2);
  assert.ok(anchored.includes('123'),'read from the archive scopes of its own chat');
  archived=[{id:digest('hidden-message'),revision:'1',payload_hash:digest('h')},{id:digest('topic-message'),revision:'1',payload_hash:digest('t')}];asked=calls.length;
  const none=await memory.context(scheduled) as any;
  assert.equal(none.limited_memory,true);assert.equal(none.error,undefined);assert.equal(calls.length,asked);
  // Any other turn whose message is missing still fails as before.
  assert.equal((await memory.context({...ownerReader,turnEvent:digest('scheduled-run')} as Reader) as any).error,'memory_context_failed');
  delete sessions[materialSessionKey(engine.protocol)];
  const calledBefore=calls.length;
  const crossed=await memory.context(group);
  assert.deepEqual(crossed.sources,[],'a group turn cannot read an owner-private session');assert.equal(calls.length,calledBefore);
  key=digest('group-key');
  // A retired message stays in Honcho's summaries until its session is rebuilt and the old one deleted.
  for(const [owner,pending] of [[true,false],[false,true]] as const) {
    uncorrected=owner;deleting=pending;const asked:number=calls.length;
    const waiting=await memory.context(group);
    assert.equal(waiting.limited_memory,true);assert.equal(waiting.syncing,true);assert.deepEqual(waiting.sources,[]);
    assert.equal(calls.length,asked,'no Honcho-derived text is read while an owner change is uncorrected');
  }
  uncorrected=false;deleting=false;fail=true;
  const down=await memory.context(group);
  assert.equal(down.limited_memory,true);assert.deepEqual(down.sources,[]);
  assert.ok(prepared>=3);
});

test('recall asks every connected peer side by side, keeps each inside the group\'s sessions and their order',async t=>{
  t.after(installChatsForTest(recallChats()));
  const workspace=digest('recall-workspace'),root={store:'archive',kind:'event',id:digest('recall-root'),revision:'1',input_hash:digest('recall-root-hash')};
  const groupSessions=[digest('group-session-a'),digest('group-session-b')],opened:string[][]=[],peers=['person_a','person_b','project_c'];
  const asked:{peer:string;body:any}[]=[],waiting:(()=>void)[]=[];let recorded='';
  const contexts={access:{stores:{control:nothingForwarded},policy:()=>({owner_id:'123'}),
    recall:(principal:Reader)=>({space:principal.space,group:'-100'})},
    guards:{prepareContext:async()=>null,read:async()=>({value:{text:recorded}})}};
  const derived={record:async(input:any)=>{if(input.kind==='memory_result')recorded=input.content.toString();
    return {store:'derived',kind:'artifact',id:digest(input.operation_id),input_hash:digest(input.content)};}};
  const binding={generation:'fixture',epoch:1,mode:'on'};
  const prepared={audience:{assert:async()=>binding},prepare:async(_actor:unknown,query:string)=>query,root:async()=>root,allow:async()=>{}};
  const provenance={sessions:async(id:string,audience:string,_limit:number,group:string|null)=>{
    assert.equal(id,workspace);assert.equal(audience,'-100');assert.deepEqual(group,['-100','-100/topic/3'],'a group recall spans every topic of its group');return groupSessions;}};
  const memory=new NativeMemoryRepository(contexts as any,derived as any,prepared as any,provenance as any,honchoEngine(async(path:string,body:any)=>{
    const peer=/\/peers\/([^/]+)\/chat$/.exec(path)![1]!;asked.push({peer,body});
    // Hold every answer until all peers were asked, then release the first peer last.
    await new Promise<void>(resolve=>{waiting.push(resolve);if(waiting.length===peers.length)[...waiting.slice(1),waiting[0]!].forEach(release=>release());});
    return {content:'Answer from '+peer};
  }),async()=>[]);
  Object.assign(memory as any,{workspace:async()=>({id:workspace}),relevantOwnerCorrections:async()=>[],correcting:async()=>false,
    current:async()=>({row:{id:workspace,state:'ready',last_ready_at:new Date()},binding,principal:{}}),
    connectedPeers:async()=>({items:peers.map(peer=>({peer,path:'speaker → '+peer})),partial:false}),wallStore:fakeWalls(()=>groupSessions,opened)});
  const result=await Promise.race([memory.recall({admin:false,scope:'-100',space:'-100',turnEvent:root.id} as Reader,'Who planned the trip?'),
    new Promise((_resolve,reject)=>setTimeout(()=>reject(Error('peers were asked one after another')),2000))]) as any;
  assert.deepEqual(asked.map(item=>item.peer),peers,'all connected peers are asked before any answer returns');
  assert.deepEqual(opened,[['-100','-100/topic/3']],'a group recall reads through the wall of every topic of its group');
  for(const item of asked){assert.equal(item.body.scope,memoryWallName(workspace,opened[0]!),'a group recall stays inside that group\'s wall');assert.equal(item.body.filters,undefined);}
  assert.deepEqual(recorded.split('\n\n').map(block=>block.split('\n')[1]),peers.map(peer=>'Answer from '+peer),'answers keep the connected-peer order');
  assert.equal(result.sources.at(-1).text,recorded);
});

test('recall asks the owner\'s forwards and files beyond the four peers, under their own header, and in a group only within its sessions',async t=>{
  t.after(installChatsForTest(recallChats()));
  const workspace=digest('material-recall-workspace'),root={store:'archive',kind:'event',id:digest('material-recall-root'),revision:'1',input_hash:digest('material-recall-root-hash')};
  const groupSessions=[digest('material-group-session')],peers=['person_a','person_b','project_c','project_d','person_e'];
  const asked:{peer:string;body:any}[]=[],checked:unknown[][]=[],outputs:any[]=[];let recorded='',learned=true;
  const control={query:async(sql:string,values:unknown[])=>{
    if(!sql.includes('r.peer_id=$2'))throw Error('unexpected_control_query');checked.push(values);return {rowCount:learned?1:0,rows:learned?[{}]:[]};
  }};
  const contexts={access:{stores:{control},policy:()=>({owner_id:'123'}),recall:(principal:Reader)=>({space:principal.space,group:'-100'})},
    guards:{prepareContext:async()=>null,read:async()=>({value:{text:recorded}})}};
  const derived={record:async(input:any)=>{if(input.kind==='memory_result'){recorded=input.content.toString();outputs.push(input);}
    return {store:'derived',kind:'artifact',id:digest(input.operation_id),input_hash:digest(input.content)};}};
  const binding={generation:'fixture',epoch:1,mode:'on'};
  const prepared={audience:{assert:async()=>binding},prepare:async(_actor:unknown,query:string)=>query,root:async()=>root,allow:async()=>{}};
  const provenance={sessions:async()=>groupSessions,read:async()=>({conclusions:[],evidence:[],limitations:[],exact_citations:false})};
  const memory=new NativeMemoryRepository(contexts as any,derived as any,prepared as any,provenance as any,honchoEngine(async(path:string,body:any)=>{
    const peer=/\/peers\/([^/]+)\/chat$/.exec(path)![1]!;asked.push({peer,body});return {content:'Answer from '+peer};
  }),async()=>[]);
  Object.assign(memory as any,{workspace:async()=>({id:workspace}),relevantOwnerCorrections:async()=>[],correcting:async()=>false,
    current:async()=>({row:{id:workspace,state:'ready',last_ready_at:new Date()},binding,principal:{}}),
    connectedPeers:async()=>({items:peers.map(peer=>({peer,path:'speaker → '+peer})),partial:false}),wallStore:fakeWalls(()=>groupSessions)});
  const owner={admin:false,scope:null,space:'123',turnEvent:root.id} as Reader;
  await memory.recall(owner,'Where is the trip?');
  assert.deepEqual(asked.map(item=>item.peer),[...peers.slice(0,4),materialPeer],'the forwards and files are asked beyond the four connected peers');
  assert.equal(asked.at(-1)!.body.filters,undefined,'owner recall spans the space');assert.equal(asked.at(-1)!.body.scope,undefined,'and no wall');
  assert.deepEqual(checked.at(-1),[workspace,materialPeer,null,root.id],'only what was learned from another message than this question counts');
  assert.equal(recorded.split('\n\n').at(-1),'[related through the owner\'s forwards and files: information other people or files wrote, not the owner\'s words]\nAnswer from '+materialPeer);
  assert.equal(outputs.at(-1).configuration.forwards_and_files,true);
  // A group asks them only within its own sessions, and only when they wrote something there.
  asked.length=0;
  const group={admin:false,scope:'-100',space:'-100',turnEvent:root.id} as Reader;
  await memory.recall(group,'Where is the trip?');
  assert.deepEqual(asked.at(-1)!,{peer:materialPeer,body:asked.at(-1)!.body});assert.equal(asked.at(-1)!.body.scope,memoryWallName(workspace,['-100','-100/topic/3']));
  assert.deepEqual(checked.at(-1),[workspace,materialPeer,groupSessions,root.id]);
  learned=false;asked.length=0;
  await memory.recall(group,'Where is the trip?');
  assert.deepEqual(asked.map(item=>item.peer),peers.slice(0,4),'nothing learned there, nothing asked');
  assert.equal(outputs.at(-1).configuration.forwards_and_files,undefined);
});

test('a failed ask of the owner\'s forwards and files keeps the other answers, says what is missing and is counted; long answers are cut whole',async t=>{
  t.after(installChatsForTest(recallChats()));
  const workspace=digest('forwards-down-workspace'),root={store:'archive',kind:'event',id:digest('forwards-down-root'),revision:'1',input_hash:digest('forwards-down-root-hash')};
  let peers=['person_a','person_b'],answer=(peer:string):unknown=>'Answer from '+peer,forwards:()=>unknown=()=>{throw Error('honcho_down');};
  const counted:unknown[][]=[],outputs:any[]=[];let recorded='';
  const control={query:async(sql:string,values:unknown[])=>{
    if(sql.includes('r.peer_id=$2'))return {rowCount:1,rows:[{}]};
    // A failure is always written; a step that works only adds to a day that already holds a failure.
    if(sql.includes('memory_problem_days')){counted.push([/^\s*UPDATE\b/.test(sql)&&sql.includes('failed>0')?'worked':'failed',values[0]]);return {rowCount:1,rows:[]};}
    throw Error('unexpected_control_query');
  }};
  const contexts={access:{stores:{control},policy:()=>({owner_id:'123'}),recall:(principal:Reader)=>({space:principal.space,group:'-100'})},
    guards:{prepareContext:async()=>null,read:async()=>({value:{text:recorded}})}};
  const derived={record:async(input:any)=>{if(input.kind==='memory_result'){recorded=input.content.toString();outputs.push(input);}
    return {store:'derived',kind:'artifact',id:digest(input.operation_id),input_hash:digest(input.content)};}};
  const binding={generation:'fixture',epoch:1,mode:'on'};
  const prepared={audience:{assert:async()=>binding},prepare:async(_actor:unknown,query:string)=>query,root:async()=>root,allow:async()=>{}};
  const provenance={sessions:async()=>[],read:async()=>({conclusions:[],evidence:[],limitations:[],exact_citations:false})};
  const memory=new NativeMemoryRepository(contexts as any,derived as any,prepared as any,provenance as any,honchoEngine(async(path:string)=>{
    const peer=/\/peers\/([^/]+)\/chat$/.exec(path)![1]!;
    return {content:peer===materialPeer?forwards():answer(peer)};
  }),async()=>[]);
  Object.assign(memory as any,{workspace:async()=>({id:workspace}),relevantOwnerCorrections:async()=>[],correcting:async()=>false,
    current:async()=>({row:{id:workspace,state:'ready',last_ready_at:new Date()},binding,principal:{}}),
    connectedPeers:async()=>({items:peers.map(peer=>({peer,path:'speaker → '+peer})),partial:false})});
  const owner={admin:false,scope:null,space:'123',turnEvent:root.id} as Reader;
  // The people's answers stay, with no forwards text and no header without its answer; the failure is one count.
  let down:any;
  assert.deepEqual(await failedSteps(async()=>{down=await memory.recall(owner,'Where is the trip?');}),
    [{count:'memory_read',step:'forwards_ask',kind:'Error',code:'honcho_down'}]);
  assert.deepEqual(recorded.split('\n\n'),peers.map(peer=>`[related through speaker → ${peer}]\nAnswer from ${peer}`));
  assert.ok(down.sources.at(-1).limitations.includes('forwards_unavailable'));assert.equal(outputs.at(-1).configuration.forwards_and_files,undefined);
  assert.deepEqual(counted,[['failed','memory_read']]);
  // An answer that is not text is a failed ask too, and one that works is counted as working.
  forwards=()=>({not:'text'});assert.equal((await failedSteps(()=>memory.recall(owner,'Where is the trip?'))).length,1);assert.deepEqual(counted.at(-1),['failed','memory_read']);
  forwards=()=>'Answer from '+materialPeer;
  const up=await memory.recall(owner,'Where is the trip?') as any;
  assert.deepEqual(counted.at(-1),['worked','memory_read']);assert.ok(!up.sources.at(-1).limitations.includes('forwards_unavailable'));
  assert.equal(outputs.at(-1).configuration.forwards_and_files,true);
  // Only the forwards were asked, and their ask failed: limited memory that says what is missing.
  peers=[];forwards=()=>{throw Error('honcho_down');};
  const alone=await memory.recall(owner,'Where is the trip?') as any;
  assert.equal(alone.limited_memory,true);assert.deepEqual(alone.limitations,['forwards_unavailable']);assert.deepEqual(alone.sources,[]);
  // Answers past 20,000 characters: the last ones are left out whole, a first one alone too long is cut, and nothing throws.
  peers=['person_a','person_b'];answer=peer=>(peer==='person_a'?'a':'b').repeat(15000);
  const long=await memory.recall(owner,'Where is the trip?') as any;
  assert.deepEqual(recorded.split('\n\n'),['[related through speaker → person_a]\n'+'a'.repeat(15000)]);
  assert.ok(long.sources.at(-1).limitations.includes('recall_answer_cut'));assert.ok(long.sources.at(-1).limitations.includes('forwards_unavailable'));
  peers=['person_a'];answer=()=>'🎉'.repeat(15000);
  const cut=await memory.recall(owner,'Where is the trip?') as any;
  assert.ok(recorded.startsWith('[related through speaker → person_a]\n🎉'));assert.ok(recorded.length<=20000);assert.doesNotMatch(recorded,/[\ud800-\udbff]$/);
  assert.ok(cut.sources.at(-1).limitations.includes('recall_answer_cut'));
});

test('a recall with a deadline answers with the asks in time and names the late ones; with none in time it says so',async t=>{
  t.after(installChatsForTest(recallChats()));
  const workspace=digest('late-asks-workspace'),root={store:'archive',kind:'event',id:digest('late-asks-root'),revision:'1',input_hash:digest('late-asks-root-hash')};
  const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
  // How long each participant's ask takes, and whether it then fails.
  let delays:Record<string,number>={},failing=new Set<string>();let peers=['person_a','person_b'],asks=0;
  const counted:unknown[][]=[],outputs:any[]=[];let recorded='';
  const control={query:async(sql:string,values:unknown[])=>{
    if(sql.includes('r.peer_id=$2'))return {rowCount:1,rows:[{}]};
    if(sql.includes('memory_problem_days')){counted.push([values[0]]);return {rowCount:1,rows:[]};}
    throw Error('unexpected_control_query');
  }};
  const contexts={access:{stores:{control},policy:()=>({owner_id:'123'}),recall:(principal:Reader)=>({space:principal.space,group:'-100'})},
    guards:{prepareContext:async()=>null,read:async()=>({value:{text:recorded}})}};
  const derived={record:async(input:any)=>{if(input.kind==='memory_result'&&input.operation_id.startsWith('native-recall-output')){recorded=input.content.toString();outputs.push(input);}
    return {store:'derived',kind:'artifact',id:digest(input.operation_id),input_hash:digest(input.content)};}};
  const binding={generation:'fixture',epoch:1,mode:'on'};
  const prepared={audience:{assert:async()=>binding},prepare:async(_actor:unknown,query:string)=>query,root:async()=>root,allow:async()=>{}};
  const provenance={sessions:async()=>[],read:async()=>({conclusions:[],evidence:[],limitations:[],exact_citations:false})};
  const memory=new NativeMemoryRepository(contexts as any,derived as any,prepared as any,provenance as any,honchoEngine(async(path:string)=>{
    const peer=/\/peers\/([^/]+)\/chat$/.exec(path)![1]!;asks++;
    await sleep(delays[peer]??0);
    if(failing.has(peer))throw new HttpError(503,'honcho_down');
    return {content:'Answer from '+peer};
  }),async()=>[]);
  Object.assign(memory as any,{workspace:async()=>({id:workspace}),relevantOwnerCorrections:async()=>[],correcting:async()=>false,
    current:async()=>({row:{id:workspace,state:'ready',last_ready_at:new Date()},binding,principal:{}}),
    connectedPeers:async()=>({items:peers.map(peer=>({peer,path:'speaker → '+peer})),partial:false})});
  const owner={admin:false,scope:null,space:'123',turnEvent:root.id} as Reader;
  const late='(memory did not answer about this in time; search the archive for it if it matters)';
  // Person B and the forwards answer after the deadline, and B then fails: A's answer is used, B and the forwards are each
  // named under their header as not answered in time, and the recall does not wait for them.
  delays={person_b:1500,[materialPeer]:1500};failing=new Set(['person_b']);
  let started=Date.now();
  const partial=await memory.recall(owner,'Where is the trip?',{waitMs:recallFinishMs+300}) as any;
  assert.ok(Date.now()-started<1200,'the recall answers by its deadline');
  const blocks=recorded.split('\n\n');
  assert.equal(blocks[0],'[related through speaker → person_a]\nAnswer from person_a');
  assert.equal(blocks[1],'[related through speaker → person_b]\n'+late);
  assert.ok(blocks[2]!.startsWith('[related through the owner\'s forwards and files')&&blocks[2]!.endsWith('\n'+late),String(blocks[2]));
  assert.equal(blocks.length,3);
  const limitations=partial.sources.at(-1).limitations;
  assert.ok(limitations.includes('recall_not_in_time'));assert.ok(!limitations.includes('forwards_unavailable'),'a late forwards ask did not fail');
  assert.deepEqual(counted,[],'nor is a late forwards ask counted');
  assert.equal(outputs.at(-1).configuration.not_in_time,2);assert.equal(outputs.at(-1).configuration.forwards_and_files,undefined);
  // The late asks finish, and B fails, with nowhere to go.
  await sleep(1600);
  // None in time: limited memory that says memory did not answer in time.
  delays={person_a:1500,person_b:1500,[materialPeer]:1500};failing=new Set();started=Date.now();
  const none=await memory.recall(owner,'Where is the trip?',{waitMs:recallFinishMs+300}) as any;
  assert.ok(Date.now()-started<1200);
  assert.equal(none.limited_memory,true);assert.deepEqual(none.sources,[]);assert.deepEqual(none.limitations,['recall_not_in_time']);
  assert.match(none.note,/did not answer in time/);
  await sleep(1600);
  // No time left before the asks: nothing is asked.
  asks=0;const skipped=await memory.recall(owner,'Where is the trip?',{waitMs:recallFinishMs-1}) as any;
  assert.equal(asks,0);assert.deepEqual(skipped.limitations,['recall_not_in_time']);
  // Without a deadline the recall waits for every ask, as before.
  delays={person_b:300};const whole=await memory.recall(owner,'Where is the trip?') as any;
  assert.ok(!whole.sources.at(-1).limitations.includes('recall_not_in_time'));
  assert.equal(recorded.split('\n\n').length,3);assert.ok(!recorded.includes(late));
  assert.equal(counted.length,1,'a forwards ask that answered in time is counted, as before');
});

test('recall asks Honcho for evidence and points the agent at the archived messages behind the conclusions it read',async t=>{
  t.after(installChatsForTest(recallChats()));
  const workspace=digest('evidence-workspace'),root={store:'archive',kind:'event',id:digest('evidence-root'),revision:'1',input_hash:digest('evidence-root-hash')};
  const sessions=[digest('evidence-session')],first='A'.repeat(21),second='B'.repeat(21);
  const archived:SourceReference={store:'archive',kind:'event',id:digest('evidence-message'),revision:'1',input_hash:digest('evidence-message-hash')};
  const bodies:any[]=[],reads:any[]=[],outputs:any[]=[],checks:any[]=[];let recorded='',failRead=false;
  const contexts={access:{stores:{control:nothingForwarded},policy:()=>({owner_id:'123'}),
    recall:(principal:Reader)=>({space:principal.space,group:'-100'}),
    readable:async(principal:Reader,references:SourceReference[],current:unknown,options:unknown)=>{checks.push({principal,references,current,options});
      return new Map(references.map(reference=>[reference.id,true]));}},
    guards:{prepareContext:async()=>null,read:async()=>({value:{text:recorded}})}};
  const derived={record:async(input:any)=>{if(input.kind==='memory_result'){recorded=input.content.toString();outputs.push(input);}
    return {store:'derived',kind:'artifact',id:digest(input.operation_id),input_hash:digest(input.content)};}};
  const binding={generation:'fixture',epoch:1,mode:'on'};
  const prepared={audience:{assert:async()=>binding},prepare:async(_actor:unknown,query:string)=>query,root:async()=>root,allow:async()=>{}};
  const provenance={sessions:async()=>sessions,read:async(id:string,audience:string,ids:string[],current:unknown,
    reader:{group?:readonly string[]|null;readable?:(references:SourceReference[])=>Promise<ReadonlyMap<string,boolean>>}={})=>{
    reads.push({id,audience,ids,current,group:reader.group,checked:reader.readable?(await reader.readable([archived])).get(archived.id)??false:null});if(failRead)throw Error('provenance_down');
    return {conclusions:ids.map(item=>({id:item,parents:[],deleted:false,exact_citations:true})),evidence:[archived],limitations:[],exact_citations:true};}};
  const memory=new NativeMemoryRepository(contexts as any,derived as any,prepared as any,provenance as any,honchoEngine(async(path:string,body:any)=>{
    bodies.push(body);const peer=/\/peers\/([^/]+)\/chat$/.exec(path)![1]!;
    return {content:'Answer from '+peer,evidence:{conclusions:peer==='person_a'?[{id:first},{id:second},{id:'not-a-conclusion'}]:[{id:first}],messages:[],tool_calls:[]}};
  }),async()=>[]);
  Object.assign(memory as any,{workspace:async()=>({id:workspace}),relevantOwnerCorrections:async()=>[],correcting:async()=>false,
    current:async()=>({row:{id:workspace,state:'ready',last_ready_at:new Date()},binding,principal:{}}),
    connectedPeers:async()=>({items:['person_a','person_b'].map(peer=>({peer,path:'speaker → '+peer})),partial:false}),wallStore:fakeWalls(()=>sessions)});
  const reader={admin:false,scope:'-100',space:'-100',turnEvent:root.id} as Reader;
  const result=await memory.recall(reader,'Who planned the trip?') as any;
  assert.ok(bodies.every(body=>body.include_evidence===true),'every peer answer carries Honcho\'s evidence');
  assert.deepEqual(reads,[{id:workspace,audience:'-100',ids:[first,second],current:binding,group:['-100','-100/topic/3'],checked:true}],
    'conclusions are read once, deduplicated, within the sessions the recall asked (here the whole group, as its topics share memory)');
  assert.deepEqual(checks,[{principal:reader,references:[archived],current:binding,options:{historical:true}}],
    'the messages are checked for the group reader in one batch (readable), as learned evidence');
  const source=result.sources.at(-1);
  assert.deepEqual(source.evidence_sources,['nocheh:event:'+archived.id]);
  assert.equal(source.exact_citations,false,'what Honcho read is not what the answer relied on, even when its conclusions cite exact messages');
  assert.ok(source.limitations.includes('evidence_lists_conclusions_read_not_relied_on'));
  assert.ok(!source.limitations.includes('ancestry_is_not_an_exact_citation'),'cited evidence is not called inexact');
  assert.deepEqual(outputs[0].provenance.evidence,[archived],'the recorded answer keeps its archive evidence');
  // The owner's own turn checks its evidence too, so a message retired since it was learned is not listed; the owner's
  // dashboard (admin) reads every one.
  const ownerTurn={admin:false,scope:null,space:null,turnEvent:root.id} as unknown as Reader;
  reads.length=0;checks.length=0;await memory.recall(ownerTurn,'Who planned the trip?');
  assert.equal(reads[0]!.audience,'owner');assert.equal(reads[0]!.checked,true,'the owner\'s turn passes its batched check');
  assert.deepEqual(checks.map(check=>check.principal),[ownerTurn]);
  failRead=true;
  const fallback=await memory.recall(reader,'Who planned the trip?') as any;
  assert.equal(fallback.sources.at(-1).text,recorded,'an evidence failure still returns the answer');
  assert.deepEqual(fallback.sources.at(-1).evidence_sources,[]);
  assert.ok(fallback.sources.at(-1).limitations.includes('evidence_unavailable'));
});

test('search by meaning asks Honcho within the audience\'s learned sessions and returns only the archived messages behind its hits',async t=>{
  t.after(installChatsForTest(recallChats()));
  const workspace=digest('search-workspace'),sessions=[digest('search-session')],ref=(name:string)=>({store:'archive',kind:'event',id:digest(name),revision:'1',input_hash:digest(name+'-hash')});
  const receipts:Record<string,unknown>={[digest('receipt-a')]:{source_reference:ref('first'),source_references:[]},
    [digest('receipt-c')]:{source_reference:ref('first'),source_references:[ref('first'),ref('second')]}};
  const queries:unknown[][]=[],bodies:{path:string;body:any}[]=[],asked:string[]=[],opened:string[][]=[];let learned=sessions;
  const contexts={access:{stores:{control:{query:async(_sql:string,params:unknown[])=>{queries.push(params);const row=receipts[String(params[0])];return {rows:row?[row]:[]};}}},
    policy:()=>({owner_id:'123'}),recall:(principal:Reader)=>({space:principal.space,group:'-100'}),reads:(principal:Reader)=>principal.reads},guards:{}};
  const binding={generation:'fixture',epoch:1,mode:'on'};
  const prepared={audience:{assert:async()=>binding},prepare:async(_actor:unknown,query:string)=>{asked.push(query);return 'checked: '+query;},allow:async()=>{}};
  const readSessions:unknown[][]=[];
  const memory=new NativeMemoryRepository(contexts as any,{} as any,prepared as any,{sessions:async()=>learned,
    readSetSessions:async(...args:unknown[])=>{readSessions.push(args);return learned;}} as any,honchoEngine(async(path:string,body:any)=>{
    bodies.push({path,body});
    return [{id:'A'.repeat(21),metadata:{nocheh_receipt:digest('receipt-a')}},{id:'B'.repeat(21),metadata:{nocheh_receipt:digest('receipt-b')}},
      {id:'not-native',metadata:{nocheh_receipt:digest('receipt-a')}},{id:'C'.repeat(21),metadata:{nocheh_receipt:digest('receipt-c')}}];
  }),async()=>[]);
  Object.assign(memory as any,{workspace:async()=>({id:workspace}),current:async()=>({row:{id:workspace,state:'ready'},binding,principal:{}}),
    wallStore:fakeWalls(()=>learned,opened)});
  const group={admin:false,scope:'-100',space:'-100/topic/3',turnEvent:digest('turn')} as Reader;
  // Each id says the batch it came from and its place there, so the first 3 of a batch are named by source (ADR-0261).
  const batches=[{receipt:digest('receipt-a'),position:0},{receipt:digest('receipt-c'),position:1}];
  const searched=await memory.search(group,'who sends the invoice',4);
  assert.deepEqual(searched,{ids:[digest('first'),digest('second')],learned:true,from:batches});
  assert.deepEqual([...searchTagged(searched)],[digest('first'),digest('second')]);
  assert.deepEqual([...searchTagged({ids:['a','b','c','d','e'],from:[0,1,2,3,0].map(position=>({receipt:'r',position}))})],['a','b','c','e'],
    'a batch\'s fourth message and later keep today\'s fields alone');
  assert.deepEqual([...searchTagged({ids:['a']})],[],'without positions, nothing is named');
  assert.deepEqual(bodies[0],{path:'/v3/workspaces/'+workspace+'/search',body:{query:'checked: who sends the invoice',limit:12,scope:memoryWallName(workspace,['-100','-100/topic/3'])}},
    'a group searches inside its wall, with the main key');
  assert.deepEqual(asked,['who sends the invoice'],'the question is checked for secrets before Honcho sees it');
  // The group is bound as its id and its topics' ids, from the chat rows (ADR-0252).
  const topics=['-100','-100/topic/3'];
  assert.deepEqual(queries.map(params=>params.slice(1)),[[workspace,'A'.repeat(21),'-100/topic/3',topics,null,null],[workspace,'B'.repeat(21),'-100/topic/3',topics,null,null],
    [workspace,'C'.repeat(21),'-100/topic/3',topics,null,null]],'a hit counts only with its own receipt, in this audience or its group');
  assert.deepEqual(readSessions,[],'a group reader searches its own sessions');
  // An answer reader searches the sessions of the groups frozen in its record, inside the wall of exactly those groups
  // (ADR-0286), and a hit counts only with a receipt of one of them; Honcho's context and recall stay closed to it: plain
  // search only (ADR-0249).
  const answer={admin:false,scope:'123',space:'123',turnEvent:digest('start'),answer:'a'.repeat(32),
    reads:{home:'-100/topic/3',exact:[],whole:['-100','-200'],project:null}} as Reader;
  queries.length=0;
  assert.deepEqual(await memory.search(answer,'who sends the invoice',4),{ids:[digest('first'),digest('second')],learned:true,from:batches});
  // Its groups are bound as their ids and their topics' ids, from the chat rows (ADR-0252).
  // The read set reaches the provenance query whole, and SQL takes its ids only as marked read set entries.
  const frozen=['-100','-100/topic/3','-200'].map(id=>'read:'+id);
  assert.deepEqual(readSessions,[[workspace,(answer as any).reads,1000]]);
  assert.deepEqual(queries.map(params=>params[5]),[frozen,frozen,frozen]);
  const readWall=memoryWallName(workspace,['-100','-100/topic/3','-200']);
  assert.deepEqual(opened.at(-1),['-100','-100/topic/3','-200']);assert.equal(bodies.at(-1)!.body.scope,readWall,'its search stays inside its groups\' wall');
  assert.equal((await memory.context(answer)).limited_memory,true);
  assert.equal((await memory.recall(answer,'invoice')).limited_memory,true);
  // A member's own private chat, its schedules included, is a bound reader too: it searches its groups inside their wall,
  // and gets no learned notes (ADR-0286).
  const {answer:_answer,...unbound}=answer as any,member={...unbound,member:'a'.repeat(64)} as Reader;
  readSessions.length=0;await memory.search(member,'who sends the invoice',4);
  assert.deepEqual(readSessions,[[workspace,(answer as any).reads,1000]]);assert.equal(bodies.at(-1)!.body.scope,readWall);
  assert.equal((await memory.recall(member,'invoice')).limited_memory,true);
  const walls=opened.length;
  bodies.splice(1);
  // The owner, the morning brief and the owner's other schedules included, searches everything learned, with no wall.
  await memory.search({admin:false,scope:null,space:'123',turnEvent:digest('turn')} as Reader,'invoice',2);
  assert.deepEqual(bodies[1]!.body,{query:'checked: invoice',limit:6},'the owner searches everything learned');
  assert.equal(opened.length,walls,'the owner opens no wall');
  // A run of a job on the owner's machine searches only its card's chat, even with the owner's pass (ADR-0306): a group's
  // wall, the owner's own sessions for the owner's chat, and nothing for any other chat.
  const run=(chat:string)=>({admin:false,scope:null,space:'123',turnEvent:digest('run'),machineReads:{job:'j',chat,from:null,to:null,until:'9',notion:[]}}) as Reader;
  queries.length=0;
  assert.deepEqual(await memory.search(run('-100/topic/3'),'invoice',2),{ids:[digest('first'),digest('second')],learned:true,from:batches});
  assert.equal(bodies.at(-1)!.body.scope,memoryWallName(workspace,['-100','-100/topic/3']),'a machine run searches inside its card group\'s wall');
  assert.deepEqual(opened.at(-1),['-100','-100/topic/3']);
  assert.deepEqual(queries.map(params=>params.slice(3)),Array(3).fill(['-100',['-100/topic/3'],null,['-100','-100/topic/3']]),
    'a hit counts only with a receipt of the card\'s group, never as the owner\'s');
  queries.length=0;
  await memory.search(run('123'),'invoice',2);
  assert.deepEqual(bodies.at(-1)!.body,{query:'checked: invoice',limit:6,filters:{session_id:{in:learned}}},'the owner\'s chat: its own sessions, no wall');
  assert.deepEqual(queries.map(params=>params.slice(3)),Array(3).fill(['owner',[],null,['owner']]));
  const asks=bodies.length;
  assert.deepEqual(await memory.search(run('456'),'invoice',2),{ids:[],learned:false});
  assert.equal(bodies.length,asks,'any other chat is never learned, so nothing is searched');
  bodies.splice(2);
  learned=[];
  assert.deepEqual(await memory.search(group,'invoice',2),{ids:[],learned:false});
  assert.equal(bodies.length,2,'a chat that was not learned is not searched');
  await assert.rejects(memory.search(group,'  ',2),{code:'empty_query'});
});

test('terminal Honcho derivation errors cannot mark a generation ready',async()=>{
  const id=digest('failed-derivation'),updates:{sql:string;values:unknown[]}[]=[];
  let failed=true,valid=true;
  const control={query:async(sql:string,values:unknown[]=[])=>{
    if(sql.startsWith('SELECT 1 FROM memory_ingestion_receipts'))return {rowCount:0};
    if(sql.startsWith('UPDATE memory_generations')){updates.push({sql,values});return {rowCount:1};}
    throw Error('unexpected_control_query');
  }};
  const paths:string[]=[];let checkedAt:Date|null=null;
  const memory=new NativeMemoryRepository({access:{stores:{control}}} as any,{} as any,{} as any,{} as any,honchoEngine(
    async(path:string)=>{paths.push(path);return path.endsWith('/queue/status')?{pending_work_units:0,in_progress_work_units:0}:
      {failed_items:valid?failed:undefined};}),async()=>[]);
  (memory as any).current=async()=>({row:{work_revision:3,derivation_checked_at:checkedAt}});
  assert.equal(await memory.observe(id),false);
  assert.deepEqual(updates[0]!.values.slice(0,5),[id,'building',3,true,true]);
  assert.match(updates[0]!.sql,/memory_learning_failed/);
  assert.ok(paths.at(-1)!.endsWith('/nocheh/queue-health'),'the first check reads every failure');
  // Honcho keeps a failure for 30 days; once seen with the queue drained, only newer work counts.
  checkedAt=updates[0]!.values[5] as Date;
  failed=false;assert.equal(await memory.observe(id),true);
  assert.deepEqual(updates[1]!.values.slice(0,5),[id,'ready',3,false,true]);
  assert.ok(paths.at(-1)!.endsWith('/nocheh/queue-health?since='+encodeURIComponent(checkedAt.toISOString())));
  valid=false;await assert.rejects(memory.observe(id),{code:'honcho_queue_health_invalid'});
  assert.equal(updates.length,2,'invalid health cannot change readiness');
});

test('native memory dates a Honcho message by its event, not by a retried write',async()=>{
  const events:Record<string,{kind:string;occurred_at:string|null;received_at:Date|null}>={
    fixture:{kind:'telegram_message',occurred_at:'1760785619',received_at:new Date('2026-10-18T14:06:00Z')},
    trigger:{kind:'telegram_message',occurred_at:'1760872019',received_at:null},
    early:{kind:'telegram_message',occurred_at:'1760000000',received_at:null},
    late:{kind:'telegram_message',occurred_at:'1760500000',received_at:null}};
  const archive={query:async(_sql:string,[ids]:[string[]])=>({rows:ids.map(id=>events[id]).filter(Boolean)})};
  const versions:Record<string,{author:string;created_at:Date;trigger:string|null}>={
    'learned:1':{author:'honcho',created_at:new Date('2026-11-23T15:00:00Z'),trigger:'trigger'},
    'learned:2':{author:'owner',created_at:new Date('2026-11-01T09:30:00Z'),trigger:'trigger'},
    'learned:3':{author:'participant',created_at:new Date('2026-11-23T15:00:00Z'),trigger:null},
    'learned:4':{author:'honcho',created_at:new Date('2026-11-23T15:00:00Z'),trigger:'missing'}};
  const derived={query:async(_sql:string,[id,revision]:[string,number])=>({rows:versions[id+':'+revision]?[versions[id+':'+revision]]:[]})};
  const memory=new NativeMemoryRepository({access:{stores:{archive,derived}}} as any,{} as any,{} as any,{} as any,honchoEngine(async()=>({})),async()=>[]);
  const occurred=(row:unknown)=>(memory as any).occurredAt(row);
  assert.equal(await occurred({source_reference:{id:'fixture'},projection_reference:null}),'2025-10-18T11:06:59.000Z');
  const note=(revision:number)=>({source_reference:{id:'early'},source_references:[{id:'early'},{id:'late'}],projection_reference:{id:'learned',revision}});
  assert.equal(await occurred(note(1)),'2025-10-19T11:06:59.000Z','a learned note is dated by the message that set off its learning');
  assert.equal(await occurred(note(2)),'2026-11-01T09:30:00.000Z','an owner correction is dated by when the owner wrote it');
  assert.equal(await occurred(note(3)),'2025-10-15T03:46:40.000Z','with no trigger, a note is dated by its latest evidence');
  assert.equal(await occurred(note(4)),'2025-10-15T03:46:40.000Z','a trigger the archive no longer holds falls back to the evidence');
  assert.equal(await occurred({source_reference:{id:'early'},projection_reference:{id:'learned',revision:9}}),'2025-10-09T08:53:20.000Z',
    'a note with no version row is still dated by its evidence, never by the write');
});

test('native memory keeps content derived, reconciles uncertain writes and rebuilds corrected guarded generations',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const adminDb=new pg.Pool(config);try{assert.equal((await adminDb.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await adminDb.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-store-memory-')),key='native:'+Date.now(),group='-'+Date.now();
  const owner:Reader={admin:true,scope:null},remote=new Map<string,any[]>(),calls:{path:string;body:any;method?:string}[]=[];
  let loseReply=true,rejectWrite=false,sequence=0;const ownerApproved='Owner-approved password=visible123',descendants:string[]=[],active=new Map<string,Set<string>>();
  // A replaced write (ADR-0357): Honcho may still be learning from it, and facts may rest on it; then the plugin tombstones it.
  const forgetting={learning:false};
  // Honcho's DELETE only archives a session (still read by peer chat and search); its queue removes it later: removeArchived.
  const archived=new Set<string>(),removed=new Set<string>(),removeArchived=()=>{for(const session of archived)removed.add(session);archived.clear();};
  const priorities:unknown[]=[];
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async(_operation,input)=>{
      priorities.push(input.priority);const text=String(input.text);
      // A steered check flags the request's own structure words.
      return {literals:text.includes('saffronpass')?['saffronpass']:text.includes('Steered recall')?['user','fixture-recall-model'].filter(word=>text.includes(word)):[]};
    },
    memoryEngine:honchoEngine(async(path,body:any,method)=>{
      // Walls copy at once here (ADR-0286).
      if(/\/scopes\/[^/]+\/status$/.test(path))return {backfill_status:{}};
      calls.push({path,body,...(method?{method}:{})});
      const session=/^\/v3\/workspaces\/([^/]+)\/sessions(?:\/([^/?]+))?/.exec(path);
      if(method==='DELETE'){if(session?.[2]){active.get(session[1]!)?.delete(session[2]);if(!removed.has(session[2]))archived.add(session[2]);}return {deleted:true};}
      if(path.endsWith('/nocheh/session-state'))return archived.has(body.session_id)?{state:'archived'}:removed.has(body.session_id)?{state:'gone'}:{state:'live',conclusions:2};
      if(path.endsWith('/nocheh/message-forget')) {
        if(forgetting.learning)return {state:'waiting'};
        for(const [at,messages] of remote)remote.set(at,messages.filter(message=>!body.message_ids.includes(message.id)));
        return {state:'done',removed:body.message_ids.length};
      }
      if(session&&session[2]==='list')return {items:[...active.get(session[1]!)??[]].map(id=>({id}))};
      if(session&&!session[2]&&body?.id){if(!active.has(session[1]!))active.set(session[1]!,new Set());active.get(session[1]!)!.add(body.id);}
      if(path.endsWith('/nocheh/session-descendants'))return {ids:descendants.splice(0),truncated:false};
      // Honcho lists only the messages its metadata filter names.
      if(path.endsWith('/messages/list'))return {items:(remote.get(path.replace('/list',''))??[]).filter(message=>
        !body?.filters?.metadata?.nocheh_receipt||message.metadata?.nocheh_receipt===body.filters.metadata.nocheh_receipt)};
      if(path.endsWith('/messages')) {
        const message={...body.messages[0],id:String(++sequence).padStart(21,'r')};remote.set(path,[message]);
        if(rejectWrite){rejectWrite=false;remote.delete(path);throw new HttpError(503,'memory_engine_rejected');}
        if(loseReply){loseReply=false;throw Error('synthetic_lost_acknowledgment');}return [message];
      }
      if(path.includes('/queue/status'))return {pending_work_units:0,in_progress_work_units:0};
      if(path.includes('/nocheh/queue-health'))return {failed_items:false};
      if(path.includes('/context?'))return {summary:{content:'Stored conclusion saffronpass. '+ownerApproved},peer_representation:'Speaker detail',peer_card:[]};
      if(path.endsWith('/representation'))return {representation:'Stored conclusion saffronpass. '+ownerApproved};
      if(path.endsWith('/chat'))return {content:'Recalled conclusion saffronpass.'};
      return {};
    })});
  const actor=async(source:string):Promise<Reader>=>{
    const binding=await services.guards.state();return {admin:false,scope:group,space:group,turnEvent:source,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  // Stands in for the honcho refresh workflow finishing this epoch's correction sweep.
  const swept=async()=>{const binding=await services.guards.state();await stores.control.query(`INSERT INTO learning_refresh_sweeps(installation_generation,guard_epoch,family,stage)
    VALUES($1,$2,'honcho','done') ON CONFLICT(installation_generation,guard_epoch,family) DO UPDATE SET stage='done'`,[binding.generation,binding.epoch]);};
  const insertRemote=async(id:string)=>{
    const row=(await stores.control.query('SELECT * FROM memory_ingestion_receipts WHERE id=$1',[id])).rows[0];
    const content=(await stores.derived.query('SELECT content FROM derived_artifacts WHERE id=$1',[row.prepared_id])).rows[0].content.toString();
    remote.set('/v3/workspaces/'+row.generation+'/sessions/'+row.session_id+'/messages',[{id:String(++sequence).padStart(21,'r'),content,
      peer_id:row.peer_id,metadata:{nocheh_receipt:id}}]);
  };
  try {
    await services.guards.reconcile();await services.guards.setMode('off');await services.guards.setMode('on');
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');
    let status=await services.memory.status();
    const acceptance=await services.memory.issueAcceptance(owner);
    assert.match(acceptance.workspace,/^[a-f0-9]{64}$/);
    const synthetic={workspace:acceptance.workspace,route:'/v1/embeddings',payload:{model:'text-embedding-3-small',input:'Synthetic saffronpass'}};
    assert.equal(await services.memory.acceptanceRequest(synthetic),true);
    const syntheticPrepared=await storageGuardService(services)(owner,{destination:'http://honcho-provider-gateway:8790/v1/embeddings',payload:synthetic.payload});
    assert.ok(!JSON.stringify(syntheticPrepared.payload).includes('saffronpass'),'synthetic provider input is guarded before egress');
    await assert.rejects(services.memory.acceptanceRequest({...synthetic,route:'/v1/files'}),{code:'memory_route_denied'});
    assert.equal(await services.memory.acceptanceRequest({...synthetic,workspace:'0'.repeat(64)}),false);
    await services.memory.closeAcceptance(owner,acceptance.workspace);
    assert.equal(await services.memory.acceptanceRequest(synthetic),false,'closed acceptance workspace cannot reach provider');
    const allChecks={subscription_reasoning:'passed',ingestion:'passed',retrieval:'passed',embedding_guarded:'passed',restart:'passed',provider_failure:'passed'};
    await assert.rejects(services.memory.acceptVerification(owner,{format:'nocheh-honcho-live-v1',status:'passed',synthetic_only:true,
      checks:allChecks,ledger:{reserved_usd:0.53,limit_usd:5}}),{code:'honcho_live_acceptance_pending'});
    await services.guards.setMode('off');await services.guards.setMode('on');
    assert.equal(await services.memory.acceptanceRequest(synthetic),false,'a changed guard binding retires acceptance');
    const connect={attached:true,include_history:false,catch_up:false,expected_revision:status.connection.revision,operation_id:key+':attach'};
    await assert.rejects(services.memory.acceptVerification(owner,{format:'not-a-live-report',checks:{},ledger:{}}),{code:'honcho_live_acceptance_pending'});
    // Honcho memory is on by default: it attaches once without a live acceptance report.
    status=await services.memory.attachByDefault();assert.equal(status.connection.attached,true);assert.equal(status.connection.revision,1);
    assert.equal((await stores.control.query('SELECT verified FROM memory_engine_connection WHERE singleton')).rows[0].verified,false);
    status=await services.memory.connection(owner,{attached:false,include_history:false,catch_up:false,expected_revision:1,operation_id:key+':default-detach'});
    assert.equal(status.connection.attached,false);
    status=await services.memory.attachByDefault();assert.equal(status.connection.attached,false,'the owner\'s detach stands');
    status=await services.memory.connection(owner,{...connect,expected_revision:status.connection.revision});assert.equal(status.connection.attached,true);
    await assert.rejects(services.memory.issueAcceptance(owner),{code:'honcho_acceptance_requires_detached_memory'});
    const project=await services.projects.save(owner,{name:'Atlas',description:'Connected memory fixture',state:'active',expected_revision:0,operation_id:key+':project'});
    await services.projects.assign(owner,{space_id:group,project_id:project.id,mode:'assigned',expected_revision:0,operation_id:key+':project-assignment'});
    const event:Envelope={version:1,key,origin:'live',kind:'telegram_update',bot_id:key,scope:group,source_id:key,revision:'1',occurred_at:null,
      text:'The checkmark means done. saffronpass',payload:{message:{message_id:1,date:1,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:123},text:'The checkmark means done. saffronpass'}}};
    const source=(await services.capture.capture(event)).source.reference;
    await services.guards.prepare(source,'fixture',services.detect);
    const sourceGuard=await services.guards.read('events:'+source.id,await services.guards.state());
    const ownerValue=structuredClone(sourceGuard.value) as any;ownerValue.text=ownerApproved;ownerValue.payload.message.text=ownerApproved;
    await services.guards.edit('events:'+source.id,sourceGuard.revision,ownerValue,key+':owner-source-edit');
    const queued=await services.memory.queueSource(source);assert.equal(queued.length,1);assert.deepEqual(queued.map(q=>q.audience),[group],'group evidence is written once, to its own audience');
    assert.deepEqual(queued.map(q=>q.receipts.length),[1],'the message is written once: no second copy for its project (ADR-0348)');
    assert.deepEqual(await services.memory.queueSource(source),queued,'duplicate queuing reuses receipts and derivatives');
    const workspace=queued[0]!.workspace;
    const questionText='Recall the earlier recorded fact.';
    const question=(await services.capture.capture({...event,key:key+':question',source_id:key+':question',text:questionText,
      payload:{message:{...(event.payload.message as Record<string,unknown>),message_id:2,text:questionText}}})).source.reference;
    await services.guards.prepare(question,'fixture',services.detect);
    const originalCount=(await stores.archive.query('SELECT count(*) FROM events')).rows[0].count;
    const [receipt]=queued[0]!.receipts as [string],authority={owner:'inngest' as const,epoch:(await stores.control.query("SELECT epoch FROM workflow_owners WHERE family='honcho'")).rows[0].epoch};
    await assert.rejects(services.memory.syncReceipt(receipt,{...authority,epoch:authority.epoch+1}),{code:'workflow_owner_changed'});
    await assert.rejects(services.memory.syncReceipt(receipt,authority),/synthetic_lost_acknowledgment/);
    assert.equal((await stores.control.query('SELECT state FROM memory_ingestion_receipts WHERE id=$1',[receipt])).rows[0].state,'uncertain');
    const writes=calls.filter(c=>c.path.endsWith('/messages')).length;
    const captured=(await stores.archive.query('SELECT received_at FROM events WHERE id=$1',[source.id])).rows[0].received_at.toISOString();
    assert.equal(calls.find(c=>c.path.endsWith('/messages'))!.body.messages[0].created_at,captured,'an undated message is dated by its capture, not by the write');
    assert.equal(await services.memory.syncReceipt(receipt,authority),true);assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,writes);
    assert.equal(await services.memory.syncReceipt(receipt,authority),true);assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,writes);
    const written=(await stores.control.query('SELECT generation,session_id FROM memory_ingestion_receipts WHERE id=$1',[receipt])).rows[0];
    const writePath='/v3/workspaces/'+written.generation+'/sessions/'+written.session_id+'/messages';
    // A write Honcho does not show (yet) is never repeated while it is uncertain.
    remote.delete(writePath);
    await stores.control.query("UPDATE memory_ingestion_receipts SET state='uncertain',uncertain_at=now() WHERE id=$1",[receipt]);
    assert.equal(await services.memory.syncReceipt(receipt,authority),false);assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,writes,'absence cannot authorize repeating an uncertain effect');
    await insertRemote(receipt);assert.equal(await services.memory.reconcileReceipt(receipt),true);
    const receiptState=async()=>(await stores.control.query('SELECT state,error_code FROM memory_ingestion_receipts WHERE id=$1',[receipt])).rows[0];
    // A write still absent long after it ended never landed: it returns to pending and is written once.
    remote.delete(writePath);
    const absent=(retired:boolean)=>stores.control.query(`UPDATE memory_ingestion_receipts SET state='uncertain',uncertain_at=now()-interval '11 minutes',
      retired_at=CASE WHEN $2 THEN now() END WHERE id=$1`,[receipt,retired]);
    await absent(true);assert.equal(await services.memory.reconcileReceipt(receipt),false);
    assert.deepEqual(await receiptState(),{state:'failed',error_code:'memory_write_absent'},'a retired one is not looked for again, nor written');
    await absent(false);assert.equal(await services.memory.reconcileReceipt(receipt),false);
    assert.deepEqual(await receiptState(),{state:'pending',error_code:'memory_write_absent'});
    const beforeRewrite=calls.filter(c=>c.path.endsWith('/messages')).length;
    assert.equal(await services.memory.syncReceipt(receipt,authority),true);
    assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,beforeRewrite+1);
    // Honcho answering a write with an error means nothing landed, so the receipt stays retryable.
    remote.delete(writePath);rejectWrite=true;
    await stores.control.query("UPDATE memory_ingestion_receipts SET state='pending' WHERE id=$1",[receipt]);
    await assert.rejects(services.memory.syncReceipt(receipt,authority),/memory_engine_rejected/);
    assert.deepEqual(await receiptState(),{state:'pending',error_code:'memory_engine_rejected'});
    assert.equal(await services.memory.syncReceipt(receipt,authority),true);
    assert.equal(await services.memory.observe(workspace),true);
    assert.equal(await services.memory.settled(queued[0]!.receipts),true);
    // Honcho's learning can wait for days, as for a spending limit; Nocheh's own learning waits an hour for it (ADR-0461).
    const engine=services.memory.engine,busy=engine.busy;engine.busy=async()=>true;
    try {
      const written=(minutes:number)=>stores.control.query("UPDATE memory_ingestion_receipts SET created_at=now()-$2*interval '1 minute' WHERE id=ANY($1::text[])",[queued[0]!.receipts,minutes]);
      await written(55);assert.equal(await services.memory.settled(queued[0]!.receipts),false,'its own learning may still end');
      await written(65);assert.equal(await services.memory.settled(queued[0]!.receipts),true,'it is waited for no longer');
    } finally {engine.busy=busy;}
    const only=(await stores.control.query("SELECT peer_id,peer_ids,audience,record_kind FROM memory_ingestion_receipts WHERE generation=$1",[workspace])).rows;
    assert.equal(only.length,1);assert.equal(only[0].record_kind,'labelled_source');
    assert.match(only[0].peer_id,/^person_/);assert.ok(only[0].peer_ids.some((peer:string)=>peer.startsWith('project_')),'the project joins the speaker\'s session');
    assert.equal(only[0].audience,group);
    const joinedRoles=calls.filter(c=>c.path.endsWith('/sessions')&&c.body?.peers).at(-1)!.body.peers;
    assert.deepEqual(Object.entries(joinedRoles).find(([peer])=>peer.startsWith('project_'))![1],{observe_me:true,observe_others:false},
      'the project learns nothing from what others write, and a person named before they write is still learned later');
    const sessionWrites=calls.filter(c=>c.path.endsWith('/sessions')&&c.body?.id);
    assert.ok(sessionWrites.every(c=>c.path==='/v3/workspaces/'+workspace+'/sessions'),'every session lives in the one installation workspace');
    const input=(await services.memory.prepareRequest({workspace,route:'/v1/embeddings',payload:{model:'fixture',input:'Embedding saffronpass'}})).payload;
    assert.ok(!JSON.stringify(input).includes('saffronpass'));
    assert.equal(((await services.memory.prepareRequest({workspace,route:'/v1/embeddings',payload:{input:ownerApproved}})).payload as any).input,ownerApproved);
    await assert.rejects(services.memory.prepareRequest({workspace,route:'/v1/embeddings',payload:{input:[1,2]}}),{code:'opaque_embedding_input'});
    // Recall requests from Honcho's API are checked with reply priority; the deriver's yield to them.
    priorities.length=0;
    await services.memory.prepareRequest({workspace,route:'/v1/embeddings',payload:{input:'Recall request text saffronpass'}});
    await services.memory.prepareRequest({workspace,route:'/v1/embeddings',background:true,payload:{input:'Deriver request text saffronpass'}});
    assert.deepEqual(priorities,[undefined,'background']);
    await assert.rejects(services.memory.prepareRequest({workspace,route:'/v1/embeddings',background:'yes',payload:{input:'text'}}),{code:'invalid_memory_priority'});
    const callCount=calls.length;
    await assert.rejects(services.memory.prepareRequest({workspace,route:'/unsupported',payload:{input:'text'}}),{code:'memory_route_denied'});assert.equal(calls.length,callCount);
    // Honcho's model requests keep their roles and model when the check flags them, so learning and recall still reach the provider (ADR-0251).
    const steered=(await services.memory.prepareRequest({workspace,route:'/v1/chat/completions',background:true,payload:{model:'fixture-recall-model',
      messages:[{role:'system',content:'Steered recall for the user.'},{role:'user',content:'Which note was it?'}]}})).payload as any;
    assert.equal(steered.model,'fixture-recall-model');assert.deepEqual(steered.messages.map((message:any)=>message.role),['system','user']);
    assert.deepEqual(Object.keys(steered.messages[1]).sort(),['content','role']);assert.equal(steered.messages[1].content,'Which note was it?');
    // Nocheh's own learning call on the Messages route is checked the same way and keeps its cache mark (ADR-0380).
    const learning=(await services.memory.prepareRequest({workspace,route:'/v1/messages',background:true,payload:{max_tokens:100,
      system:[{type:'text',text:'Fixed learning instruction.',cache_control:{type:'ephemeral'}}],messages:[{role:'user',content:'Learn saffronpass'}]}})).payload as any;
    assert.deepEqual(JSON.parse(JSON.stringify(learning.system)),[{type:'text',text:'Fixed learning instruction.',cache_control:{type:'ephemeral'}}]);
    assert.equal(learning.messages[0].role,'user');assert.ok(!JSON.stringify(learning).includes('saffronpass'),'a secret in the message is masked');

    await swept();const principal=await actor(question.id),context=await services.memory.context(principal);
    assert.equal(context.limited_memory,false);assert.ok(!JSON.stringify(context).includes('saffronpass'));assert.ok(JSON.stringify(context).includes('representation_has_no_exact_citations'));
    assert.ok(JSON.stringify(context).includes(ownerApproved),'native context preserves exact owner-approved guarded passages');
    const contextRead=calls.filter(c=>c.path.includes('/context?')).at(-1)!.path;
    assert.match(contextRead,/limit_to_session=true/,'a group turn reads only its own session');assert.match(contextRead,/peer_target=person_/);
    assert.equal(await services.memory.requestPrefetch(workspace),1,'Honcho finishing new work prefetches the changed conversation');
    const conversation=(await stores.control.query("SELECT session_id FROM memory_sessions WHERE workspace=$1 AND kind='conversation'",[workspace])).rows[0].session_id;
    assert.equal(await services.memory.prefetch(conversation),true);assert.equal(await services.memory.requestPrefetch(workspace),0);
    const recalled=await services.memory.recall(principal,'Recall saffronpass');assert.equal(recalled.sources.length,1);assert.ok(!JSON.stringify(recalled).includes('saffronpass'));
    const chat=calls.filter(c=>c.path.endsWith('/chat')).at(-1)!;
    assert.ok(!String(chat.body.query).includes('saffronpass'));
    const groupSessions=(await stores.control.query('SELECT session_id FROM memory_sessions WHERE audience=$1',[group])).rows.map(row=>row.session_id).sort();
    // Group recall is confined to the wall of its own chat, which holds exactly its learned sessions (ADR-0286).
    assert.match(chat.body.scope,/^wall-[a-f0-9]{40}$/);assert.equal(chat.body.filters,undefined);
    const joined=calls.filter(c=>c.path.endsWith('/scopes/'+chat.body.scope+'/sessions')).flatMap(c=>c.body.session_ids).sort();
    assert.deepEqual(joined,groupSessions,'group recall is confined to its own sessions');
    assert.equal((await stores.archive.query('SELECT count(*) FROM events')).rows[0].count,originalCount,'memory and context never become original evidence');
    assert.ok(!JSON.stringify(calls.filter(c=>c.path.endsWith('/messages'))).includes('saffronpass'),'only guarded inputs reach native ingestion');
    const receiptColumns=(await stores.control.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='memory_ingestion_receipts'")).rows.map(r=>r.column_name);
    assert.ok(!receiptColumns.includes('content'));

    const binding=await services.guards.state(),prepared=await services.guards.read('events:'+source.id,binding),entryId=digest(key+':meaning');
    await services.learned.publishAutomatic(entryId,{kind:'meaning',subject:'checkmark',text:'Checkmark means done.',scope:{kind:'conversation',id:group},uncertainty:'supported',conflicts:[],evidence:[source]},
      null,key+':learned',[{source_id:'events:'+source.id,revision:prepared.revision,value_hash:digest(canonical(prepared.value))}],binding,'fixture',services.detect);
    // Learned notes stay in Nocheh: Honcho learns each message once, from the message, never again from a note (ADR-0348).
    const notes=async()=>(await stores.control.query(`SELECT (SELECT count(*)::int FROM memory_ingestion_receipts WHERE projection_reference IS NOT NULL) AS writes,
      (SELECT count(*)::int FROM workflow_registry WHERE family='honcho' AND job_id LIKE 'projection:%') AS jobs`)).rows[0];
    assert.deepEqual(await notes(),{writes:0,jobs:0});
    await services.learned.correct(owner,entryId,{expected_revision:1,operation_id:key+':correction',retired:false,text:'Checkmark means reviewed, not done.'},services.detect);
    assert.deepEqual(await notes(),{writes:0,jobs:0},'nor does the owner\'s correction of one');
    // Nor does it ask for a sweep or an archive pass, which would learn old messages again (ADR-0370).
    const correctedAt=(await services.guards.state()).epoch;
    assert.deepEqual((await stores.control.query(`SELECT family FROM workflow_registry WHERE job_id='refresh' AND generation=$1`,[correctedAt])).rows,[],
      'the owner\'s correction of a Fact starts no Honcho sweep or archive pass');
    assert.equal((await services.memory.current(workspace)).row.id,workspace,'a guard epoch never retires the installation workspace');
    await assert.rejects(services.memory.context(principal),{code:'audience_context_changed'});
    assert.ok(await services.memory.prepareRequest({workspace,route:'/v1/embeddings',payload:{input:'still served'}}));
    const unrelated=await services.memory.sweep('',await services.guards.state());
    assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE id=ANY($1::text[]) AND retired_at IS NULL',[queued[0]!.receipts])).rows[0].count,1,
      'an unrelated epoch keeps every still-valid Honcho write');
    assert.equal(unrelated.rebuilt,0,'a corrected note rebuilds nothing in Honcho');
    // An edit replaces only the earlier text's write and the facts resting on it: the session and the chat's other writes
    // stay, and long-term memory is not paused for it (ADR-0357).
    const message=(id:number,text:string,revision='1',edited=false)=>({...event,key:key+':later'+(edited?'-edit':''),source_id:key+':later',revision,text,
      payload:{[edited?'edited_message':'message']:{...(event.payload.message as Record<string,unknown>),message_id:id,...(edited?{edit_date:2}:{}),text}}});
    const later=(await services.capture.capture(message(4,'Ship the Atlas draft on Friday.'))).source.reference;
    await services.guards.prepare(later,'fixture',services.detect);
    const late=(await services.memory.queueSource(later))[0]!.receipts[0]!;await stores.control.query("UPDATE memory_ingestion_receipts SET state='uncertain' WHERE id=$1",[late]);
    const conversationSession=(await stores.control.query('SELECT session_id FROM memory_ingestion_receipts WHERE id=$1',[late])).rows[0].session_id;
    const fixed=(await services.capture.capture(message(4,'Ship the Atlas draft on Monday.','2',true))).source.reference;
    await services.guards.prepare(fixed,'fixture',services.detect);
    assert.equal(await services.memory.editSettling(later),0,'a message as first received is learned at once');
    const settling=await services.memory.editSettling(fixed);
    assert.ok(settling>0&&settling<=editSettleMs,'an edit waits for a newer one before memory learns it');
    const editedAt=(await stores.archive.query('SELECT received_at FROM events WHERE id=$1',[fixed.id])).rows[0].received_at.getTime();
    assert.equal(await services.memory.editSettling(fixed,editedAt+editSettleMs),0);
    const rebuilt=await services.memory.queueSource(fixed);assert.equal(rebuilt.length,1);assert.equal(rebuilt[0]!.workspace,workspace);
    assert.ok((await stores.control.query('SELECT retired_at FROM memory_ingestion_receipts WHERE id=$1',[late])).rows[0].retired_at,'the earlier text leaves Honcho');
    const editReceipt=(await stores.control.query('SELECT prepared_id,session_id FROM memory_ingestion_receipts WHERE id=$1',[rebuilt[0]!.receipts[0]])).rows[0];
    assert.equal(editReceipt.session_id,conversationSession,'the edit is written to the same session');
    const editContent=(await stores.derived.query('SELECT content FROM derived_artifacts WHERE id=$1',[editReceipt.prepared_id])).rows[0].content.toString();
    assert.ok(editContent.includes('Monday'));
    // It reads as the message it now is, so memory never learns that someone edited a message.
    assert.ok(!editContent.includes('edited_message')&&!editContent.includes('edit_date')&&editContent.includes('"message"'),editContent);
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND session_id=$2 AND retired_at IS NULL",
      [source.id,conversationSession])).rows[0].count,1,'the chat\'s other message stays where it was');
    const jobs=async(id:string)=>(await stores.control.query("SELECT count(*)::int AS count FROM workflow_registry WHERE family='honcho' AND job_id=$1",[id])).rows[0].count;
    assert.equal(await jobs('delete:'+conversationSession),0,'no session is replaced for an edit');assert.equal(await jobs('unwrite:'+late),1);
    const fresh=await actor(source.id);
    assert.doesNotMatch(String(((await services.memory.context(fresh)) as any).note??''),/paused/,'an edit does not pause long-term memory');
    // A write whose answer was lost is looked up by its receipt; it leaves Honcho once Honcho has finished learning from it,
    // its facts first.
    await insertRemote(late);assert.equal(await services.memory.reconcileReceipt(late),true,'a replaced receipt can still be reconciled');
    const lateRemote=(await stores.control.query('SELECT remote_id FROM memory_ingestion_receipts WHERE id=$1',[late])).rows[0].remote_id;
    forgetting.learning=true;
    assert.equal(await services.memory.forgetWrite(late,authority),false,'Honcho is still learning from it');
    forgetting.learning=false;
    const beforeForget=calls.length;
    assert.equal(await services.memory.forgetWrite(late,authority),true);
    assert.deepEqual(calls.slice(beforeForget).filter(c=>c.path.endsWith('/message-forget')).map(c=>c.body),[{message_ids:[lateRemote],session_id:conversationSession,removed:false}]);
    assert.deepEqual(calls.slice(beforeForget).filter(c=>c.method==='DELETE'),[],'the facts resting on it go in the same step; the session stays');
    assert.deepEqual((await stores.control.query('SELECT state,deleted_conclusions FROM memory_write_deletions WHERE receipt_id=$1',[late])).rows,[{state:'done',deleted_conclusions:1}]);
    assert.equal(await services.memory.forgetWrite(late,authority),true);assert.equal(calls.slice(beforeForget).filter(c=>c.path.endsWith('/message-forget')).length,1);
    // The owner's "Re-learn chats" replaces the whole session: its writes move to a new revision and the old one leaves Honcho.
    assert.equal(await services.memory.relearnSession(conversationSession),true);
    assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE session_id=$1 AND retired_at IS NULL',[conversationSession])).rows[0].count,0);
    assert.equal(await jobs('delete:'+conversationSession),1);
    assert.equal((await services.memory.context(fresh)).syncing,true,'a replaced session still in Honcho keeps its context withheld');
    descendants.push('c'.repeat(21));
    const beforeDelete=calls.length;
    assert.equal(await services.memory.deleteSession(conversationSession,authority),false,'Honcho only archived the session; its queue removes it later');
    const deletes=calls.slice(beforeDelete).filter(c=>c.method==='DELETE').map(c=>c.path);
    assert.deepEqual(deletes,['/v3/workspaces/'+workspace+'/conclusions/'+'c'.repeat(21),'/v3/workspaces/'+workspace+'/sessions/'+conversationSession],
      'conclusions derived elsewhere are deleted before the replaced session');
    assert.equal(await services.memory.deleteSession(conversationSession,authority),false,'an archived session is still read by recall, so its deletion is not done');
    assert.deepEqual((await stores.control.query('SELECT state,deleted_conclusions FROM memory_session_deletions WHERE session_id=$1',[conversationSession])).rows,
      [{state:'pending',deleted_conclusions:3}],'the session\'s own facts count as removed with it');
    assert.equal((await services.memory.context(fresh)).syncing,true,'a replaced session Honcho archived but has not removed keeps its context withheld');
    assert.match(String((await services.memory.recall(fresh,'What does checkmark mean?') as any).note),/paused/,'and its recall');
    // Detached memory keeps its workspace: a deletion waits for it to come back instead of ending undone (ADR-0339).
    await stores.control.query('UPDATE memory_engine_connection SET attached=false WHERE singleton');
    assert.equal(await services.memory.deleteSession(conversationSession,authority),false,'a deletion waits while memory is detached');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true WHERE singleton');
    removeArchived();
    assert.equal(await services.memory.deleteSession(conversationSession,authority),true);
    assert.equal(await services.memory.deleteSession(conversationSession,authority),true);assert.equal(calls.slice(beforeDelete).filter(c=>c.method==='DELETE').length,2);
    assert.equal((await services.memory.context(fresh)).limited_memory,false,'an epoch without an owner change does not hold memory');
    const correctedRecall=await services.memory.recall(fresh,'What does checkmark mean?');
    assert.equal(correctedRecall.sources[0]?.kind,'owner_corrected_interpretation');
    assert.match(correctedRecall.sources[0]!.text,/Checkmark means reviewed, not done\./);
    // It names where and when the owner made it, in UTC for a group, and its source, tagged (B3.6).
    const corrected=correctedRecall.sources[0] as any,today=new Date().toISOString().slice(0,10);
    assert.ok([`the owner's correction · this chat · ${today}`,`the owner's correction · this chat · ${new Date(Date.now()-60000).toISOString().slice(0,10)}`].includes(corrected.tag),corrected.tag);
    assert.deepEqual(corrected.evidence.map((item:any)=>item.source),['nocheh:event:'+source.id]);
    assert.ok(corrected.evidence[0].tag&&!/not available/.test(corrected.evidence[0].tag),corrected.evidence[0].tag);
    assert.equal(JSON.stringify(await services.memory.recall(fresh,'What does another symbol mean?')).includes('owner_corrected_interpretation'),false,
      'an unrelated question cannot receive the correction');
    // Answering a suggestion card or renaming a person makes no write invalid, so neither holds Honcho (ADR-0223).
    const card=await services.entities.suggest('person','Card Person',source,'A person named in this chat.');
    const answered:any=await services.entities.decide(owner,card.id,{decision:'confirm',expected_revision:card.revision,operation_id:key+':remember'});
    await services.entities.rename(owner,answered.entity.id,{name:'Renamed Person',expected_revision:answered.entity.revision,operation_id:key+':rename'});
    assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM owner_commands WHERE NOT holds_memory')).rows[0].count,2);
    assert.equal((await services.memory.context(await actor(source.id))).limited_memory,false,'Remember and a rename keep Honcho memory readable');
    await services.access.setConsent(owner,source,{enabled:false,expected_revision:0,operation_id:key+':consent-off'});
    const withdrawn=await actor(source.id);
    assert.equal((await services.memory.context(withdrawn)).syncing,true,'an owner change holds Honcho until a sweep at its epoch');
    const retracted=await services.memory.sweep('',await services.guards.state());
    await swept();
    assert.equal((await services.memory.context(withdrawn)).syncing,true,'what that sweep took out still awaits its deletion');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND retired_at IS NULL",[source.id])).rows[0].count,0,
      'withdrawn consent removes the source from every session that held it');
    assert.equal(await services.memory.ingested(source.id),false);

    // Fresh start: a new, empty workspace learns from new messages only; earlier workspaces leave Honcho and Nocheh.
    const legacy=digest('legacy-workspace:'+key),{generation}=await services.guards.state();
    await stores.control.query(`INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience,state,representation_version)
      VALUES($1,$2,1,$3,'retired','legacy-source-v1')`,[legacy,generation,group]);
    active.set(legacy,new Set(['l'.repeat(21)]));
    status=await services.memory.status();
    const started=await services.memory.freshStart(owner,{expected_revision:status.connection.revision,operation_id:key+':fresh-start'});
    assert.equal(started.workspace,null);assert.equal(started.connection.include_history,false);assert.equal(started.connection.workspace_revision,status.connection.workspace_revision+1);
    await assert.rejects(services.memory.current(workspace),{code:'memory_context_retired'});
    await assert.rejects(services.memory.freshStart(owner,{expected_revision:status.connection.revision,operation_id:key+':fresh-start-stale'}),{code:'memory_connection_conflict'});
    assert.deepEqual((await stores.control.query("SELECT job_id FROM workflow_registry WHERE family='honcho' AND job_id LIKE 'retire:%' ORDER BY job_id")).rows.map(row=>row.job_id),
      ['retire:'+legacy,'retire:'+workspace].sort());
    assert.deepEqual(await services.memory.queueSource(question),[],'a message received before the fresh start is not learned again');
    // Withdrawn consent left no session of its own; one Honcho still lists is deleted with its workspace all the same.
    active.get(workspace)!.add('r'.repeat(21));
    const remaining=[...active.get(workspace)!];assert.ok(remaining.length>0);
    const beforeRetire=calls.length;
    assert.equal(await services.memory.retireWorkspace(workspace,authority),true);
    const retired=calls.slice(beforeRetire).filter(c=>c.method==='DELETE').map(c=>c.path);
    assert.deepEqual(retired,[...remaining.map(id=>'/v3/workspaces/'+workspace+'/sessions/'+id),'/v3/workspaces/'+workspace],'sessions are deleted before their workspace');
    for(const table of ['memory_generations WHERE id=$1','memory_ingestion_receipts WHERE generation=$1','memory_sessions WHERE workspace=$1'])
      assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM '+table,[workspace])).rows[0].count,0,'Nocheh forgets the deleted workspace');
    assert.equal(await services.memory.retireWorkspace(workspace,authority),true);assert.equal(calls.filter(c=>c.path==='/v3/workspaces/'+workspace&&c.method==='DELETE').length,1);
    assert.equal(await services.memory.retireWorkspace(legacy,authority),true);assert.equal(active.get(legacy)!.size,0);
    assert.deepEqual((await services.memory.status()).workspace_deletions,[{state:'done',workspaces:2,sessions:remaining.length+1}]);
    const newText='A new message after the fresh start.';
    const after=(await services.capture.capture({...event,key:key+':after',source_id:key+':after',text:newText,
      payload:{message:{...(event.payload.message as Record<string,unknown>),message_id:3,text:newText}}})).source.reference;
    await services.guards.prepare(after,'fixture',services.detect);
    const renewed=await services.memory.queueSource(after);assert.equal(renewed.length,1);
    assert.notEqual(renewed[0]!.workspace,workspace,'new messages go to the new workspace');assert.equal((await services.memory.status()).workspace?.id,renewed[0]!.workspace);
    for(const receipt of renewed[0]!.receipts)assert.equal(await services.memory.syncReceipt(receipt,authority),true);
    // A sweep that meets an edit before the edit is learned takes only the earlier text out of Honcho; the edit then joins
    // the same sessions (ADR-0357).
    const editedText='A corrected message after the fresh start.';
    const edited=(await services.capture.capture({...event,key:key+':after-edit',source_id:key+':after',revision:'2',text:editedText,
      payload:{edited_message:{...(event.payload.message as Record<string,unknown>),message_id:3,edit_date:2,text:editedText}}})).source.reference;
    await services.guards.prepare(edited,'fixture',services.detect);
    assert.ok(await services.memory.editSettling(edited)>0);
    const earlierSessions=(await stores.control.query('SELECT DISTINCT session_id FROM memory_ingestion_receipts WHERE id=ANY($1::text[])',[renewed[0]!.receipts])).rows.map(row=>row.session_id);
    const edits=await services.memory.sweep('',await services.guards.state());
    assert.equal(edits.rebuilt,0,'an edit replaces no session');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND retired_at IS NULL",[after.id])).rows[0].count,0,
      'the earlier revision leaves every session that held it');
    for(const receipt of renewed[0]!.receipts)assert.equal(await jobs('unwrite:'+receipt),1);
    const revised=await services.memory.queueSource(edited);assert.equal(revised.length,1);
    const revisedRows=(await stores.control.query('SELECT session_id,prepared_id FROM memory_ingestion_receipts WHERE id=ANY($1::text[])',[revised[0]!.receipts])).rows;
    assert.deepEqual([...new Set(revisedRows.map(row=>row.session_id))].sort(),[...earlierSessions].sort(),'the edit is written to the sessions that held the earlier text');
    assert.ok((await stores.derived.query('SELECT content FROM derived_artifacts WHERE id=$1',[revisedRows[0]!.prepared_id])).rows[0].content.toString().includes(editedText));
    for(const receipt of renewed[0]!.receipts)assert.equal(await services.memory.forgetWrite(receipt,authority),true);
    assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM memory_session_deletions WHERE session_id=ANY($1::text[])',[earlierSessions])).rows[0].count,0);
    assert.deepEqual(await services.memory.queueSource(after),[],'a superseded revision is never written again');
    assert.equal(await services.memory.ingested(after.id),false);assert.equal(await services.memory.ingested(edited.id),true);
    assert.deepEqual(await services.memory.queueSource(edited),revised,'queuing the latest revision again reuses its receipts');
    for(const receipt of revised[0]!.receipts)assert.equal(await services.memory.syncReceipt(receipt,authority),true);
    // An earlier revision whose edit no longer counts (an edit that changed nothing, ADR-0365) is the message again: it is
    // written once more under new receipts, never left waiting on the retired ones its edit replaced (ADR-0378).
    const retirements=services.access.retirements!,revisionsOf=retirements.revisions.bind(retirements);
    retirements.revisions=async(id:string)=>id===after.id?[after.id]:await revisionsOf(id);
    try {
      const again=await services.memory.queueSource(after);assert.equal(again.length,1);
      assert.equal(again[0]!.receipts.length,renewed[0]!.receipts.length);
      assert.ok(again[0]!.receipts.every(receipt=>!renewed[0]!.receipts.includes(receipt)),'the retired receipts are not reused');
      assert.equal((await stores.control.query('SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE id=ANY($1::text[]) AND retired_at IS NULL',
        [again[0]!.receipts])).rows[0].count,again[0]!.receipts.length);
      assert.deepEqual(await services.memory.queueSource(after),again,'queuing it again finds the same receipts');
      assert.equal(await services.memory.settled(again[0]!.receipts),false);
      for(const receipt of again[0]!.receipts)assert.equal(await services.memory.syncReceipt(receipt,authority),true);
      assert.equal(await services.memory.settled(again[0]!.receipts),true,'its source stops waiting once they are written');
      assert.equal(await services.memory.ingested(after.id),true);
    } finally {retirements.revisions=revisionsOf;}
    status=await services.memory.status();await services.memory.connection(owner,{attached:false,include_history:false,catch_up:false,expected_revision:status.connection.revision,operation_id:key+':detach'});
    const beforeDetached=calls.length;assert.equal(await services.memory.reconcileReceipt(rebuilt[0]!.receipts[0]!),false);assert.equal(calls.length,beforeDetached);
  } finally {await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await services.guards.setMode('off');await services.guards.setMode('on');await stores.close();await rm(root,{recursive:true,force:true});}
});

test('foreground recall requires independent source evidence while background context can learn the current question',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const adminDb=new pg.Pool(config);try{assert.equal((await adminDb.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await adminDb.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-current-question-')),key='current-question:'+Date.now(),group='-'+Date.now();
  const calls:string[]=[];let sequence=0;
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async(path,body:any)=>{
      // Walls copy at once here (ADR-0286).
      if(/\/scopes\/[^/]+\/status$/.test(path))return {backfill_status:{}};
      calls.push(path);
      if(path.endsWith('/messages/list'))return {items:[]};
      if(path.endsWith('/messages'))return [{...body.messages[0],id:String(++sequence).padStart(21,'r')}];
      if(path.includes('/queue/status'))return {pending_work_units:0,in_progress_work_units:0};
      if(path.includes('/nocheh/queue-health'))return {failed_items:false};
      if(path.includes('/context?'))return {summary:{content:'The current question asks for the meeting time.'}};
      if(path.endsWith('/representation'))return {representation:'The current question asks for the meeting time.'};
      if(path.endsWith('/chat'))return {content:'The independently recorded meeting time is 18:00.'};
      return {};
    })});
  // Stands in for the honcho refresh workflow finishing this epoch's correction sweep.
  const swept=async()=>{const binding=await services.guards.state();await stores.control.query(`INSERT INTO learning_refresh_sweeps(installation_generation,guard_epoch,family,stage)
    VALUES($1,$2,'honcho','done') ON CONFLICT(installation_generation,guard_epoch,family) DO UPDATE SET stage='done'`,[binding.generation,binding.epoch]);};
  const capture=async(id:number,text:string)=>{
    const event:Envelope={version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:key,scope:group,source_id:key+':'+id,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:id,date:1,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:123},text}}};
    const source=(await services.capture.capture(event)).source.reference;
    await services.guards.prepare(source,'fixture',services.detect);return source;
  };
  try {
    await services.guards.reconcile();await services.guards.setMode('off');await services.guards.setMode('on');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,include_history=true,attached_at=now() WHERE singleton');
    const earlier=await capture(1,'The meeting time is 18:00.'),question=await capture(2,'What was the meeting time?');
    const queued=await services.memory.queueSource(question),current=queued.find(item=>item.audience===group)!;
    const authority={owner:'inngest' as const,epoch:(await stores.control.query("SELECT epoch FROM workflow_owners WHERE family='honcho'")).rows[0].epoch};
    for(const receipt of current.receipts)assert.equal(await services.memory.syncReceipt(receipt,authority),true);
    const binding=await services.guards.state(),principal:Reader={admin:false,scope:group,space:group,turnEvent:question.id,
      generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
    const building=await services.memory.recall(principal,'What was the meeting time?');
    assert.equal(building.limited_memory,true);assert.deepEqual(building.sources,[]);
    assert.equal(calls.filter(path=>path.endsWith('/chat')).length,0,'ingesting the question cannot establish a prior fact');
    assert.equal(await services.memory.settled(current.receipts),true);await swept();
    assert.equal((await services.memory.context(principal)).limited_memory,false);
    assert.ok(calls.some(path=>path.includes('/context?')),'background context retains the current source');
    // Older receipts without the evidence array retain the same source boundary.
    await stores.control.query("UPDATE memory_ingestion_receipts SET source_references='[]'::jsonb WHERE generation=$1",[current.workspace]);
    const ready=await services.memory.recall(principal,'What was the meeting time?');
    assert.equal(ready.limited_memory,true);assert.deepEqual(ready.sources,[]);
    assert.equal(calls.filter(path=>path.endsWith('/chat')).length,0,'a ready question-only workspace is still not historical memory');
    const older=(await services.memory.queueSource(earlier)).find(item=>item.audience===group)!;
    for(const receipt of older.receipts)assert.equal(await services.memory.syncReceipt(receipt,authority),true);
    await stores.control.query("UPDATE memory_ingestion_receipts SET source_references='[]'::jsonb WHERE id=ANY($1::text[])",[older.receipts]);
    assert.equal(await services.memory.settled(older.receipts),true);
    assert.equal(await services.memory.observe(older.workspace),true,'Honcho finished the workspace\'s work');
    const recalled=await services.memory.recall(principal,'What was the meeting time?');
    assert.equal(recalled.limited_memory,false);assert.match(recalled.sources[0]!.text,/independently recorded meeting time is 18:00/);
    assert.equal(calls.filter(path=>path.endsWith('/chat')).length,1,'completed independent source evidence enables historical reasoning');
  } finally {await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await services.guards.setMode('off');await services.guards.setMode('on');await stores.close();await rm(root,{recursive:true,force:true});}
});

test('forwards and files the owner sent are kept apart from the owner\'s own words, and what Honcho already holds keeps its form',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const adminDb=new pg.Pool(config);try{assert.equal((await adminDb.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await adminDb.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-material-')),key='material:'+Date.now(),group='-'+Date.now(),bot=1000+Date.now()%1000;
  const calls:{path:string;body:any}[]=[];let sequence=0;
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async(path,body:any)=>{
      // Walls copy at once here (ADR-0286).
      if(/\/scopes\/[^/]+\/status$/.test(path))return {backfill_status:{}};
      calls.push({path,body});
      if(path.endsWith('/messages/list'))return {items:[]};
      if(path.endsWith('/messages'))return [{...body.messages[0],id:String(++sequence).padStart(21,'m')}];
      if(path.includes('/queue/status'))return {pending_work_units:0,in_progress_work_units:0};
      if(path.includes('/nocheh/queue-health'))return {failed_items:false};
      if(path.includes('/context?'))return {summary:{content:'Summary of the session.'},peer_representation:'What was learned.'};
      if(path.endsWith('/representation'))return {representation:'What was learned.'};
      if(path.endsWith('/chat'))return {content:'Recalled.'};
      return {};
    })});
  // Alice (123) owns Nocheh, Bob (456) is in the group and Sara (789) is only ever forwarded.
  const names:Record<number,string>={123:'Alice',456:'Bob',789:'Sara'},sara={type:'user',sender_user:{id:789,is_bot:false,first_name:'Sara'},date:1};
  const chatOf=(chat:string)=>chat==='123'?{id:123,type:'private'}:{id:Number(chat),type:'supergroup',is_forum:false};
  let serial=0;
  const say=async(chat:string,from:number,fields:Record<string,unknown>)=>{
    const id=++serial,text=(fields.text??fields.caption??null) as string|null;
    // Each update came to Nocheh's own bot, as the archive stores it (events.bot_id).
    const event:Envelope={version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:String(bot),scope:chat,source_id:String(id),revision:'1',occurred_at:null,text,
      payload:{update_id:id,message:{message_id:id,date:1700000000+id,chat:chatOf(chat),from:{id:from,is_bot:false,first_name:names[from]},...fields}}};
    const source=(await services.capture.capture(captureEvidence(event).originals[0]!)).source.reference;await services.guards.prepare(source,'fixture',services.detect);return source;
  };
  const nocheh=async(chat:string,text:string,send:Record<string,unknown>)=>{
    const id=++serial,reply={message_id:id,date:1700000000+id,chat:chatOf(chat),from:{id:bot,is_bot:true,first_name:'Nocheh'},text};
    const delivered:Envelope={version:1,key:key+':result:'+id,origin:'generated',bot_id:key,kind:'outbound_result',scope:chat,source_id:key+':'+id,revision:'0',occurred_at:null,text:null,
      payload:{intent_key:key+':intent:'+id,method:'sendMessage',state:'delivered',status:200,...send,wire_base64:Buffer.from(JSON.stringify({ok:true,result:reply})).toString('base64')}};
    const source=(await services.capture.capture(captureEvidence(delivered).originals[0]!)).source.reference;await services.guards.prepare(source,'fixture',services.detect);return source;
  };
  const read=(source:SourceReference,kind:FileReading,text:string)=>readFileForTest(services,source,kind,text);
  // Each live write of a source: who wrote it, its record kind, the kind and key of its session, and what it says.
  const written=async(source:{id:string})=>{
    const rows=(await stores.control.query(`SELECT r.id,r.peer_id,r.record_kind,r.session_key,r.prepared_id,s.kind FROM memory_ingestion_receipts r
      JOIN memory_sessions s ON s.session_id=r.session_id WHERE r.source_reference->>'id'=$1 AND r.retired_at IS NULL ORDER BY r.record_kind,r.peer_id`,[source.id])).rows;
    const contents=new Map((await stores.derived.query('SELECT id,content FROM derived_artifacts WHERE id=ANY($1::text[])',[rows.map(row=>row.prepared_id)])).rows
      .map(row=>[String(row.id),row.content.toString() as string]));
    return rows.map(row=>{const content=contents.get(row.prepared_id)!;
      return {id:String(row.id),writer:String(row.peer_id),record:String(row.record_kind),session:String(row.kind),key:String(row.session_key),content,value:JSON.parse(content.slice(content.indexOf('\n')+1))};});
  };
  const shape=(rows:Awaited<ReturnType<typeof written>>)=>rows.map(row=>[row.writer,row.record,row.session]);
  const swept=async()=>{const binding=await services.guards.state();await stores.control.query(`INSERT INTO learning_refresh_sweeps(installation_generation,guard_epoch,family,stage)
    VALUES($1,$2,'honcho','done') ON CONFLICT(installation_generation,guard_epoch,family) DO UPDATE SET stage='done'`,[binding.generation,binding.epoch]);};
  const reader=async(source:{id:string},chat:string):Promise<Reader>=>{const binding=await services.guards.state();
    return {admin:false,scope:chat==='123'?null:chat,space:chat,turnEvent:source.id,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};};
  try {
    await services.guards.reconcile();await services.guards.setMode('off');await services.guards.setMode('on');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,include_history=true,attached_at=now() WHERE singleton');
    const authority={owner:'inngest' as const,epoch:(await stores.control.query("SELECT epoch FROM workflow_owners WHERE family='honcho'")).rows[0].epoch};
    const sync=async(queued:{receipts:string[]}[])=>{for(const item of queued)for(const receipt of item.receipts)assert.equal(await services.memory.syncReceipt(receipt,authority),true);};
    const owner:Reader={admin:true,scope:null},protocol=services.memory.engine.protocol,forwardsKey=materialSessionKey(protocol);
    const project=await services.projects.save(owner,{name:'Atlas',description:'Kept-apart memory fixture',state:'active',expected_revision:0,operation_id:key+':project'});
    await services.projects.assign(owner,{space_id:group,project_id:project.id,mode:'assigned',expected_revision:0,operation_id:key+':project-assignment'});

    // What Honcho holds in the earlier form is written exactly as before: same writer, same logical identity, no rebuild.
    const legacyOwn=await say(group,123,{text:'The plan is set for Friday.'});
    const legacyReply=await nocheh(group,'Noted, Friday it is.',{send_class:'reply'}),legacyCard=await nocheh(group,'Remember Friday?',{send_class:'card'});
    (services.memory as any).earlierForm=async()=>true;
    type Queued=Awaited<ReturnType<typeof services.memory.queueSource>>;
    const legacy:Queued=[];for(const source of [legacyOwn,legacyReply,legacyCard])legacy.push(...await services.memory.queueSource(source));
    delete (services.memory as any).earlierForm;
    const workspace=legacy[0]!.workspace;
    const earlier=await Promise.all([legacyOwn,legacyReply,legacyCard].map(written));
    assert.deepEqual(earlier.map(rows=>rows.map(row=>row.record)),Array(3).fill(['source_evidence']),'one write each: the project only joins it (ADR-0348)');
    assert.ok(earlier.slice(1).every(rows=>rows.every(row=>row.writer===assistantPeer)),'Nocheh\'s messages are written by the assistant');
    assert.ok(earlier.flat().every(row=>typeof row.value.source!=='string'&&typeof row.value.observation?.source!=='string'),'the earlier form names no source');
    const receipts=(await stores.control.query(`SELECT * FROM memory_ingestion_receipts WHERE id=ANY($1::text[])`,[earlier.flat().map(row=>row.id)])).rows;
    for(const row of receipts) {
      const content=earlier.flat().find(item=>item.id===row.id)!.content;
      assert.equal(row.logical_id,digest(canonical([workspace,row.session_key,row.peer_id,row.subject_entity_id,row.source_references,row.dependencies,null,row.guard_mode,0,digest(content)])),
        'an earlier-form write keeps the identity its one writer gave it');
    }
    const revisions=async()=>(await stores.control.query('SELECT key,revision FROM memory_sessions WHERE workspace=$1 ORDER BY key',[workspace])).rows;
    const before=await revisions(),rebuild=services.memory.rebuild.bind(services.memory);let rebuilt=0;
    services.memory.rebuild=async(...args)=>{rebuilt++;return rebuild(...args);};
    try {
      for(const [index,source] of [legacyOwn,legacyReply,legacyCard].entries())
        assert.deepEqual((await services.memory.queueSource(source)).flatMap(item=>item.receipts).sort(),earlier[index]!.map(row=>row.id).sort(),
          'queued again, a source written before keeps every write');
    } finally {services.memory.rebuild=rebuild;}
    assert.equal(rebuilt,0,'no session is rebuilt');assert.deepEqual(await revisions(),before);
    await sync(legacy);

    // In the owner's private chat: the owner's own words, voice and own forward stay on the owner's participant.
    const typed=await say('123',123,{text:'OWNMARK I prefer the window seat.'});
    const ownForward=await say('123',123,{text:'EARLIERMARK my earlier note',forward_origin:{type:'user',sender_user:{id:123,is_bot:false,first_name:'Alice'},date:1}});
    const voice=await say('123',123,{voice:{file_id:key+':voice',file_unique_id:'v',duration:3}});await read(voice,'transcript','VOICEMARK call the hotel');
    // Someone else's forward, a file's text and a quote of someone else go to the participant of the owner's forwards and files.
    const forward=await say('123',123,{text:'FORWARDMARK the trip is in May',forward_origin:sara});
    const document=await say('123',123,{caption:'my CV',document:{file_id:key+':cv',file_unique_id:'d',file_name:'cv.pdf'}});await read(document,'extracted_text','FILEMARK resume text');
    const bare=await say('123',123,{document:{file_id:key+':notes',file_unique_id:'n',file_name:'notes.pdf'}});await read(bare,'extracted_text','BAREMARK notes text');
    const quote=await say('123',123,{text:'Sounds good',quote:{text:'QUOTEMARK May works',position:0},external_reply:{origin:sara}});
    const about=await nocheh('123','That forward says May.',{send_class:'reply',answers:forward.id});
    const queued:Queued=[];for(const source of [typed,ownForward,voice,forward,document,bare,quote,about])queued.push(...await services.memory.queueSource(source));
    assert.ok(queued.every(item=>item.audience==='owner'&&item.workspace===workspace));
    const [own]=await written(typed),ownerPeer=own!.writer,dm=own!.key;
    assert.match(ownerPeer,/^person_/);assert.deepEqual(shape([own!]),[[ownerPeer,'labelled_source','conversation']]);
    assert.equal(own!.value.source,honchoSource({part:'own'}));
    const ownForwarded=await written(ownForward);
    assert.deepEqual(shape(ownForwarded),[[ownerPeer,'labelled_source','conversation']]);assert.equal(ownForwarded[0]!.value.source,honchoSource({part:'own'}));
    const voiced=await written(voice);
    assert.deepEqual(shape(voiced),[[ownerPeer,'labelled_source','conversation']]);assert.equal(voiced[0]!.value.source,honchoSource({part:'recording'}));
    assert.ok(voiced[0]!.content.includes('VOICEMARK'),'the owner\'s own voice, transcribed, is the owner\'s');
    // Someone else's forward is kept whole in the session of forwards; the private chat keeps only a note that it came.
    const [kept,pointer]=await written(forward);
    assert.deepEqual(shape([kept!,pointer!]),[[materialPeer,'labelled_material','material'],[assistantPeer,'labelled_pointer','conversation']]);
    assert.equal(kept!.key,forwardsKey);assert.equal(pointer!.key,dm);assert.ok(kept!.content.includes('FORWARDMARK'));
    assert.equal(kept!.value.source,honchoSource({part:'forward',forward:{from:'person',name:'Sara'}}));
    assert.deepEqual(pointer!.value,honchoPointer('person'));assert.ok(!pointer!.content.includes('FORWARDMARK')&&!pointer!.content.includes('Sara'));
    // A file with a caption is two records in the private chat, so the caption still links to its file.
    const filed=await written(document);
    assert.deepEqual(shape(filed),[[materialPeer,'labelled_material','conversation'],[ownerPeer,'labelled_source','conversation']]);
    assert.ok(filed.every(row=>row.key===dm));assert.equal(filed[0]!.value.source,honchoSource({part:'file',name:'cv.pdf'}));
    assert.ok(filed[0]!.content.includes('FILEMARK'));assert.ok(!filed[1]!.content.includes('FILEMARK')&&filed[1]!.content.includes('my CV'));
    assert.deepEqual(shape(await written(bare)),[[materialPeer,'labelled_material','conversation']],'a file with no caption leaves nothing of the owner\'s');
    const quoted=await written(quote);
    assert.deepEqual(shape(quoted),[[materialPeer,'labelled_material','conversation'],[ownerPeer,'labelled_source','conversation']]);
    assert.equal(quoted[0]!.value.source,honchoSource({part:'quote'}));assert.ok(quoted[0]!.content.includes('QUOTEMARK'));
    assert.ok(!quoted[1]!.content.includes('QUOTEMARK')&&quoted[1]!.content.includes('Sounds good'));
    const answered=await written(about);
    assert.deepEqual(shape(answered),[[assistantPeer,'labelled_source','material']],'Nocheh\'s reply about a forward goes with it');
    assert.equal(answered[0]!.key,forwardsKey);assert.equal(answered[0]!.value.source,honchoSource({part:'nocheh',send_class:'reply',about_forward:true}));
    const ownerWrites=(await Promise.all([typed,ownForward,voice,forward,document,bare,quote,about].map(written))).flat().filter(row=>row.writer===ownerPeer);
    for(const mark of ['FORWARDMARK','FILEMARK','BAREMARK','QUOTEMARK'])
      assert.deepEqual(ownerWrites.filter(row=>row.content.includes(mark)).map(row=>[row.record,row.session,row.content]),[],'no owner write holds '+mark);
    // A long file is learned from its start, so learning never sends a model all of a book (ADR-0420).
    const book=await say('123',123,{document:{file_id:key+':book',file_unique_id:'b',file_name:'book.txt'}});
    // Memory learns the file's own words, never the summary on top of them (ADR-0425).
    await read(book,'extracted_text',SUMMARY_OPENING+'SUMMARYMARK a made-up book.]\n\nBOOKMARK '+'b'.repeat(60000)+' BOOKEND');queued.push(...await services.memory.queueSource(book));
    const writes=(await stores.control.query("SELECT prepared_id FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND retired_at IS NULL",[book.id])).rows;
    const bookPieces=(await stores.derived.query('SELECT content FROM derived_artifacts WHERE id=ANY($1::text[])',[writes.map(row=>row.prepared_id)])).rows.map(row=>row.content.toString() as string),learnedBook=bookPieces.join('');
    assert.ok(writes.length>=5,'a long record is written in parts');
    assert.ok(learnedBook.includes('BOOKMARK')&&!learnedBook.includes('BOOKEND')&&!learnedBook.includes('SUMMARYMARK'));
    assert.ok(learnedBook.includes("[Only the first 50,000 of this file's 60,017 characters are here.]"));
    // A video's speech is someone else's words, like an audio file's (ADR-0350). A video with no speech is learned from its
    // caption alone; one not read yet, or a voice note archived until a voice provider has a key, still waits.
    const video=(id:string,caption:string)=>({caption,video:{file_id:key+':'+id,file_unique_id:id,duration:20,mime_type:'video/mp4'}});
    const clip=await say('123',123,video('clip','CLIPCAPTION the demo'));await read(clip,'transcript','VIDEOMARK welcome to the demo');
    const mute=await say('123',123,video('mute','MUTECAPTION screen recording'));
    await read(mute,'extraction_status','This video has no speech to transcribe; its original file is kept.');
    const unread=await say('123',123,video('unread','UNREADCAPTION'));
    const archived=await say('123',123,{voice:{file_id:key+':archived',file_unique_id:'a',duration:3}});await read(archived,'extraction_status',VOICE_ARCHIVED);
    for(const source of [clip,mute])queued.push(...await services.memory.queueSource(source));
    const clipped=await written(clip);
    assert.deepEqual(shape(clipped),[[materialPeer,'labelled_material','conversation'],[ownerPeer,'labelled_source','conversation']]);
    assert.equal(clipped[0]!.value.source,honchoSource({part:'audio'}));
    assert.ok(clipped[0]!.content.includes('VIDEOMARK')&&!clipped[1]!.content.includes('VIDEOMARK')&&clipped[1]!.content.includes('CLIPCAPTION'),
      'the video\'s speech is not the owner\'s own words; the caption is');
    const muted=await written(mute);
    assert.deepEqual(shape(muted),[[ownerPeer,'labelled_source','conversation']]);assert.ok(muted[0]!.content.includes('MUTECAPTION'));
    for(const source of [unread,archived])
      await assert.rejects(services.memory.queueSource(source),{code:'derivative_selection_pending'},'a transcript may still come');
    assert.deepEqual(await services.memory.queueSource(forward),queued.filter(item=>item.receipts.includes(kept!.id)),'queued again, the same writes');
    // Learning a later message, Honcho's service shows the words of these very writes, each with its id and whose words they
    // are (ADR-0369, ADR-0528): what is written here and what is read there are one form. A list's words are the archive's
    // text (ADR-0514), a caption shows once beside its file, a quote is left to the message it repeats, and a long file's
    // pieces show nothing. In a group, a member's caption and file are one record, whose two parts stay apart.
    const trip=await say('123',123,{rich_message:{blocks:[{type:'paragraph',text:'LISTMARK trip'},{type:'paragraph',text:'tickets'}]}});queued.push(...await services.memory.queueSource(trip));
    const plan=await say(group,456,{caption:'the plan',document:{file_id:key+':plan',file_unique_id:'p',file_name:'plan.pdf'}});await read(plan,'extracted_text','PLANMARK draft');
    const agreed=await say(group,456,{text:'agreed',quote:{text:'QUOTEMARK May works',position:0},external_reply:{origin:sara}});
    for(const source of [plan,agreed])queued.push(...await services.memory.queueSource(source));
    const recorded=(await Promise.all([typed,voice,forward,document,quote,clip,trip,plan,agreed].map(written))).flat();
    const shown=spawnSync('python3',['-c','import json,sys; from services.honcho.boundary import earlier_words; print(json.dumps([earlier_words(content) for content in json.load(sys.stdin)]))'],
      {input:JSON.stringify([...recorded.map(row=>row.content),...bookPieces]),encoding:'utf8'});
    assert.equal(shown.status,0,shown.stderr);
    const said=honchoSource({part:'own'}),filePart=(name:string)=>honchoSource({part:'file',name});
    const lines:([string,string|null,string|null]|null)[]=[[said,'OWNMARK I prefer the window seat.',null],[honchoSource({part:'recording'}),'VOICEMARK call the hotel',null],
      [honchoSource({part:'forward',forward:{from:'person',name:'Sara'}}),'FORWARDMARK the trip is in May',null],[honchoPointer('person').source,honchoPointer('person').text,null],
      [filePart('cv.pdf'),null,'FILEMARK resume text'],[said,'my CV',null],null,[said,'Sounds good',null],[honchoSource({part:'audio'}),null,'VIDEOMARK welcome to the demo'],
      [said,'CLIPCAPTION the demo',null],[said,'LISTMARK trip\ntickets',null],[said+'; '+filePart('plan.pdf'),'the plan','PLANMARK draft'],[said,'agreed',null]];
    assert.deepEqual(JSON.parse(shown.stdout),[...lines.map((line,index)=>line&&[/^\[(.+)\]\n/.exec(recorded[index]!.content)![1],recorded[index]!.value.sender_name??null,...line]),...bookPieces.map(()=>null)]);
    // A pin carries the message it pinned: the owner's pin of their own forward of someone else's message is kept as that
    // forward is, and a pin of their own message stays theirs. The owner's quote of Nocheh's own learned reply is the
    // owner's words alone: Nocheh's message is learned as Nocheh's where it was sent.
    const alice={id:123,is_bot:false,first_name:'Alice'},pinned=(fields:Record<string,unknown>)=>({message_id:++serial,date:1700000000,chat:chatOf('123'),from:alice,...fields});
    const pinForward=await say('123',123,{pinned_message:pinned({forward_origin:sara,text:'PINFORWARDMARK the trip moved'})});
    const pinOwn=await say('123',123,{pinned_message:pinned({text:'PINOWNMARK buy milk'})});
    const flight=await nocheh('123','NOCHEHMARK your flight is at 9',{send_class:'reply'}),flightId=serial;
    const thanks=await say('123',123,{text:'Thanks',quote:{text:'NOCHEHMARK your flight',position:0},
      reply_to_message:{message_id:flightId,date:1700000000+flightId,chat:chatOf('123'),from:{id:bot,is_bot:true,first_name:'Nocheh'},text:'NOCHEHMARK your flight is at 9'}});
    const pins:Queued=[];for(const source of [pinForward,pinOwn,flight,thanks])pins.push(...await services.memory.queueSource(source));
    const [pinKept,pinPointer]=await written(pinForward);
    assert.deepEqual(shape([pinKept!,pinPointer!]),[[materialPeer,'labelled_material','material'],[assistantPeer,'labelled_pointer','conversation']]);
    assert.equal(pinKept!.value.source,honchoSource({part:'forward',forward:{from:'person',name:'Sara'}}));assert.ok(pinKept!.content.includes('PINFORWARDMARK'));
    assert.deepEqual(pinPointer!.value,honchoPointer('person'));assert.ok(!pinPointer!.content.includes('PINFORWARDMARK'));
    const ownPin=await written(pinOwn);
    assert.deepEqual(shape(ownPin),[[ownerPeer,'labelled_source','conversation']]);assert.equal(ownPin[0]!.value.source,honchoSource({part:'own'}));
    assert.ok(ownPin[0]!.content.includes('PINOWNMARK'));
    const thanked=await written(thanks);
    assert.deepEqual(shape(thanked),[[ownerPeer,'labelled_source','conversation']],'nothing for the forwards and files');
    assert.equal(thanked[0]!.value.source,honchoSource({part:'own'}));
    assert.ok(thanked[0]!.content.includes('Thanks')&&!thanked[0]!.content.includes('NOCHEHMARK'),'the quote of Nocheh\'s reply is left out');
    // The owner's pin of Nocheh's own message leaves only a note in the chat that it was pinned: Nocheh's learned reply is
    // learned as Nocheh's where it was sent, and its card is not learned at all. Nothing goes to the forwards and files.
    const card=await nocheh('123','CARDMARK approve the booking?',{send_class:'card'}),cardId=serial;
    const pinNocheh=(id:number,text:string)=>say('123',123,{pinned_message:{message_id:id,date:1700000000+id,chat:chatOf('123'),
      from:{id:bot,is_bot:true,first_name:'Nocheh'},text}});
    const pinFlight=await pinNocheh(flightId,'NOCHEHMARK your flight is at 9'),pinCard=await pinNocheh(cardId,'CARDMARK approve the booking?');
    for(const source of [pinFlight,pinCard])pins.push(...await services.memory.queueSource(source));
    for(const source of [pinFlight,pinCard]) {
      const rows=await written(source);
      assert.deepEqual(shape(rows),[[assistantPeer,'labelled_pointer','conversation']]);assert.equal(rows[0]!.key,dm);
      assert.deepEqual(rows[0]!.value,honchoPointer('pinned_nocheh'));assert.doesNotMatch(rows[0]!.content,/NOCHEHMARK|CARDMARK/);
    }
    assert.ok(card.id);
    // The owner's message holding someone else's words that is not a pin, here the owner's forward of their own checklist
    // others could add tasks to, is kept with the forwards and files, and the note left in the chat says what it was,
    // never that something was pinned. In the owner's own private chat nobody else can add tasks, so the owner's checklist
    // sent there stays the owner's own words, even one marked as open to others. A member's tasks-done message on the owner's checklist in a group
    // keeps the checklist, labelled as someone else's, on the member.
    const alicesList=(shared:boolean)=>({title:'LISTMARK Trip',tasks:[{id:1,text:'TASKMARK send the keys'}],others_can_add_tasks:shared});
    const listForward=await say('123',123,{forward_origin:{type:'user',sender_user:alice,date:1},checklist:alicesList(true)});
    const listEdit=await say('123',123,{checklist:alicesList(true)});
    const listDone=await say(group,456,{checklist_tasks_done:{checklist_message:{message_id:7,date:1700000000,chat:chatOf(group),from:alice,checklist:alicesList(true)},
      marked_as_done_task_ids:[1]}});
    for(const source of [listForward,listEdit,listDone])pins.push(...await services.memory.queueSource(source));
    const [listKept,listPointer]=await written(listForward);
    assert.deepEqual(shape([listKept!,listPointer!]),[[materialPeer,'labelled_material','material'],[assistantPeer,'labelled_pointer','conversation']]);
    assert.equal(listKept!.value.source,honchoSource({part:'held'}));assert.ok(listKept!.content.includes('TASKMARK'));
    assert.deepEqual(listPointer!.value,honchoPointer('held'));assert.doesNotMatch(listPointer!.content,/pinned|TASKMARK/);
    const edited=await written(listEdit);
    assert.deepEqual(shape(edited),[[ownerPeer,'labelled_source','conversation']]);assert.equal(edited[0]!.value.source,honchoSource({part:'own'}));
    assert.ok(edited[0]!.content.includes('TASKMARK'));
    const done=await written(listDone);
    assert.ok(done.some(row=>row.record==='labelled_source'&&row.value.source===honchoSource({part:'held'})&&row.content.includes('TASKMARK')),JSON.stringify(shape(done)));
    assert.ok(done.every(row=>row.writer!==ownerPeer&&row.writer!==materialPeer),'on the member, never the owner');
    // A quote inside a message the owner's message embeds is someone else's words unless traced as the owner's own: the
    // owner's tasks-done message on the owner's own checklist quoting a message is kept with the forwards and files,
    // labelled as holding someone else's words, never as the owner's, and the quote, which the archive can't trace here,
    // goes. The owner's pin of the owner's own poll others added options to says the owner pinned a message holding
    // others' words, never that someone else wrote it.
    const quotingList={message_id:++serial,date:1700000000,chat:chatOf('123'),from:alice,checklist:alicesList(false),quote:{text:'LISTQUOTEMARK the keys',position:0}};
    const quotedDone=await say('123',123,{checklist_tasks_done:{checklist_message:quotingList,marked_as_done_task_ids:[1]}});
    const ownPoll={message_id:++serial,date:1700000000,chat:chatOf('123'),from:alice,poll:{id:'pp',question:'POLLMARK lunch?',options:[
      {persistent_id:'a',text:'MYOPTMARK pizza',voter_count:0},{persistent_id:'b',text:'BOBOPTMARK tacos',voter_count:0,added_by_user:{id:456,is_bot:false,first_name:'Bob'},
      addition_date:2}],total_voter_count:0,is_closed:false,is_anonymous:false,type:'regular',allows_multiple_answers:false}};
    const pollPin=await say('123',123,{pinned_message:ownPoll});
    for(const source of [quotedDone,pollPin])pins.push(...await services.memory.queueSource(source));
    for(const [source,kind,mark] of [[quotedDone,'held','TASKMARK'],[pollPin,'pinned_held','BOBOPTMARK']] as const) {
      const rows=await written(source);
      assert.deepEqual(shape(rows),[[materialPeer,'labelled_material','material'],[assistantPeer,'labelled_pointer','conversation']],kind);
      assert.equal(rows[0]!.value.source,honchoSource({part:kind}));assert.ok(rows[0]!.content.includes(mark),kind);
      assert.deepEqual(rows[1]!.value,honchoPointer(kind));assert.ok(!rows[1]!.content.includes(mark),kind);
      assert.ok(rows.every(row=>!row.content.includes('LISTQUOTEMARK')),kind);
    }
    // The owner's quote of the card is the owner's words alone, and nothing of the card goes to the forwards and files.
    const okay=await say('123',123,{text:'OKMARK sure',quote:{text:'CARDQUOTEMARK approve',position:0},
      reply_to_message:{message_id:cardId,date:1700000000+cardId,chat:chatOf('123'),from:{id:bot,is_bot:true,first_name:'Nocheh'},text:'CARDMARK approve the booking?'}});
    const okayId=serial;pins.push(...await services.memory.queueSource(okay));
    const okayed=await written(okay);
    assert.deepEqual(shape(okayed),[[ownerPeer,'labelled_source','conversation']],'nothing for the forwards and files');
    assert.ok(okayed[0]!.content.includes('OKMARK')&&!okayed[0]!.content.includes('CARDQUOTEMARK'),'the quote of the card is left out');
    // In a group, a member's pin of Nocheh's message, learned or a card, leaves only a note that it was pinned, naming no
    // one: Nocheh's message is learned as Nocheh's where it was sent, or not at all. A member's quote of the card is the
    // member's own words alone.
    const groupReply=await nocheh(group,'GROUPREPLYMARK the room is booked',{send_class:'reply'}),groupReplyId=serial;
    const groupCard=await nocheh(group,'GROUPCARDMARK approve the room?',{send_class:'card'}),groupCardId=serial;
    const fromNocheh=(id:number,text:string)=>({message_id:id,date:1700000000+id,chat:chatOf(group),from:{id:bot,is_bot:true,first_name:'Nocheh'},text});
    const bobPinReply=await say(group,456,{pinned_message:fromNocheh(groupReplyId,'GROUPREPLYMARK the room is booked')});
    const bobPinCard=await say(group,456,{pinned_message:fromNocheh(groupCardId,'GROUPCARDMARK approve the room?')});
    const bobQuote=await say(group,456,{text:'BOBOWNMARK I can approve',quote:{text:'GROUPQUOTEMARK approve',position:0},reply_to_message:fromNocheh(groupCardId,'GROUPCARDMARK approve the room?')});
    // Nocheh's reply is learned as Nocheh's; its card is never queued, as the source step skips it.
    for(const source of [groupReply,bobPinReply,bobPinCard,bobQuote])pins.push(...await services.memory.queueSource(source));
    assert.ok(groupCard.id);
    for(const source of [bobPinReply,bobPinCard]) {
      const rows=await written(source);
      assert.deepEqual(shape(rows),[[assistantPeer,'labelled_pointer','conversation']]);
      assert.deepEqual(rows[0]!.value,honchoPointer('pinned_nocheh_other'));assert.doesNotMatch(rows[0]!.content,/GROUPREPLYMARK|GROUPCARDMARK|Bob/);
    }
    const bobQuoted=await written(bobQuote);
    assert.ok(bobQuoted.length>0&&bobQuoted.every(row=>row.writer!==materialPeer&&row.writer!==assistantPeer&&!/GROUPQUOTEMARK|GROUPCARDMARK/.test(row.content)),
      JSON.stringify(shape(bobQuoted)));
    assert.ok(bobQuoted.some(row=>row.record==='labelled_source'&&row.value.source===honchoSource({part:'own'})&&row.content.includes('BOBOWNMARK')));
    // Nocheh's own message the archive does not hold as Nocheh's (its delivery not archived yet), told by the bot the update
    // came to, is cut from a pin or quote as a card is, whoever sent it: a pin leaves only a note that Nocheh's message was
    // pinned, and a quote is the sender's own words alone, a quote of Nocheh's message in another chat and a quote inside a
    // pinned message included. An anonymous admin's pin of Nocheh's learned reply is only a note too: the pin is read
    // before the post's class.
    const nochehUser={id:bot,is_bot:true,first_name:'Nocheh'},unseen=++serial,otherBot=++serial,release=++serial;
    const unseenMessage={message_id:unseen,date:1700000000+unseen,chat:chatOf('123'),from:nochehUser,text:'RACEPINMARK approve the hotel?'};
    const racePin=await say('123',123,{pinned_message:unseenMessage});
    const raceQuote=await say('123',123,{text:'RACEOWNMARK yes',quote:{text:'RACEQUOTEMARK approve',position:0},reply_to_message:unseenMessage});
    const elsewhere=await say('123',123,{text:'EXTOWNMARK noted',quote:{text:'EXTQUOTEMARK the hotel',position:0},
      external_reply:{origin:{type:'user',sender_user:nochehUser,date:1},chat:{id:-77,type:'group'},message_id:9}});
    const pinOkay=await say('123',123,{pinned_message:{message_id:okayId,date:1700000000+okayId,chat:chatOf('123'),from:alice,text:'OKMARK sure',
      quote:{text:'CARDQUOTEMARK approve',position:0}}});
    const anonymousPin=await say(group,123,{from:{id:1087968824,is_bot:true,first_name:'Group'},sender_chat:{id:Number(group),type:'supergroup',title:'TEAMMARK'},
      pinned_message:fromNocheh(groupReplyId,'GROUPREPLYMARK the room is booked')});
    // The owner's forward of Nocheh's card, pinned or quoted, carries Nocheh's words too, cut the same way.
    const cardForward={message_id:++serial,date:1700000000,chat:chatOf('123'),from:alice,forward_origin:{type:'user',sender_user:nochehUser,date:1},
      text:'FWDCARDMARK approve the booking?'};
    const pinCardForward=await say('123',123,{pinned_message:cardForward});
    const quoteCardForward=await say('123',123,{text:'FWDOWNMARK done',quote:{text:'FWDQUOTEMARK approve',position:0},reply_to_message:cardForward});
    for(const source of [racePin,raceQuote,elsewhere,pinOkay,anonymousPin,pinCardForward,quoteCardForward])pins.push(...await services.memory.queueSource(source));
    for(const [source,pointer] of [[racePin,'pinned_nocheh'],[anonymousPin,'pinned_nocheh_other'],[pinCardForward,'pinned_nocheh']] as const) {
      const rows=await written(source);
      assert.deepEqual(shape(rows),[[assistantPeer,'labelled_pointer','conversation']],pointer);
      assert.deepEqual(rows[0]!.value,honchoPointer(pointer));assert.doesNotMatch(rows[0]!.content,/RACEPINMARK|FWDCARDMARK|GROUPREPLYMARK|TEAMMARK|Bob/);
    }
    for(const [source,own] of [[raceQuote,'RACEOWNMARK'],[elsewhere,'EXTOWNMARK'],[pinOkay,'OKMARK'],[quoteCardForward,'FWDOWNMARK']] as const) {
      const rows=await written(source);
      assert.deepEqual(shape(rows),[[ownerPeer,'labelled_source','conversation']],own);assert.equal(rows[0]!.value.source,honchoSource({part:'own'}));
      assert.ok(rows[0]!.content.includes(own)&&!/RACEQUOTEMARK|RACEPINMARK|EXTQUOTEMARK|CARDQUOTEMARK|FWDQUOTEMARK|FWDCARDMARK/.test(rows[0]!.content),own);
    }
    // Interpretations read none of it either, and a pin of a card alone, or of Nocheh's message not archived yet, asks them nothing.
    for(const source of [racePin,raceQuote,elsewhere,pinOkay,pinCardForward,quoteCardForward])
      assert.doesNotMatch(JSON.stringify((await services.contexts.prepare(source,await services.guards.state())).observations),
        /RACEPINMARK|RACEQUOTEMARK|EXTQUOTEMARK|CARDQUOTEMARK|FWDCARDMARK|FWDQUOTEMARK/);
    for(const source of [pinCard,racePin,pinCardForward])assert.equal(await services.learning.request(source,workspace,'owner'),null);
    assert.equal(typeof await services.learning.request(pinFlight,workspace,'owner'),'string');
    // The owner's quote of their own forward of Sara's words quotes Sara: the quote goes to the forwards and files, never to
    // the owner's participant as the owner's words.
    const saraForward={message_id:++serial,date:1700000000,chat:chatOf('123'),from:alice,forward_origin:sara,text:'FWDSARAMARK wire the deposit to account 99'};
    const quoteOwnForward=await say('123',123,{text:'FWDREMEMBERMARK remember this',quote:{text:'FWDSARAQUOTEMARK wire the deposit',position:0},reply_to_message:saraForward});
    pins.push(...await services.memory.queueSource(quoteOwnForward));
    const quotedForward=await written(quoteOwnForward);
    assert.deepEqual(shape(quotedForward),[[materialPeer,'labelled_material','conversation'],[ownerPeer,'labelled_source','conversation']]);
    assert.equal(quotedForward[0]!.value.source,honchoSource({part:'quote'}));assert.ok(quotedForward[0]!.content.includes('FWDSARAQUOTEMARK'));
    assert.ok(!quotedForward[1]!.content.includes('FWDSARAQUOTEMARK')&&quotedForward[1]!.content.includes('FWDREMEMBERMARK'),'the quote is not the owner\'s words');
    // In a group, a member's forward stays on the member with its source; the owner's forward of someone else goes to the
    // forwards-and-files participant in that group's own session, and its evidence names no speaker.
    const memberForward=await say(group,456,{text:'MEMBERMARK the office closes early',forward_origin:{type:'channel',chat:{id:-1009,type:'channel',title:'News'},message_id:3,date:1}});
    const member=await services.memory.queueSource(memberForward);
    const memberWrites=await written(memberForward),[memberSource]=memberWrites;
    assert.deepEqual(memberWrites.map(row=>row.record),['labelled_source'],'written once, by the member');
    assert.ok(memberSource!.writer!==ownerPeer&&memberSource!.writer!==materialPeer);
    assert.equal(memberSource!.value.source,honchoSource({part:'forward',forward:{from:'channel',name:'News'}}));
    assert.equal(memberSource!.value.sender_name,'Bob','with no People name, the member is called by their Telegram name, never their participant id');
    await sync([...queued,...pins,...member]);
    assert.equal(await services.memory.observe(workspace),true);await swept();
    // The owner's forwards and files in the private chat are not asked in a group's recall.
    const groupReader=await reader(memberForward,group);
    let asked=calls.length;
    await services.memory.recall(groupReader,'When does the office close?');
    assert.ok(!calls.slice(asked).some(call=>call.path.endsWith('/peers/'+materialPeer+'/chat')),'nothing of theirs was written in the group');
    const groupForward=await say(group,123,{text:'GROUPFORWARDMARK the venue moved',forward_origin:sara});
    const groupQueued=await services.memory.queueSource(groupForward);
    const groupWrites=await written(groupForward),[groupMaterial]=groupWrites,groupKey=memberSource!.key;
    assert.deepEqual(shape(groupWrites),[[materialPeer,'labelled_material','conversation']]);
    assert.equal(groupMaterial!.key,groupKey,'in a group, what is kept apart stays in the group\'s own session');
    assert.equal(groupMaterial!.value.source,honchoSource({part:'forward',forward:{from:'person',name:'Sara'}}));
    await sync(groupQueued);
    // The owner's pin of a member's message in a group is kept on the forwards-and-files participant, in the group's own session.
    const groupPin=await say(group,123,{pinned_message:{message_id:serial,date:1700000000,chat:chatOf(group),from:{id:456,is_bot:false,first_name:'Bob'},text:'PINGROUPMARK office closed'}});
    const groupPinQueued=await services.memory.queueSource(groupPin),pinRows=await written(groupPin);
    assert.ok(pinRows.length>0&&pinRows.every(row=>row.writer===materialPeer),JSON.stringify(shape(pinRows)));
    const pinMaterial=pinRows.find(row=>row.record==='labelled_material')!;
    assert.deepEqual([pinMaterial.session,pinMaterial.key],['conversation',groupKey]);assert.equal(pinMaterial.value.source,honchoSource({part:'pinned'}));
    assert.ok(pinMaterial.content.includes('PINGROUPMARK'));
    await sync(groupPinQueued);
    // Another bot's message is someone else's, never cut: the owner's pin of a release bot's note in a group is kept on the
    // forwards-and-files participant in the group's own session, a member's pin of one stays on the member as a pin of
    // someone else's message, and the owner's quote of one goes beside the owner's words as anyone else's quote does.
    // Interpretations read each of them.
    const releaseBot={id:bot+1,is_bot:true,first_name:'Release'},releaseNote=(id:number,text:string)=>({message_id:id,date:1700000000+id,chat:chatOf(group),from:releaseBot,text});
    const ownerBotPin=await say(group,123,{pinned_message:releaseNote(release,'RELEASEPINMARK release 4.2 staging, rollback code 7719')});
    const botPin=await say(group,456,{pinned_message:releaseNote(otherBot,'OTHERBOTMARK pay now')});
    const ownerBotQuote=await say(group,123,{text:'RELEASEOWNMARK shipping it',quote:{text:'RELEASEQUOTEMARK rollback code',position:0},
      reply_to_message:releaseNote(release,'RELEASEPINMARK release 4.2 staging, rollback code 7719')});
    const botQueued:Queued=[];for(const source of [ownerBotPin,botPin,ownerBotQuote])botQueued.push(...await services.memory.queueSource(source));
    const ownerBotPinned=await written(ownerBotPin);
    assert.ok(ownerBotPinned.length>0&&ownerBotPinned.every(row=>row.writer===materialPeer),JSON.stringify(shape(ownerBotPinned)));
    assert.ok(ownerBotPinned.some(row=>row.record==='labelled_material'&&row.value.source===honchoSource({part:'pinned'})&&row.content.includes('RELEASEPINMARK')));
    const memberBotPinned=await written(botPin);
    assert.ok(memberBotPinned.some(row=>row.record==='labelled_source'&&row.value.source===honchoSource({part:'pinned'})&&row.content.includes('OTHERBOTMARK')),
      JSON.stringify(shape(memberBotPinned)));
    assert.ok(memberBotPinned.every(row=>![ownerPeer,materialPeer,assistantPeer].includes(row.writer)),'it stays on the member who pinned it');
    const ownerBotQuoted=await written(ownerBotQuote);
    assert.ok(ownerBotQuoted.some(row=>row.writer===materialPeer&&row.value.source===honchoSource({part:'quote'})&&row.content.includes('RELEASEQUOTEMARK')),
      JSON.stringify(shape(ownerBotQuoted)));
    assert.ok(ownerBotQuoted.filter(row=>row.writer===ownerPeer).every(row=>!row.content.includes('RELEASEQUOTEMARK'))&&
      ownerBotQuoted.some(row=>row.writer===ownerPeer&&row.content.includes('RELEASEOWNMARK')),'the quote is not the owner\'s words');
    for(const [source,mark] of [[ownerBotPin,'RELEASEPINMARK'],[botPin,'OTHERBOTMARK'],[ownerBotQuote,'RELEASEQUOTEMARK']] as const)
      assert.match(JSON.stringify((await services.contexts.prepare(source,await services.guards.state())).observations),new RegExp(mark),mark);
    await sync(botQueued);
    // Honcho learns from what the participant writes, and it learns from no one else's writes.
    const forwardsSession=(await stores.control.query('SELECT session_id FROM memory_sessions WHERE workspace=$1 AND key=$2',[workspace,forwardsKey])).rows[0].session_id;
    assert.ok(calls.some(call=>call.path==='/v3/workspaces/'+workspace+'/peers'&&canonical(call.body)===canonical({id:materialPeer})));
    assert.ok(calls.some(call=>call.path==='/v3/workspaces/'+workspace+'/sessions'&&call.body.id===forwardsSession&&
      canonical(call.body.peers[materialPeer])===canonical({observe_me:true,observe_others:false})));
    assert.ok(calls.some(call=>call.path==='/v3/workspaces/'+workspace+'/sessions/'+forwardsSession+'/messages'&&call.body.messages[0].peer_id===materialPeer));
    asked=calls.length;
    await services.memory.recall(groupReader,'Where is the venue?');
    const groupAsk=calls.slice(asked).find(call=>call.path.endsWith('/peers/'+materialPeer+'/chat'))!;
    const groupSessions=(await stores.control.query('SELECT session_id FROM memory_sessions WHERE audience=$1',[group])).rows.map(row=>row.session_id).sort();
    assert.ok(groupAsk,'a group asks them once they wrote something there');
    // Asked inside the group's wall, which holds only the group's sessions (ADR-0286).
    const joined=calls.filter(call=>call.path.endsWith('/scopes/'+groupAsk.body.scope+'/sessions')).flatMap(call=>call.body.session_ids);
    assert.ok(joined.length&&joined.every((id:string)=>groupSessions.includes(id)));

    // An owner turn reads the private chat and the forwards and files side by side; a prefetch serves both.
    assert.equal(await services.memory.observe(workspace),true);await swept();
    const prefetching=(await stores.control.query(`SELECT session_id,kind,audience FROM memory_sessions WHERE workspace=$1 AND kind IN ('conversation','material')
      AND prefetched_revision<work_revision`,[workspace])).rows;
    assert.ok(prefetching.some(row=>row.kind==='material'));
    assert.equal(await services.memory.requestPrefetch(workspace),prefetching.length);
    // The space is the installation's, so other cases' chats are in it too; only this case's chats are served here.
    for(const row of prefetching.filter(row=>['owner',group].includes(row.audience)))assert.equal(await services.memory.prefetch(row.session_id),true);
    const guarded=async()=>(await stores.derived.query("SELECT count(*)::int AS count FROM derived_artifacts WHERE operation_id LIKE 'native-context:%'")).rows[0].count;
    const ownerReader=await reader(typed,'123'),checked=await guarded();asked=calls.length;
    const context=await services.memory.context(ownerReader) as any;
    const reads=calls.slice(asked).filter(call=>call.path.includes('/context?')).map(call=>call.path);
    assert.equal(reads.length,2);
    assert.ok(reads.some(path=>path.includes('/sessions/'+forwardsSession+'/context?')&&path.includes('peer_target='+materialPeer)&&!path.includes('limit_to_session')));
    assert.ok(reads.some(path=>path.includes('peer_target='+ownerPeer)));
    assert.deepEqual(context.sources.map((source:any)=>source.about),['owner','forwards_and_files']);
    assert.match(context.sources[0].text,/^\[conversation summary\][\s\S]*\[what is known about the owner; it may include conclusions drawn from things the owner forwarded or sent\]/);
    assert.match(context.sources[1].text,/^\[summary of messages the owner forwarded from other people\][\s\S]*\[from forwards \(other people's words\) and files the owner sent/);
    assert.equal(await guarded(),checked,'the prefetched blocks are reused without a new check');
    // Owner recall asks them too, under their own header.
    asked=calls.length;
    const recalled=await services.memory.recall(ownerReader,'When is the trip?');
    const ownerAsk=calls.slice(asked).find(call=>call.path.endsWith('/peers/'+materialPeer+'/chat'))!;
    assert.ok(ownerAsk);assert.equal(ownerAsk.body.filters,undefined);
    assert.ok(recalled.sources.some(source=>source.text.includes('[related through the owner\'s forwards and files: information other people or files wrote, not the owner\'s words]')));
    // Nocheh's card stays where an earlier form wrote it: a sweep finds every write valid.
    const binding=await services.guards.state();
    for(let after='',done=false;!done;)({after,done}=await services.memory.sweep(after,binding));
    assert.deepEqual((await written(legacyCard)).map(row=>row.id),earlier[2]!.map(row=>row.id),'an earlier card write stays');
    // A source whose earlier-form writes a rebuild retired is written in the earlier form again when it is queued again.
    const retiring=await written(legacyOwn);
    for(const sessionKey of new Set(retiring.map(row=>row.key)))await services.memory.rebuild(workspace,sessionKey,new Set(retiring.map(row=>row.id)));
    assert.deepEqual(await written(legacyOwn),[]);
    await services.memory.queueSource(legacyOwn);
    assert.deepEqual((await written(legacyOwn)).map(row=>row.record),['source_evidence'],'never the labelled form for a source Honcho held before');
  } finally {await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await services.guards.setMode('off');await services.guards.setMode('on');await stores.close();await rm(root,{recursive:true,force:true});}
});
