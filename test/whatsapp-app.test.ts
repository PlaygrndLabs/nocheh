import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {ownerIn,whatsappOwnerId,type AssistantPolicy} from '../src/assistant-policy.js';
import {accountIdFor,chatIdFor,chats,connectionIdFor,installChatsForTest} from '../src/chats.js';
import {doorRejected,doorUnavailable,frontDoors} from '../src/frontdoor/doors.js';
import {whatsappAdapter} from '../src/frontdoor/whatsapp.js';
import {HttpError} from '../src/http.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {memberDirectory} from '../src/members.js';
import {runtimeOperations,type RuntimeAdapter,type RuntimeCall,type RuntimeOperation} from '../src/runtime.js';
import {noteLine} from '../src/stores/chat-adds.js';
import {ChatRepository,currentChats,ownerWhatsapp,startChatDirectory} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases,type StorePools} from '../src/stores/connections.js';
import {otherOwnerIds} from '../src/stores/members.js';
import {botState,sendReply,withdrawReply} from '../src/stores/telegram-reply.js';
import {fixtureServices,fixtureTelegram} from './fixture-agent.js';
import {OWNER,fixtureChats,legacyChats,seedChats} from './fixture-groups.js';

// Synthetic WhatsApp ids only, in the shapes its front door writes (src/chat-app-ids.ts).
const OWNER_WA='pn:15550000001',OTHER_WA='pn:15550000002',STRANGER_WA='pn:15550000003',BOT_WA='pn:15550000099';
const fixture={skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000};

test('the WhatsApp door routes each operation to its own route and maps its errors as the Telegram door does',async()=>{
  const seen:{url:string;method:string;auth:string|null;body:unknown}[]=[];let answer:{status:number;body:unknown}|'down'={status:200,body:{state:'done'}};
  const fake=(async(url:URL,init:RequestInit)=>{
    seen.push({url:String(url),method:String(init.method),auth:new Headers(init.headers).get('authorization'),body:init.body?JSON.parse(String(init.body)):null});
    if(answer==='down')throw Error('connection refused');
    return new Response(JSON.stringify(answer.body),{status:answer.status,headers:{'content-type':'application/json'}});
  }) as typeof fetch;
  const door=whatsappAdapter({url:'http://door.test:8791',token:'synthetic-token',fetch:fake});
  const routes:[RuntimeOperation,string][]=[['telegram.identity','/internal/whatsapp/identity'],['telegram.presence','/internal/whatsapp/presence'],
    ['telegram.reply','/internal/whatsapp/reply'],['action.execute','/internal/whatsapp/action'],['telegram.refusal','/internal/whatsapp/refusal'],
    ['telegram.leave','/internal/whatsapp/leave'],['source.file','/internal/whatsapp/file']];
  for(const [operation,path] of routes) {
    assert.deepEqual(await door.call(operation,{chat_id:OWNER_WA}),{state:'done'});
    assert.deepEqual(seen.at(-1),{url:'http://door.test:8791'+path,method:'POST',auth:'Bearer synthetic-token',body:{chat_id:OWNER_WA}},operation);
  }
  await door.call('telegram.status',{});
  assert.deepEqual(seen.at(-1),{url:'http://door.test:8791/health',method:'GET',auth:null,body:null},'health is read without the token');
  // What stays Telegram's has no route: nothing is sent, and the call is refused as a missing ability.
  const offered=runtimeOperations.filter(op=>door.capabilities[op]).sort();
  assert.deepEqual(offered,[...routes.map(([op])=>op),'telegram.status'].sort());
  for(const operation of ['telegram.approval','telegram.notice','telegram.member_status','telegram.chat','guard.detect'] as const) {
    const before=seen.length;
    await assert.rejects(door.call(operation,{}),{status:409,code:'runtime_capability_unavailable'});
    assert.equal(seen.length,before,operation);
  }
  const fails=async(operation:RuntimeOperation,next:typeof answer,error:{status:number;code:string})=>{answer=next;await assert.rejects(door.call(operation,{}),error);};
  await fails('telegram.reply','down',{status:503,code:'whatsapp_unavailable'});
  await fails('telegram.reply',{status:429,body:{error:'slow_down'}},{status:429,code:'quota_paused'});
  await fails('telegram.reply',{status:400,body:{error:'invalid_request'}},{status:400,code:'whatsapp_rejected_request'});
  await fails('telegram.reply',{status:503,body:{error:'whatsapp_unavailable'}},{status:503,code:'whatsapp_unavailable'});
  await fails('source.file',{status:413,body:{error:'attachment_too_large'}},{status:413,code:'attachment_too_large'});
  await fails('telegram.reply',{status:413,body:{error:'attachment_too_large'}},{status:413,code:'whatsapp_unavailable'},);
  await fails('source.file',{status:500,body:'not json at all'},{status:500,code:'whatsapp_unavailable'});
  assert.ok(doorRejected(new HttpError(400,'whatsapp_rejected_request'))&&doorRejected(new HttpError(400,'telegram_rejected_request')));
  assert.ok(!doorRejected(new HttpError(503,'whatsapp_unavailable')));
});

