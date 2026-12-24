import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {readSet} from '../src/spaces.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {GP1,GP2,GP3,GP_GROUP_IDS,MEMBER_GP,MEMBER_GP_CHAT,MEMBER_GP_ID,OWNER,P1,fixtureChats,fixtureDirectory,seedChats,seedMembers} from './fixture-groups.js';

// A search from a group finds that group's own messages however many other chats have the same words, and finds them by
// the sender's and the file's name too, whether or not the group's project shares its chats (ADR-0480).
test('a search from a chat finds its own messages among many better matches of other chats',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords);
  await seedChats(stores.control,fixtureChats());await seedMembers(stores.control);
  const root=await mkdtemp(join(tmpdir(),'nocheh-group-search-')),key='group-search:'+Date.now();
  const restoreChats=installChatsForTest(fixtureDirectory());
  const restoreMembers=installMembersForTest({members:[],accounts:[],chats:[],presence:[],owner_account:null});
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),
    policy:()=>({enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:[...GP_GROUP_IDS],topic_memory:'group' as const}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=0;
  const capture=async(chat:string,name:string,text:string,file?:string,title?:string,answers?:string)=>{
    const label=String(++serial),value:Envelope={version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope:chat,source_id:label,revision:'1',occurred_at:null,text,
      payload:{message:{message_id:serial,date:1700000000,chat:{id:Number(chat),type:chat.startsWith('-')?'supergroup':'private',is_forum:false,...title?{title}:{}},from:{id:Number(OWNER),first_name:name},
        ...answers?{reply_to_message:{message_id:1,date:1700000000,chat:{id:Number(chat),type:'supergroup',title},from:{id:Number(OWNER),first_name:answers},text:'What is new?'}}:{},
        ...file?{caption:text,document:{file_id:'file-'+label,file_unique_id:'unique-'+label,file_name:file}}:{text}}}};
    const source=(await s.capture.capture(value)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    // 260 messages of another group say the words twice, so each ranks above the one message that says them once.
    const others=Array.from({length:260},(_,index)=>`Harbor invoice ${index}: the harbor invoice again`);
    while(others.length)await Promise.all(others.splice(0,20).map(text=>capture(GP2,'Dana',text)));
    // A copy of a message with a file holds "file" in the app's own field names, more often than the message that says it.
    const scans=Array.from({length:210},(_,index)=>`scan-${index}.pdf`);
    while(scans.length)await Promise.all(scans.splice(0,20).map(name=>capture(GP1,'Mira','Page',name)));
    const signed=await capture(GP1,'Mira','The signed file is ready');
    const said=await capture(GP1,'Mira','The harbor invoice is due'),sent=await capture(GP1,'Mira','See this','tidewater_harbor.invoice.xlsx');
    const third=await capture(GP3,'Mira','A harbor invoice in the third group'),mine=await capture(MEMBER_GP,'Omid','My harbor invoice note');
    // Every copy of a group's message holds the group's title, and one that answers another holds that one too, so a word of
    // the title and the name of whom they answer match them all.
    const title='Lighthouse',plan=await capture(GP2,'Omid','See this','lighthouse_report.xlsx',title),dee=await capture(GP2,'Dee Lighthouse','The report is late',undefined,title);
    const told=await capture(GP2,'Sam',`Omid opened the Lighthouse ${'and walked along the shore again '.repeat(12)}before the report`,undefined,title);
    const mornings=Array.from({length:420},(_,index)=>`Morning report ${index}`);
    while(mornings.length)await Promise.all(mornings.splice(0,20).map(text=>capture(GP2,'Sam',text,undefined,title,'Omid')));
    // The owner corrected this one's checked copy; the archive keeps what was written.
    const corrected=await capture(GP2,'Sam','The pumpkin plan is ready'),copy=await s.guards.read('events:'+corrected.id,await s.guards.state());
    await s.guards.edit('events:'+corrected.id,copy.revision,{...copy.value as any,text:'The courtyard schedule is ready'},key+':correction');
    const binding=await s.guards.state(),stamp={generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
    const found=async(reader:Reader,words:string)=>(await s.sources.search(reader,words)).map(hit=>hit.id as string).sort();
    const both=[said.id,sent.id].sort();
    const alone:Reader={admin:false,scope:GP1,space:GP1,...stamp},sharing:Reader={...alone,reads:readSet({home:GP1,whole:[GP1,GP3],project:P1})};
    const answer:Reader={admin:false,scope:OWNER,space:OWNER,answer:'a'.repeat(32),reads:readSet({home:GP1,whole:[GP1,GP3],project:P1}),...stamp};
    const member:Reader={admin:false,scope:MEMBER_GP_CHAT,space:MEMBER_GP_CHAT,member:MEMBER_GP_ID,memberChat:MEMBER_GP_CHAT,reads:readSet({home:MEMBER_GP_CHAT,whole:[GP1]}),...stamp};
    const all=[said.id,sent.id,third.id].sort();
    for(const [name,reader,expected] of [['a group',alone,both],['a group whose project shares its chats',sharing,all],['a private answer',answer,all],
      ['a member\'s private chat',member,[...both,mine.id].sort()]] as const) {
      assert.deepEqual(await found(reader,'harbor invoice'),expected,name);
      // By the sender's name, by the file's name, and by both with a word of the text.
      assert.ok((await found(reader,'Mira harbor')).includes(said.id),name+': the sender');
      assert.deepEqual(await found(reader,'tidewater'),[sent.id],name+': the file');
      assert.deepEqual(await found(reader,'Mira tidewater see'),[sent.id],name+': all of them');
      assert.deepEqual(await found(reader,'file'),[signed.id],name+': a word that is a field name too');
      assert.deepEqual(await found(reader,'Dana'),[],name+': nothing of a chat it may not read');
    }
    const titled:Reader={admin:false,scope:GP2,space:GP2,...stamp},lighthouse=[plan.id,dee.id,told.id].sort(),omid=[plan.id,told.id].sort();
    assert.deepEqual(await found(titled,'lighthouse'),lighthouse,'a word of the group\'s title: only the text, the sender and the file that have it too');
    assert.deepEqual(await found(titled,'lighthouse report'),lighthouse,'a word of the title and one that 420 newer messages say');
    assert.deepEqual(await found(titled,'omid lighthouse'),omid,'a word of the title and a person whom 420 newer messages answer');
    assert.deepEqual(await found(titled,'omid report'),omid,'a person whom they answer and a word that they say');
    assert.deepEqual([await found(titled,'courtyard schedule'),await found(titled,'pumpkin')],[[corrected.id],[]],'a corrected copy by its new words');
    // A reader whose reads were not bound for this request finds nothing.
    const {reads:_answer,...open}=answer;assert.deepEqual(await found(open,'harbor invoice'),[]);
    // With the secret check off, the archive's own words are searched, in the reader's chats only.
    await s.guards.setMode('off');const off=await s.guards.state();
    assert.deepEqual(await found({...alone,generation:off.generation,guard_epoch:off.epoch,revision:off.epoch},'harbor invoice'),[said.id]);
  } finally {restoreMembers();restoreChats();await stores.close();await rm(root,{recursive:true,force:true});}
});
