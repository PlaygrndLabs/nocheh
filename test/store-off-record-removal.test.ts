import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {canonical,digest,type Envelope} from '../src/archive.js';
import {connectAdminStores,connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {telegramMessageObject} from '../src/observed-source.js';
import {OffRecordPurge} from '../src/stores/off-record-purge.js';
import {OwnerStorageApi} from '../src/stores/owner-api.js';
import {fixtureServices} from './fixture-agent.js';

const skip=process.env.NOCHEH_STORES_FIXTURE!=='1';

test('the one-time removal counts the marked messages, removes exactly those with their replies and kept export, and leaves what the owner kept',{skip,timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const root=await mkdtemp(join(tmpdir(),'nocheh-off-record-removal-')),stores=connectStores(config,passwords),admin=connectAdminStores(config),owner={admin:true,scope:null};
  const bare=Date.now(),chat='-100'+bare,base=bare%1000000000,prefix='removal:'+bare,where={id:Number(chat),type:'supergroup'};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'1',group_ids:[chat]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})}),api=new OwnerStorageApi(s);
  const capture=async(value:Record<string,unknown>)=>(await s.capture.capture({version:1,origin:'live',bot_id:'fixture',scope:chat,revision:'0',occurred_at:null,...value} as Envelope)).source.reference.id;
  const live=(id:number,text:string,more:Record<string,unknown>={},by=7)=>capture({kind:'telegram_update',key:'telegram:fixture:update:'+(base+id),source_id:String(id),text,
    payload:{update_id:base+id,message:{message_id:id,date:1700000000+id,chat:where,from:{id:by},text,...more}}});
  const exported=async(id:number,text:string,artifacts:unknown[]=[])=>(await s.imports.record(owner,{event:{version:1,key:`telegram-desktop:public_supergroup:${bare}:${id}:${digest(text)}`,origin:'import',bot_id:'desktop-export',
    kind:'telegram_desktop_message',scope:chat,source_id:String(id),revision:digest(text),occurred_at:null,text,
    payload:{chat:{id:bare,type:'public_supergroup'},message:{id,type:'message',from_id:'user7',text}}},artifacts,derived:[]}) as any).reference.id as string;
  const remove=async(body:Record<string,unknown>,places:unknown[]=[])=>await api.request(owner,'POST',new URL('http://fixture/v1/off-record/remove'),{apply:false,places,...body}) as Record<string,any>;
  const saved=async(ids:string[])=>new Set((await stores.archive.query('SELECT id FROM events WHERE id=ANY($1::text[])',[ids])).rows.map(row=>row.id as string));
  const epoch=async()=>Number((await stores.control.query('SELECT epoch FROM guard_state')).rows[0].epoch);
  try{
    const marked=await live(1,'Synthetic code one #credential'),lunch=await live(2,'Synthetic lunch');
    // Nocheh's answer to it, and a task made from it.
    const answer=await capture({kind:'telegram_delivered_message',key:prefix+':answer',source_id:'3',text:'Synthetic answer',payload:{message:{message_id:3,chat:where,from:{id:99,is_bot:true},text:'Synthetic answer'}}});
    // A long answer comes as several messages, each with its own id.
    const parts=await Promise.all([31,32,33,34].map(id=>capture({kind:'telegram_delivered_message',key:prefix+':part-'+id,source_id:String(id),text:'Synthetic part '+id,payload:{message:{message_id:id,chat:where,from:{id:99,is_bot:true},text:'Synthetic part '+id}}})));
    const answers=async(replies:string[],id:number)=>{
      const operation=digest(prefix+':delivery:'+id);
      await stores.control.query(`INSERT INTO content_operations(id,generation,operation_key,kind,scope,input_hash) VALUES($1,$2,$3,'outbound_result',$4,$1)`,
        [operation,randomUUID(),`outbound:fixture:telegram:fixture:update:${base+id}:sendMessage:${operation}`,chat]);
      await stores.control.query(`INSERT INTO capture_effect_receipts(operation_id,derived_id,state,sources) VALUES($1,$1,'delivered',$2)`,[operation,JSON.stringify(replies.map(id=>({id})))]);
    };
    await answers([answer,...parts],1);
    const task=digest(prefix+':task');
    await stores.control.query(`INSERT INTO owner_tasks(id,title,status_id,origin,source_event) VALUES($1,'Synthetic task','open','chat',$2)`,[task,marked]);
    // The words that tell its work stand in both messages (ADR-0530), as its history and a read of the other one keep too.
    const quotes=(...ids:string[])=>JSON.stringify(ids.map(event=>({event,from:0,to:9,hash:'0'.repeat(16)}))),both=quotes(marked,lunch);
    await stores.control.query('UPDATE owner_tasks SET said=$2 WHERE id=$1',[task,both]);
    await stores.control.query(`INSERT INTO owner_task_activity(task_id,actor,origin,changes,before) VALUES($1,'{"kind":"nocheh"}','chat','{"said":true}',$2)`,[task,`{"title":"Synthetic","said":${both}}`]);
    await stores.control.query(`INSERT INTO task_reads(event_id,state,answer,applied,unsure) VALUES($1,'done',$2,$3,$3)
      ON CONFLICT(event_id) DO UPDATE SET state='done',answer=$2,applied=$3,unsure=$3`,[lunch,`{"changes":[{"task":"t1","words":${both}}]}`,`[{"why":"Synthetic","fields":{"said":${both}}}]`]);
    const held=async()=>(await stores.control.query(`SELECT t.said,a.before->'said' AS before,a.before->>'title' AS title,r.answer#>'{changes,0,words}' AS answer,r.applied#>'{0,fields,said}' AS applied,r.unsure#>'{0,fields,said}' AS unsure
      FROM owner_tasks t JOIN owner_task_activity a ON a.task_id=t.id JOIN task_reads r ON r.event_id=$2 WHERE t.id=$1`,[task,lunch])).rows[0];
    // Only an import brought this one. The live copy of the next lost its hashtag, so its exported copy, kept for its photo, is
    // not judged.
    const old=await exported(10,'Synthetic code two #OFR'),edited=await live(11,'Synthetic plan'),before=await exported(11,'Synthetic plan #OFR',[{source_ref:'desktop:photo:photos/a.jpg',kind:'photo',state:'pending',metadata:{}}]);
    // The reactions an export lists on a message, and what auto update read in one (ADR-0464).
    for(const [id,event] of [['1',marked],['2',lunch]] as const) {
      const object=telegramMessageObject(chat,id);
      await stores.control.query("INSERT INTO exported_reactions(target_id,actor_id,actor,name,scope,put_at,reaction) VALUES($1,$1,'user7','Synthetic person',$2,1700000100,ARRAY['✅'])",[object,chat]);
      await stores.control.query("INSERT INTO task_reads(event_id,put,state) VALUES($1,$2,'done')",[digest(prefix+':put:'+id),{object,event,user:'7',name:'Synthetic person',at:1700000100,reaction:['✅']}]);
    }
    // The owner hid one of these before, and brought the other back.
    const hidden=await live(12,'Synthetic code three #OTR'),back=await live(13,'Synthetic code four #OTR');
    await s.retirements.set(owner,hidden,{retired:true,expected_revision:0,operation_id:prefix+':hide'});
    await s.retirements.set(owner,back,{retired:true,expected_revision:0,operation_id:prefix+':hide-2'});
    await s.retirements.set(owner,back,{retired:false,expected_revision:1,operation_id:prefix+':undo'});
    const kept_answer=await capture({kind:'telegram_delivered_message',key:prefix+':answer-2',source_id:'19',text:'Synthetic answer two',payload:{message:{message_id:19,chat:where,from:{id:99,is_bot:true},text:'Synthetic answer two'}}});
    await answers([kept_answer],13);
    // Saved only inside a pin; and a reply of only a hashtag to a message of someone else, from its writer or the owner.
    const inside='Synthetic code five that only a pin has kept #OTR';
    const pin=await capture({kind:'telegram_update',key:'telegram:fixture:update:'+(base+14),source_id:'14',text:null,
      payload:{update_id:base+14,message:{message_id:14,date:1700000014,chat:where,from:{id:8},pinned_message:{message_id:15,date:1,chat:where,from:{id:7},text:inside}}}});
    const context=digest(prefix+':context');
    await stores.derived.query(`INSERT INTO derived_artifacts(id,event_id,kind,content,content_hash,provenance,source_revision,input_hash,producer,producer_version,configuration_hash,operation_id,search_text)
      VALUES($1,$2,'runtime_context',$3,$1,'{}','0',$1,'fixture','1',$1,$4,'')`,[context,lunch,Buffer.from('seen: '+inside),prefix+':context']);
    const answered=await live(16,'Synthetic code six'),imported=await exported(22,'Synthetic code eight'),other=await live(17,'Synthetic code seven');
    // The import's own record with the export it kept.
    const kept=(await s.imports.record(owner,{event:{version:1,key:prefix+':manifest',origin:'import',bot_id:'desktop-export',kind:'import_manifest',scope:'import:x',source_id:'x',revision:'1',occurred_at:null,text:null,
      payload:{messages:2}},artifacts:[{source_ref:'original-export',kind:'telegram_export',metadata:{}}],derived:[]}) as any).id as string,bytes=Buffer.from('Synthetic code two in a file '+prefix),file=digest(bytes);
    await mkdir(join(root,'files'),{recursive:true});await writeFile(join(root,'files',file),bytes);
    // What the export says is everyone's: another record with a message of it stays.
    const long='Synthetic notes of someone else, longer than any other message of that export',theirs=digest(prefix+':theirs');
    for(const [id,event,kind] of [[digest(prefix+':reading'),kept,'extracted_text'],[theirs,lunch,'runtime_context']])
      await stores.derived.query(`INSERT INTO derived_artifacts(id,event_id,kind,content,content_hash,provenance,source_revision,input_hash,producer,producer_version,configuration_hash,operation_id,search_text)
        VALUES($1,$2,$4,$3,$1,'{}','0',$1,'fixture','1',$1,$5,'')`,[id,event,Buffer.from(long),kind,prefix+':'+id]);
    await stores.archive.query('UPDATE artifacts SET file_hash=$2,byte_size=$3 WHERE event_id=$1',[kept,file,bytes.length]);

    const events=[marked,old,before,hidden,back,kept],places=[{chat,id:'15'},{chat,id:'2'},{chat,id:'16',by:'1'},{chat,id:'17',by:'8'},{chat,id:'404',by:'1'},
      // Answered by its writer, and by someone else, with only a hashtag, where only another message kept it.
      {chat,id:'20',by:'7',from:'7'},{chat,id:'21',by:'8',from:'7'},{chat,id:'22',by:'7'},{chat,id:'22',by:'8'}],start=await epoch();
    const {gone,code,...counted}=await remove({events},places);
    assert.deepEqual(counted,{applied:false,importing:false,messages:5,only_inside_others:2,replies:5,exports:1,waiting:0,brought_back:1,tasks:1});
    assert.deepEqual([[marked,answer,...parts,old,hidden,answered,imported,kept].filter(id=>!gone.includes(id)),[lunch,before,edited,other,back,kept_answer].filter(id=>gone.includes(id))],[[],[]]);
    assert.equal(await epoch(),start,'a count changes nothing');
    assert.deepEqual([...await s.retirements.retiredEvents([marked,old,answered])],[]);

    // Only the exact list that was counted is removed, and never while an import runs.
    const refused=(error:string,body:Record<string,unknown>)=>assert.rejects(remove({apply:true,...body},places),(raised:any)=>raised.code===error);
    await refused('off_record_list_changed',{events});await refused('off_record_list_changed',{events:[...events,lunch],code});
    await stores.control.query("INSERT INTO workflow_imports(id,configuration_hash,review_approved,total,state) VALUES($1,$2,false,1,'running')",[randomUUID(),prefix]);
    await refused('import_running',{events,code});
    await stores.control.query("UPDATE workflow_imports SET state='completed' WHERE configuration_hash=$1",[prefix]);
    assert.equal(await epoch(),start);
    await assert.rejects(api.request({admin:false,scope:chat},'POST',new URL('http://fixture/v1/off-record/remove'),{apply:false,events,places}),(error:any)=>error.status===403);
    for(const body of [{events:['x']},{events,places:[{chat:'x',id:'1'}]},{events,extra:1}])await assert.rejects(remove(body),(error:any)=>error.code==='invalid_off_record_removal');

    assert.equal((await remove({apply:true,events,code},places)).applied,true);
    assert.equal(await epoch(),start+1,'one command for them all');
    const after=await remove({events},places);
    assert.deepEqual([after.code,after.waiting,after.messages],[null,8,0],'hidden, waiting to be removed');

    const purge=new OffRecordPurge(admin,root);
    await stores.control.query("UPDATE source_retirements SET updated_at=now()-interval '1 hour'");
    while(await purge.run());
    assert.equal(await epoch(),start+1,'the removal itself asks memory for no other pass over the archive');
    const everything=[marked,answer,...parts,imported,old,hidden,answered,kept,lunch,before,edited,other,back,kept_answer,pin];
    assert.deepEqual([...await saved(everything)].sort(),[lunch,before,edited,other,back,kept_answer,pin].sort());
    assert.ok(!(await readdir(join(root,'files'))).includes(file),'the export it kept is deleted');
    const reactions=async(table:string,object:string)=>(await stores.control.query(`SELECT ${object} AS object FROM ${table} WHERE ${object}=ANY($1::text[])`,[['1','2'].map(id=>telegramMessageObject(chat,id))])).rows.map(row=>row.object);
    assert.deepEqual([await reactions('exported_reactions','target_id'),await reactions('task_reads',"put->>'object'")],[[telegramMessageObject(chat,'2')],[telegramMessageObject(chat,'2')]],'with the reactions on it');
    const pinned=JSON.parse((await stores.archive.query('SELECT payload FROM events WHERE id=$1',[pin])).rows[0].payload.toString()).message.pinned_message;
    assert.deepEqual(pinned,{message_id:15,date:1,chat:where});
    assert.equal((await stores.derived.query('SELECT length(content)::int AS n FROM derived_artifacts WHERE id=$1',[context])).rows[0].n,0,'the words only a pin kept are found elsewhere too');
    const sizes=async(where:string,id:string)=>(await stores.derived.query(`SELECT length(content)::int AS n FROM derived_artifacts WHERE ${where}=$1`,[id])).rows.map(row=>row.n);
    assert.deepEqual([await sizes('event_id',kept),(await sizes('id',theirs))[0]>0],[[0],true]);
    // An import waiting to be approved for learning goes on without what was removed.
    assert.equal((await s.imports.approveLearning(owner,{batch:prefix,approved:true,event_ids:[old,before]})).accepted,1);
    await assert.rejects(s.imports.approveLearning(owner,{batch:prefix,approved:true,event_ids:[digest('never saved')]}),{code:'source_not_found'});
    assert.equal((await stores.control.query('SELECT count(*)::int AS n FROM owner_tasks WHERE source_event=$1',[marked])).rows[0].n,1,'a task made from it stays');
    const {title,...left}=await held();
    assert.deepEqual([title,...Object.values(left)],['Synthetic',...Array(5).fill(JSON.parse(quotes(lunch)))],'with the places of the words of the other message alone');
    const last=await remove({events:[back]});
    assert.deepEqual([last.code,last.waiting,last.brought_back,[marked,old,kept].every(id=>last.gone.includes(id))],[null,0,1,true],'what was removed is still known, for the exports kept');

    // A basic group's message that only an export brought, chosen by its id (ADR-0469). Exported again it says more, but its
    // number tells: it is hidden from the start and goes again.
    const group='-'+(bare+1),again=async(message:Record<string,unknown>)=>(await s.imports.record(owner,{event:{version:1,key:`telegram-desktop:private_group:${bare+1}:5:${digest(JSON.stringify(message))}`,
      origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',scope:group,source_id:'5',revision:digest(JSON.stringify(message)),occurred_at:null,text:'Synthetic key',
      payload:{chat:{id:bare+1,type:'private_group'},message:{id:5,type:'message',from_id:'user7',text:'Synthetic key',...message}}},artifacts:[],derived:[]}) as any).reference.id as string;
    const chosen=await again({}),list=await remove({events:[chosen]}),object=digest(canonical(['telegram',canonical(['desktop','private_group',String(bare+1)]),'message','5']));
    assert.deepEqual([list.messages,list.replies,list.gone.includes(object)],[1,0,true]);
    await remove({events:[chosen],apply:true,code:list.code});
    const round=async()=>{await stores.control.query("UPDATE source_retirements SET updated_at=now()-interval '1 hour'");while(await purge.run());};
    await round();assert.equal((await saved([chosen])).size,0);
    assert.ok((await remove({events:[]})).gone.includes(object),'a later import can know it, to leave it out');
    const back_again=await again({reactions:[]});
    assert.notEqual(back_again,chosen);assert.deepEqual([...await s.retirements.retiredEvents([back_again])],[back_again]);
    await round();assert.equal((await saved([back_again])).size,0);
  }finally{await admin.close();await stores.close();await rm(root,{recursive:true,force:true});}
});