test('front doors say per app what each door offers, and a call no door can take is told apart from a door that is down',async()=>{
  const door=(offered:RuntimeOperation[]):RuntimeAdapter=>({id:'x',capabilities:Object.fromEntries(runtimeOperations.map(op=>[op,offered.includes(op)])) as Record<RuntimeOperation,boolean>,
    call:async()=>({state:'done'})});
  const doors=frontDoors({telegram:door(['telegram.notice','telegram.reply']),whatsapp:door(['telegram.reply'])});
  assert.ok(doors.capabilities['telegram.notice'],'any door offering it');
  assert.ok(doors.offers('telegram','telegram.notice')&&!doors.offers('whatsapp','telegram.notice'),'but WhatsApp has no notices');
  assert.ok(doors.offers('whatsapp','telegram.reply')&&!doors.offers('slack','telegram.reply'));
  const refused=await doors.call('telegram.notice',{app:'whatsapp'}).catch(error=>error);
  assert.ok(doorUnavailable(refused));
  assert.ok(doorUnavailable(await doors.call('telegram.reply',{app:'slack'}).catch(error=>error)));
  assert.ok(!doorUnavailable(new HttpError(503,'whatsapp_unavailable'))&&!doorUnavailable(new HttpError(409,'chat_not_found'))&&!doorUnavailable(Error('x')));
});

test('a reply no door can take settles closed instead of being asked again forever',async()=>{
  const target={app:'whatsapp' as const,id:'a'.repeat(64),event_id:'b'.repeat(64),attempt:1,chat_id:OWNER_WA,message_id:'3EB0AAAA',archive_credential:'turn.x.y'};
  const reply={text:'Hi',session_id:'s'};
  const missing:RuntimeCall=async()=>{throw new HttpError(409,'front_door_unavailable');};
  const down:RuntimeCall=async()=>{throw new HttpError(503,'whatsapp_unavailable');};
  const options={notify:false,presence:true,sendClass:'reply' as const};
  assert.deepEqual(await sendReply(missing,target,'k',reply,options),{state:'failed',error_code:'front_door_unavailable'});
  assert.deepEqual(await sendReply(async()=>{throw new HttpError(409,'runtime_capability_unavailable');},target,'k',reply,options),{state:'failed',error_code:'front_door_unavailable'});
  assert.equal(await sendReply(down,target,'k',reply,options),null,'a door that is down is asked again');
  assert.deepEqual(await withdrawReply(missing,'whatsapp','b'.repeat(64),1),{state:'failed',error_code:'front_door_unavailable'});
  assert.equal(await withdrawReply(down,'whatsapp','b'.repeat(64),1),null);
  assert.equal(await botState(missing,'whatsapp'),'missing');
  assert.equal(await botState(down,'whatsapp'),'waiting');
  assert.equal(await botState(async()=>({state:'pairing_required'}),'whatsapp'),'waiting');
  assert.equal(await botState(async()=>({state:'recovering'}),'whatsapp'),'ready');
});

