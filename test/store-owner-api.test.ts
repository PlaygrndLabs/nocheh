import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import pg from 'pg';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,digest,type Envelope} from '../src/archive.js';
import {reader} from '../src/access.js';
import {keyPass,openKey} from './one-time-key-pass.js';
import {HttpError,json} from '../src/http.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {OwnerStorageApi,ownerStoragePath} from '../src/stores/owner-api.js';
import {existsSync,readFileSync} from 'node:fs';
import {honchoEngine} from '../src/memory/honcho.js';

const pathFixture=new URL('../../test/fixtures/owner-storage-paths.json',import.meta.url);
// The compiled tests run without the source tree in the stores image; the unit run reads the fixture.
test('the dashboard forwards exactly the shared fixture\'s owner paths, and the GitHub copies stay management\'s own',
  {skip:existsSync(pathFixture)?false:'the shared path fixture is not in this image'},()=>{
  const rows=JSON.parse(readFileSync(pathFixture,'utf8')).paths as {path:string;owner_storage:boolean;allowed_path:boolean}[];
  assert.ok(rows.length>80);
  for(const row of rows)assert.equal(ownerStoragePath(row.path),row.owner_storage,row.path);
  // One known asymmetry: allowed_path lets a delegation's resume through, but no store route serves it.
  assert.deepEqual(rows.filter(row=>row.owner_storage!==row.allowed_path).map(row=>row.path),['/v1/organization/delegations/'+'a'.repeat(64)+'/resume']);
  assert.ok(rows.some(row=>row.path==='/v1/background-jobs/copies'&&!row.owner_storage&&!row.allowed_path));
  const api=new OwnerStorageApi({} as never);
  assert.equal(api.owns('/v1/background-jobs/copies'),true,'reached only with the service token');
  assert.equal(api.owns('/v1/background-jobs/copies/x'),false);
});