test('the owner\'s WhatsApp number setting is a pn id or nothing, and texts name no Telegram setting outside Telegram',()=>{
  assert.equal(whatsappOwnerId(undefined),null);assert.equal(whatsappOwnerId('  '),null);
  assert.equal(whatsappOwnerId(' '+OWNER_WA+' '),OWNER_WA);
  for(const bad of ['15550000001','lid:123456','g:120363000000000001','pn:0555','pn:1555 0000001','pn:+15550000001'])
    assert.throws(()=>whatsappOwnerId(bad),/Invalid WHATSAPP_OWNER_ID/,bad);
  assert.equal(noteLine({role:'anonymous',member:false},'left'),'left_anonymous');
  assert.equal(noteLine({role:'anonymous',member:false},'left','whatsapp'),'left_hidden');
  assert.equal(noteLine({role:'other',member:true},'left','whatsapp'),'left_member');
});

test('the owner\'s WhatsApp account is never a member, in the directory or as one to add',()=>{
  const restore=installChatsForTest({...fixtureChats(),ids:[...fixtureChats().ids,{app:'whatsapp',external_id:OWNER_WA,chat_id:OWNER,state:'current'}]});
  try {
    const policy={owner_id:OWNER,owner_chat:OWNER};
    assert.deepEqual(otherOwnerIds(policy),[{app:'whatsapp',external:OWNER_WA}]);
    assert.deepEqual(otherOwnerIds({...policy,whatsapp_owner_id:OTHER_WA}),[{app:'whatsapp',external:OWNER_WA},{app:'whatsapp',external:OTHER_WA}],
      'the configured number counts before app start made it the door');
    const member=digest('fixture:member:wa'),account=accountIdFor('whatsapp',OWNER_WA),other=accountIdFor('whatsapp',STRANGER_WA);
    const directory=memberDirectory({members:[{id:member,state:'active',group_talk:true,group_jobs:false,group_post_other:false,group_tools:false,tasks:'read',private_chat:true}],
      accounts:[{account_id:account,member_id:member},{account_id:other,member_id:member}],chats:[],presence:[],owner_account:accountIdFor('telegram',OWNER),
      other_owner_accounts:[account]});
    assert.equal(directory.memberOf(account),null,'the owner\'s WhatsApp account is the owner, even when linked');
    assert.equal(directory.memberOf(other)?.id,member);
    assert.deepEqual(directory.get(member)?.accounts,[other]);
    assert.throws(()=>memberDirectory({members:[],accounts:[],chats:[],presence:[],owner_account:null,other_owner_accounts:['not a digest']}),/owner_account/);
  }finally{restore();}
});

async function open():Promise<StorePools> {
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  return connectStores(config,passwords);
}
/** A WhatsApp update as its door writes it (spec: the envelope's revision is the update id). */
const update=(n:number,payload:Record<string,unknown>,scope:string):Envelope=>({version:1,channel:'whatsapp',key:`whatsapp:${BOT_WA}:update:${n}`,origin:'live',
  kind:'whatsapp_update',bot_id:BOT_WA,scope,source_id:String(n),revision:String(n),occurred_at:'1700000000',text:null,payload:{update_id:n,...payload}} as Envelope);
const doorsOf=async(stores:StorePools,external:string)=>(await stores.control.query(`SELECT i.chat_id,i.state,i.reason FROM chat_ids i
  WHERE i.connection_id=$1 AND i.external_id=$2`,[connectionIdFor('whatsapp'),external])).rows[0]??null;
const revision=async(stores:StorePools)=>Number((await stores.control.query('SELECT revision FROM chat_directory_state WHERE singleton')).rows[0].revision);

test('app start makes the configured number the owner chat\'s WhatsApp door: fresh, moved from a stray chat, changed and cleared; a dropped number gets a chat of its own',fixture,async()=>{
  const stores=await open();
  let policy:AssistantPolicy={enabled:true,owner_id:OWNER,group_ids:[]};
  const repository=new ChatRepository(stores,()=>policy),base=Date.now()%1000000;
  try {
    await seedChats(stores.control,legacyChats([OWNER],{owner:OWNER}));
    // Fresh: the owner's private chat gets the door, and the directory says so.
    policy={...policy,whatsapp_owner_id:OWNER_WA};
    let before=await revision(stores);
    assert.ok(await repository.startOwnerChat()>=1);
    assert.deepEqual(await doorsOf(stores,OWNER_WA),{chat_id:OWNER,state:'current',reason:null});
    assert.ok(await revision(stores)>before,'every process reloads its directory');
    assert.equal((await stores.control.query('SELECT 1 FROM chat_accounts WHERE id=$1',[accountIdFor('whatsapp',OWNER_WA)])).rowCount,1);
    await startChatDirectory(stores.control,()=>policy);
    assert.equal(ownerIn(policy,'whatsapp'),OWNER_WA);
    before=await revision(stores);
    assert.equal(await repository.startOwnerChat(),0,'a second start changes nothing');
    assert.equal(await revision(stores),before);

    // Stray: the owner's other number wrote before it was set, so a private chat of its own holds its id; it moves.
    const capture=new ChatRepository(stores,()=>policy),{CaptureCoordinator}=await import('../src/stores/capture.js'),{ArchiveRepository}=await import('../src/stores/archive.js');
    const coordinator=new CaptureCoordinator(new ArchiveRepository(stores.archive),stores.control,undefined,capture);
    await coordinator.capture(update(base+1,{message:{message_id:'3EB0STRAY01',date:1700000000,chat:{id:OTHER_WA,type:'private',first_name:'Other'},
      from:{id:OTHER_WA,is_bot:false,first_name:'Other'},text:'hello'}},OTHER_WA));
    const stray=chatIdFor('whatsapp',OTHER_WA);
    assert.deepEqual(await doorsOf(stores,OTHER_WA),{chat_id:stray,state:'current',reason:null},'first seen as a stranger\'s chat, off');
    policy={...policy,whatsapp_owner_id:OTHER_WA};
    assert.ok(await repository.startOwnerChat()>=2);
    assert.deepEqual(await doorsOf(stores,OTHER_WA),{chat_id:OWNER,state:'current',reason:null},'moved, not inserted twice');
    // The dropped number leaves the owner's chat for one of its own, off: whoever writes from it is never filed as the owner's.
    const dropped=chatIdFor('whatsapp',OWNER_WA);
    assert.deepEqual(await doorsOf(stores,OWNER_WA),{chat_id:dropped,state:'current',reason:null},'one current door per chat and app');
    assert.deepEqual((await stores.control.query('SELECT kind,state,account_id FROM chats WHERE id=$1',[dropped])).rows[0],
      {kind:'private',state:'off',account_id:accountIdFor('whatsapp',OWNER_WA)});
    await startChatDirectory(stores.control,()=>policy);
    assert.equal(chats().resolve('whatsapp',OWNER_WA),dropped);
    assert.equal(ownerIn(policy,'whatsapp'),OTHER_WA);
    assert.equal(chats().resolve('whatsapp',OTHER_WA),OWNER,'the earlier messages are the owner chat\'s now');
    assert.notEqual(ownerIn(policy,'whatsapp'),OWNER_WA,'the old number is nobody now');

    // Changed back: the number comes back to the owner's chat, and the other goes back to the chat it came from.
    policy={...policy,whatsapp_owner_id:OWNER_WA};
    await repository.startOwnerChat();
    assert.deepEqual(await doorsOf(stores,OWNER_WA),{chat_id:OWNER,state:'current',reason:null});
    assert.deepEqual(await doorsOf(stores,OTHER_WA),{chat_id:stray,state:'current',reason:null});

    // Cleared: no current door, so nobody on WhatsApp is the owner.
    policy={enabled:true,owner_id:OWNER,group_ids:[]};
    before=await revision(stores);
    assert.ok(await repository.startOwnerChat()>=1);
    assert.deepEqual(await doorsOf(stores,OWNER_WA),{chat_id:dropped,state:'current',reason:null});
    assert.equal((await stores.control.query(`SELECT count(*)::int AS n FROM chat_ids WHERE chat_id=$1 AND connection_id=$2`,[OWNER,connectionIdFor('whatsapp')])).rows[0].n,0);
    assert.ok(await revision(stores)>before);
    await startChatDirectory(stores.control,()=>policy);
    assert.equal(ownerIn(policy,'whatsapp'),null);

    // Only a person's id can be the owner's: a group's id is refused, and a group's row is never moved.
    const db=await stores.control.connect();
    try{await assert.rejects(ownerWhatsapp(db,OWNER,'g:120363000000000001'),{code:'invalid_whatsapp_owner_id'});}finally{db.release();}
  }finally{await stores.close();}
});