test('owner HTTP manages versions, provenance, corrections, project assignments and sharing with revision checks',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-owner-api-')),key='owner-api:'+Date.now(),token=digest(key);
  let engines=0;
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[]}),
    runtime:async(operation)=>{assert.equal(operation,'guard.detect');return {literals:[]};},memoryEngine:honchoEngine(async()=>{throw Error('no provider calls');}),
    transcription:{name:'fixture',version:'1',outputKind:'transcript',async run(bytes){engines++;assert.equal(bytes.toString(),'Original voice bytes');return 'Generated reading';}}});
  const api=new OwnerStorageApi(services);
  const server=createServer((req,res)=>{void(async()=>{
    const principal=reader(req,token);if(!await api.handle(principal,req,res,new URL(req.url!,'http://fixture')))throw new HttpError(404,'not_found');
  })().catch(error=>json(res,error instanceof HttpError?error.status:500,{error:error instanceof HttpError?error.code:'internal_error'}));});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');const base='http://127.0.0.1:'+address.port;
  const request=async(path:string,body?:unknown,status=200)=>{
    const response=await fetch(base+path,{headers:{authorization:'Bearer '+token},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    const value=await response.json() as any;assert.equal(response.status,status,JSON.stringify(value));return value;
  };
  try {
    // A reply's open one-time key (ADR-0305): it reaches no owner route.
    const scopedPass=await openKey(stores.control,keyPass(token,'123',Date.now()+60000));
    const unauthorized=await fetch(base+'/v1/projects',{method:'POST',body:'not json',headers:{authorization:'Bearer '+scopedPass}});
    assert.equal(unauthorized.status,403,'owner authority is checked before body parsing');
    assert.equal((await fetch(base+'/v1/projects')).status,401);
    // The GitHub copies: the service token only, and a body the store checks itself.
    assert.deepEqual(await request('/v1/background-jobs/copies'),{copies:[],pinned:[],removal:0});
    assert.deepEqual(await request('/v1/background-jobs/copies',{remove:'example-org/widgets.git'},400),{error:'invalid_github_copy'});
    assert.deepEqual(await request('/v1/background-jobs/copies',{clear:true}),{copies:[],pinned:[],removal:0});
    assert.equal((await fetch(base+'/v1/background-jobs/copies',{headers:{authorization:'Bearer '+scopedPass}})).status,403);
    const transferTypes=await request('/v1/exports/derivatives/types');assert.ok(transferTypes.types.includes('guard_revisions'));
    await request('/v1/exports/derivatives?type=workflow_registry',undefined,400);
    assert.equal((await request('/v1/derivation-engines')).engines.length,2);
    const event:Envelope={version:1,key,origin:'live',bot_id:'fixture',kind:'telegram_update',scope:'123',source_id:'88',revision:'1',occurred_at:null,text:'A convention',
      payload:{message:{message_id:88,chat:{id:123,type:'private'},voice:{file_id:key}}}};
    const captured=(await services.capture.capture(event)).source,file=await services.attachments.commit(captured.artifact_ids[0]!,Buffer.from('Original voice bytes'));
    await services.guards.reconcile();await services.guards.setMode('on');
    const consentPath='/v1/sources/'+file.event.id+'/learning-consent';
    assert.equal((await request(consentPath)).revision,0);
    const beforeConsent=await services.guards.state(),deny={enabled:false,expected_revision:0,operation_id:key+':learning-denied'};
    assert.equal((await request(consentPath,deny)).revision,1);assert.equal((await request(consentPath)).effective,false);
    const afterConsent=await services.guards.state();assert.ok(afterConsent.epoch>beforeConsent.epoch);
    await assert.rejects(services.guards.assertCurrent(beforeConsent),{code:'guard_context_changed'});
    await request(consentPath,deny);assert.deepEqual(await services.guards.state(),afterConsent,'duplicate consent cannot advance authority twice');
    await request(consentPath,{...deny,enabled:true,operation_id:key+':stale-consent'},409);
    await request(consentPath,{enabled:true,expected_revision:1,operation_id:key+':learning-allowed'});
    assert.equal((await request(consentPath)).effective,true);
    // Nocheh's own reminder is kept but not learned until the owner turns it on, with the same switch (ADR-0256).
    const reminder:Envelope={version:1,key:key+':reminder',origin:'live',bot_id:'fixture',kind:'telegram_delivered_message',scope:'123',source_id:'89',revision:'1',occurred_at:null,
      text:'Water the plants',payload:{message:{message_id:89,date:1700000000,chat:{id:123,type:'private'},text:'Water the plants'},send_class:'reminder'}};
    const kept=(await services.capture.capture(reminder)).source.reference,reminderPath='/v1/sources/'+kept.id+'/learning-consent';
    const told=await request(reminderPath);assert.deepEqual([told.effective,told.authority],[false,'send_class']);
    assert.equal(await services.access.notLearned(kept),'nocheh_message');
    await request(reminderPath,{enabled:true,expected_revision:0,operation_id:key+':reminder-allowed'});
    const learned=await request(reminderPath);assert.deepEqual([learned.effective,learned.authority],[true,'owner']);
    assert.equal(await services.access.notLearned(kept),null);
    // A bare command and Nocheh's reply to it are kept but not learned, until the owner turns one on (ADR-0346).
    const start=(await services.capture.capture({version:1,key:key+':start',origin:'live',bot_id:'fixture',kind:'telegram_update',scope:'123',source_id:'90',revision:'1',
      occurred_at:null,text:'/start',payload:{message:{message_id:90,date:1700000000,chat:{id:123,type:'private'},from:{id:123,first_name:'Alice'},text:'/start'}}})).source.reference;
    const startPath='/v1/sources/'+start.id+'/learning-consent',started=await request(startPath);
    assert.deepEqual([started.effective,started.authority],[false,'bot_command']);
    assert.equal(await services.access.notLearned(start),'bot_command');
    await request(startPath,{enabled:true,expected_revision:0,operation_id:key+':start-allowed'});
    assert.equal(await services.access.notLearned(start),null,'the owner\'s yes makes it learnable');
    const scopedConsent=await fetch(base+consentPath,{method:'POST',body:'not json',headers:{authorization:'Bearer '+scopedPass}});
    assert.equal(scopedConsent.status,403,'conversation content cannot grant learning consent');
    const body={artifact_id:file.id,input_hash:file.input_hash,producer:'fixture',producer_version:'1',configuration:{},operation_id:key+':reprocess'};
    const first=await request('/v1/sources/'+file.event.id+'/reprocess',body);
    assert.equal((await request('/v1/sources/'+file.event.id+'/reprocess',body)).id,first.id);
    await request('/v1/sources/'+file.event.id+'/reprocess',{...body,input_hash:digest('other')},409);
    const output=await services.reprocessing.run(first.id,'fixture',services.detect,{owner:'inngest',epoch:1});assert.ok(output);assert.equal(engines,1);
    assert.equal((await request('/v1/sources/'+file.event.id+'/reprocess',body)).state,'done');
    const versions=await request('/v1/sources/'+file.event.id+'/derivatives');assert.equal(versions.versions.length,1);assert.equal(versions.versions[0].producer,'fixture');
    const detail=await request('/v1/derivatives/'+output.id);assert.equal(detail.input_hash,file.input_hash);assert.equal(detail.source,'nocheh:event:'+file.event.id);
    assert.equal(Buffer.from(detail.content_base64,'base64').toString(),'Generated reading');
    const activation={expected_revision:null,operation_id:key+':activate'};
    assert.equal((await request('/v1/derivatives/'+output.id+'/activate',activation)).revision,1);
    assert.equal((await request('/v1/derivatives/'+output.id+'/activate',activation)).revision,1);
    await request('/v1/derivatives/'+output.id+'/activate',{...activation,operation_id:key+':stale'},409);
    const listed=await request('/v1/sources/'+file.event.id+'/derivatives?view=readings');assert.equal(listed.versions[0].selection_revision,1);
    await request('/v1/sources/'+file.event.id+'/derivatives?view=invalid',undefined,400);
    const guardPath='/v1/guards/derived_artifacts/'+output.id,guard=await request(guardPath);
    const edit={expected_revision:guard.active_revision,operation_id:key+':guard',content:{text:'Owner guarded reading',kind:'transcript',provenance:{}}};
    await request(guardPath,edit);await request(guardPath,{...edit,operation_id:key+':staleguard'},409);
    assert.equal((await request(guardPath+'/history')).revisions.length,2);
    assert.equal((await request(guardPath+'/revisions/'+guard.active_revision)).content.text,'Generated reading');

    const project=await request('/v1/projects',{name:key,description:'Synthetic',state:'active',expected_revision:0,operation_id:key+':project'});
    assert.deepEqual(Object.keys(project).sort(),['description','id','name','own_groups','revision','share_chats','state'],'a project has no share box, only Share group chats');
    assert.equal(project.share_chats,true,'a new project shares its group chats (ADR-0267)');
    for(const extra of [{sharing_enabled:false},{sharing_mode:'filtered'}])
      assert.deepEqual(await request('/v1/projects',{name:key+':box',description:'',state:'active',...extra,expected_revision:0,operation_id:key+':box:'+Object.keys(extra)[0]},400),
        {error:'unknown_policy_field'});
    const space='-'+Date.now(),assignment={space_id:space,project_id:project.id,mode:'assigned',expected_revision:0,operation_id:key+':assign'};
    await request('/v1/projects/assignments',assignment);
    const inherited=await request('/v1/projects/effective?space='+encodeURIComponent(space+'/topic/77'));
    assert.equal(inherited.project.id,project.id);assert.equal(inherited.own_assignment,null);
    assert.equal((await request('/v1/projects/effective?space='+encodeURIComponent(space))).own_assignment.revision,1);
    await request('/v1/projects/assignments',{...assignment,operation_id:key+':staleassignment'},409);
    await request('/v1/sharing/rules',{name:key+':private',sources:[space],destination:'123',enabled:true,mode:'approved',instructions:'',expected_revision:0,operation_id:key+':private-share'},400);
    assert.deepEqual(await request('/v1/sharing/rules',{name:key+':private-source',sources:['123'],destination:space,enabled:true,mode:'approved',instructions:'',expected_revision:0,operation_id:key+':private-source'},400),
      {error:'sharing_private_chat'},'a private chat never shares or is shared with');
    const sharing=await request('/v1/sharing/rules',{name:key,sources:[space],destination:space+'2',enabled:true,mode:'approved',instructions:'Only the selected facts',expected_revision:0,operation_id:key+':share'});
    assert.equal(sharing.mode,'approved');assert.ok((await request('/v1/sharing/rules')).rules.some((r:any)=>r.id===sharing.id));
    const archived=await request('/v1/projects',{id:project.id,name:key,description:'Synthetic',state:'archived',expected_revision:project.revision,operation_id:key+':archive'});
    assert.equal(archived.state,'archived');assert.equal('sharing_enabled' in archived,false);
    assert.equal(archived.share_chats,true,'a change that does not name Share group chats keeps it');
    const quiet=await request('/v1/projects',{id:project.id,name:key,description:'Synthetic',state:'archived',share_chats:false,expected_revision:archived.revision,operation_id:key+':quiet'});
    assert.equal(quiet.share_chats,false);
    await request('/v1/projects',{id:project.id,name:key,description:'Synthetic',state:'archived',share_chats:'no',expected_revision:quiet.revision,operation_id:key+':badshare'},400);

    await services.guards.prepare(file.event,'fixture',services.detect);
    const origin=space+'1',groupEvent=(await services.capture.capture({...event,key:key+':group-source',scope:origin,source_id:'89',
      payload:{message:{message_id:89,chat:{id:Number(origin),type:'group'},text:'A convention'}}})).source.reference;
    await services.guards.prepare(groupEvent,'fixture',services.detect);
    const shareRule=await request('/v1/sharing/rules',{name:key+':source-share',sources:[origin],destination:space,enabled:true,mode:'approved',instructions:'',expected_revision:0,operation_id:key+':source-share'});
    const sharePreview=await request('/v1/sharing/preview',{rule_id:shareRule.id,expected_revision:1,source_ids:[groupEvent.id],content:'Approved voice summary',operation_id:key+':share-preview'});
    assert.equal((await request('/v1/sharing/previews/'+sharePreview.id)).text,'Approved voice summary');
    assert.ok((await request('/v1/sharing/previews')).previews.some((p:any)=>p.id===sharePreview.id));
    const shareApproval={expected_revision:1,guard_revision:sharePreview.guard_revision,text_hash:sharePreview.text_hash,operation_id:key+':share-approval'};
    const shareRelease=await request('/v1/sharing/previews/'+sharePreview.id+'/approve',shareApproval);
    assert.equal((await request('/v1/sharing/previews/'+sharePreview.id+'/approve',shareApproval)).id,shareRelease.id);
    await request('/v1/sharing/releases/'+shareRelease.id+'/revoke',{expected_revision:1,operation_id:key+':share-revoke'});
    assert.ok((await request('/v1/sharing/releases')).releases.some((r:any)=>r.id===shareRelease.id&&r.state==='revoked'));
    const binding=await services.guards.state(),guarded=await services.guards.read('events:'+file.event.id,binding),entry=digest(key+':learned');
    await services.learned.publishAutomatic(entry,{kind:'meaning',subject:'check mark',text:'A contextual meaning',scope:{kind:'conversation',id:'123'},
      uncertainty:'supported',evidence:[file.event],conflicts:[]},null,key+':learned',[{source_id:'events:'+file.event.id,revision:guarded.revision,value_hash:digest(canonical(guarded.value))}],binding,'fixture',services.detect);
    const selectedEntry=await request('/v1/learned/'+entry);assert.equal(selectedEntry.active_revision,1);assert.equal(selectedEntry.entry.text,'A contextual meaning');
    const correction={expected_revision:1,operation_id:key+':correct',text:'Owner corrected meaning',retired:false};
    assert.equal((await request('/v1/learned/'+entry+'/correct',correction)).revision,2);
    assert.equal((await request('/v1/learned/'+entry+'/correct',correction)).revision,2);
    await request('/v1/learned/'+entry+'/correct',{...correction,operation_id:key+':stalecorrection'},409);
    assert.equal((await request('/v1/learned/'+entry+'/correct',{expected_revision:2,operation_id:key+':retire',retired:true})).revision,3);
    const history=await request('/v1/learned/'+entry+'/history');assert.equal(history.versions.length,3);assert.equal(history.versions[0].author,'owner');assert.equal(history.versions[0].retired,true);
    assert.ok((await request('/v1/learned?scope_kind=conversation&scope_id=123')).entries.some((e:any)=>e.id===entry&&e.retired));
    await request('/v1/learned?scope_kind=invalid&scope_id=123',undefined,400);
    assert.equal(engines,1,'owner inspection/corrections never rerun the source engine');
    const exported=await request('/v1/exports/derivatives?type=derived_artifacts&limit=1');assert.equal(exported.format,'nocheh-derivatives-v1');
    assert.equal((await request('/v1/imports/derivatives',{records:exported.records})).activated,false);
    assert.equal((await request('/v1/imports/derivatives/verify',{records:exported.records})).verified,1);
    // What the import kept beside the table goes on only once the table has the record no more (ADR-0531).
    const beside=async()=>(await request('/v1/exports/derivative-history?limit=10')).records;assert.deepEqual(await beside(),[]);
    await stores.derived.query("INSERT INTO portable_records(id,record_type,record_key,content,content_hash) SELECT $1,record_type,'cleaned up since',content,content_hash FROM portable_records",[digest(key+':cleaned')]);assert.deepEqual(await beside(),exported.records);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));await stores.close();await rm(root,{recursive:true,force:true});}
});