test('WhatsApp turns and sends go through the WhatsApp door: refusals know the bot, leaves and approved sends name the app, and a missing door settles',fixture,async()=>{
  const stores=await open(),root=await mkdtemp(join(tmpdir(),'nocheh-whatsapp-app-')),key='whatsapp-app:'+Date.now(),base=Date.now()%1000000;
  const GROUP='g:120363000000000001',OTHER_GROUP='g:120363000000000002';
  const configured:AssistantPolicy={enabled:true,owner_id:OWNER,group_ids:[],whatsapp_owner_id:OWNER_WA};
  const calls:{operation:string;input:Record<string,any>}[]=[];let execute:(input:Record<string,any>)=>Promise<Record<string,unknown>>=async()=>({state:'done'});
  const record=(operation:string,input:Record<string,unknown>)=>calls.push({operation,input});
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>configured,
    telegram:fixtureTelegram(record),
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:[]};
      record(operation,input);
      if(operation==='telegram.refusal'||operation==='telegram.leave'||operation==='telegram.notice')return {state:'done'};
      if(operation==='action.execute')return execute(input);
      throw new HttpError(409,'runtime_capability_unavailable');
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const epoch=async(family:string)=>({owner:'inngest' as const,epoch:Number((await stores.control.query('SELECT epoch FROM workflow_owners WHERE family=$1',[family])).rows[0].epoch)});
  const nocheh={id:BOT_WA,is_bot:true,first_name:'Nocheh'};
  const add=(n:number,group:string,by:string)=>services.capture.capture(update(n,{my_chat_member:{chat:{id:group,type:'group',title:'Bakery'},from:{id:by,is_bot:false,first_name:'Adder'},
    date:1700000000,old_chat_member:{status:'left',user:nocheh},new_chat_member:{status:'member',user:nocheh}}},group));
  const say=async(n:number,group:string,from:string,extra:Record<string,unknown>={})=>(await services.capture.capture(update(n,{message:{message_id:'3EB0'+n,date:1700000000,
    chat:{id:group,type:'group',title:'Bakery'},from:{id:from,is_bot:false,first_name:'Someone'},text:'hello there',...extra}},group))).source.reference;
  try {
    await services.guards.reconcile();await services.guards.setMode('on');
    await seedChats(stores.control,legacyChats([OWNER],{owner:OWNER}));
    await services.chats.startOwnerChat(configured);
    await startChatDirectory(stores.control,()=>configured);
    // The owner's add, by their WhatsApp number, turns the group on; a stranger's add of another is left through WhatsApp.
    await add(base+1,GROUP,OWNER_WA);await add(base+2,OTHER_GROUP,STRANGER_WA);
    const directory=await currentChats(),group=chatIdFor('whatsapp',GROUP),other=chatIdFor('whatsapp',OTHER_GROUP);
    assert.equal(directory.get(group)?.state,'active','the owner on WhatsApp added it');
    assert.equal(directory.get(other)?.state,'pending');
    await stores.control.query("UPDATE chat_state_events SET due_at=now() WHERE chat_id=ANY($1::text[]) AND state='waiting'",[[group,other]]);
    while(await services.chatAdds.settle()===20);
    const leaves=calls.filter(call=>call.operation==='telegram.leave');
    assert.equal(leaves.length,1);
    assert.deepEqual({...leaves[0]!.input,id:undefined},{app:'whatsapp',id:undefined,chat_id:OTHER_GROUP},'never a WhatsApp id to Telegram');
    assert.equal((await stores.control.query('SELECT state FROM chats WHERE id=$1',[other])).rows[0].state,'left');
    assert.equal(await services.chatAdds.leaveStands(digest('x'),OTHER_GROUP),false);

    // A stranger replying to Nocheh in the served group addresses it: they get the fixed reply, through WhatsApp.
    const replied=await say(base+3,GROUP,STRANGER_WA,{reply_to_message:{message_id:'3EB0BOT1',date:1700000000,chat:{id:GROUP,type:'group'},from:nocheh,text:'earlier'}});
    assert.equal((await services.telegram.run(replied.id,await epoch('telegram'))).state,'skipped');
    const refusal=calls.filter(call=>call.operation==='telegram.refusal').at(-1);
    assert.deepEqual(refusal&&{app:refusal.input.app,chat_id:refusal.input.chat_id,user_id:refusal.input.user_id,once:refusal.input.once},
      {app:'whatsapp',chat_id:GROUP,user_id:STRANGER_WA,once:'not_allowed'},'the bot is the envelope\'s, not read from a Telegram key');
    const quiet=calls.length,unaddressed=await say(base+4,GROUP,STRANGER_WA);
    await services.telegram.run(unaddressed.id,await epoch('telegram'));
    assert.equal(calls.filter((call,index)=>index>=quiet&&call.operation==='telegram.refusal').length,0,'a message that does not address Nocheh stays quiet');

    // The owner asks for a message to the group: the approved send goes to the WhatsApp door, which may deliver it; the
    // Telegram door may not.
    const asked=await say(base+5,GROUP,OWNER_WA);await services.guards.prepare(asked,'fixture',services.detect);
    const binding=await services.guards.state(),owner={admin:true,scope:null};
    const principal:Reader={admin:false,scope:group,space:group,turnEvent:asked.id,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
    const actions=services.telegramActions,authority=await epoch('actions');
    // The owner's own message to the group they asked in may be approved already (same-group sends); else the owner approves.
    const approve=async(id:string)=>{const action=await actions.inspect(owner,id);
      if(action.state==='proposed')await actions.decide(owner,{id,fingerprint:action.fingerprint,decision:'approve'});};
    let checked:unknown[]=[];
    execute=async input=>{
      checked=[await actions.authorizeDelivery(input),await actions.authorizeDelivery({...input,app:undefined}).catch(error=>error.code),
        await actions.authorizeDelivery({...input,app:'telegram'}).catch(error=>error.code)];
      return {state:'done'};
    };
    const sent=await actions.request(principal,{destination:'current',text:'Fresh bread at noon'});await approve(sent.id);
    assert.equal((await actions.run(sent.id,authority)).state,'completed');
    const executed=calls.filter(call=>call.operation==='action.execute').at(-1)!.input;
    assert.deepEqual([executed.app,executed.chat_id,executed.destination],['whatsapp',GROUP,group]);
    assert.deepEqual(checked,[{valid:true},'action_delivery_denied','action_delivery_denied']);

    // No door for the destination's app: nothing is sent, the send closes with its reason, and it is not tried again.
    execute=async()=>{throw new HttpError(409,'front_door_unavailable');};
    const lost=await actions.request(principal,{destination:'current',text:'Nobody can carry this'});await approve(lost.id);
    assert.equal((await actions.run(lost.id,authority)).state,'cancelled');
    assert.deepEqual((await stores.control.query('SELECT state,error_code FROM telegram_action_requests WHERE id=$1',[lost.id])).rows[0],
      {state:'cancelled',error_code:'destination_app_unavailable'});
    const tries=calls.filter(call=>call.operation==='action.execute').length;
    assert.equal((await actions.run(lost.id,authority)).state,'cancelled');
    assert.equal(calls.filter(call=>call.operation==='action.execute').length,tries);
  }finally{await stores.close();await rm(root,{recursive:true,force:true});}
});
