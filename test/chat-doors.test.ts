import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chatDirectory,chatIdFor,installChatsForTest,servedChats,type ChatIdRow,type ChatRow} from '../src/chats.js';
import {chatAddress,chatTarget,frontDoors} from '../src/frontdoor/doors.js';
import {appBindingOf} from '../src/frontdoor/telegram.js';
import {conversationScope,isOwnerIn,isOwnerInChat,ownerAccounts,ownerIn,talksIn} from '../src/assistant-policy.js';
import {runtimeOperations,type RuntimeAdapter,type RuntimeOperation} from '../src/runtime.js';
import {OWNER,fixtureChats} from './fixture-groups.js';

// Synthetic WhatsApp ids, in the shapes its front door writes (src/chat-app-ids.ts).
const OWNER_WA='pn:15550000001',STRANGER_WA='pn:15550000002',GROUP_WA='g:120363000000000001';
const WA_GROUP=chatIdFor('whatsapp',GROUP_WA);
const policy={enabled:true,owner_id:OWNER,group_ids:[]};

/** The fixture chats, the owner's private chat with a WhatsApp door too, and one served WhatsApp group. */
function doorsDirectory(extraIds:ChatIdRow[]=[],extraChats:ChatRow[]=[]) {
  const base=fixtureChats();
  return chatDirectory({...base,
    chats:[...base.chats,{id:WA_GROUP,app:'whatsapp',kind:'group',parent_id:null,topic_key:null,state:'active',title:'WA group',is_forum:false,account_id:null,app_type:'group'},...extraChats],
    ids:[...base.ids,{app:'whatsapp',external_id:OWNER_WA,chat_id:OWNER,state:'current'},{app:'whatsapp',external_id:GROUP_WA,chat_id:WA_GROUP,state:'current'},...extraIds]});
}
const message=(chat:string,type:string,user:string)=>({message:{message_id:1,date:1,chat:{id:chat,type},from:{id:user,is_bot:false},text:'hi'}});

test('a person\'s private chat is one chat with a door in each app; a group lives in one app',()=>{
  const directory=doorsDirectory();
  assert.deepEqual(directory.doors(OWNER),['telegram','whatsapp'],'the home app first');
  assert.equal(directory.resolve('whatsapp',OWNER_WA),OWNER,'both doors open the same chat');
  assert.equal(directory.resolve('telegram',OWNER),OWNER);
  assert.deepEqual(chatAddress(OWNER,undefined,directory),{app:'telegram',chat_id:OWNER},'Nocheh starts messages in the home app');
  assert.deepEqual(chatAddress(OWNER,'whatsapp',directory),{app:'whatsapp',chat_id:OWNER_WA});
  assert.deepEqual(appBindingOf(OWNER,'whatsapp',directory),{app:'whatsapp',chat:OWNER_WA,topic:null},'a reply goes back through its door');
  assert.deepEqual(chatTarget(WA_GROUP,undefined,directory),{app:'whatsapp',chat_id:GROUP_WA});
  assert.deepEqual(directory.doors(WA_GROUP),['whatsapp']);
  // A group has no door in another app, and an app the chat has no door in refuses a send.
  assert.equal(chatAddress(WA_GROUP,'telegram',directory),null);
  assert.throws(()=>chatTarget(WA_GROUP,'telegram',directory),{code:'chat_not_found'});
  assert.equal(directory.resolve('telegram',GROUP_WA),null,'an id is read only with its own app');
  // Each app keeps its own ids: an old WhatsApp id stays the owner's, and a second current one in an app is refused.
  const old=doorsDirectory([{app:'whatsapp',external_id:'pn:15550000009',chat_id:OWNER,state:'old'}]);
  assert.equal(old.resolve('whatsapp','pn:15550000009'),OWNER);
  assert.equal(old.appIds(OWNER,'whatsapp')?.chat,OWNER_WA);
  assert.throws(()=>doorsDirectory([{app:'whatsapp',external_id:'pn:15550000009',chat_id:OWNER,state:'current'}]));
  assert.throws(()=>doorsDirectory([{app:'telegram',external_id:'-1009000000001',chat_id:WA_GROUP,state:'old'}]),'a group\'s ids are all in its app');
});

test('the owner is told apart in each app by the owner chat\'s door there',()=>{
  const directory=doorsDirectory(),restore=installChatsForTest(directory);
  try {
    assert.equal(ownerIn(policy,'telegram'),OWNER);
    assert.equal(ownerIn(policy,'whatsapp'),OWNER_WA);
    assert.equal(ownerIn(policy,'slack'),null,'no door, no owner');
    assert.deepEqual(ownerAccounts(policy,directory),[{app:'telegram',external:OWNER},{app:'whatsapp',external:OWNER_WA}]);
    assert.deepEqual(servedChats(directory,ownerAccounts(policy,directory)).owner_accounts,[{app:'telegram',external:OWNER},{app:'whatsapp',external:OWNER_WA}]);
    assert.ok(isOwnerIn(policy,'whatsapp',OWNER_WA));
    assert.ok(!isOwnerIn(policy,'whatsapp',OWNER),'a Telegram id is nobody in WhatsApp');
    assert.ok(!isOwnerIn(policy,'telegram',OWNER_WA));
    assert.ok(isOwnerInChat(policy,WA_GROUP,OWNER_WA),'in a group, through the group\'s app');
    assert.ok(!isOwnerInChat(policy,WA_GROUP,OWNER));
    // The owner's WhatsApp messages reach the one owner chat; a stranger's reach nothing.
    assert.deepEqual(conversationScope(policy,message(OWNER_WA,'private',OWNER_WA),OWNER_WA,'whatsapp'),{owner:true,chat_id:OWNER,user_id:OWNER_WA});
    assert.equal(conversationScope(policy,message(STRANGER_WA,'private',STRANGER_WA),STRANGER_WA,'whatsapp'),null);
    // The owner in a served WhatsApp group is a group turn, as in Telegram; a stranger there is not heard.
    assert.deepEqual(conversationScope(policy,message(GROUP_WA,'group',OWNER_WA),GROUP_WA,'whatsapp'),{owner:false,chat_id:WA_GROUP,user_id:OWNER_WA});
    assert.ok(talksIn(policy,WA_GROUP,OWNER_WA,'whatsapp'));
    assert.equal(conversationScope(policy,message(GROUP_WA,'group',STRANGER_WA),GROUP_WA,'whatsapp'),null);
    // A WhatsApp message read as Telegram's names no chat: it fails closed.
    assert.equal(conversationScope(policy,message(OWNER_WA,'private',OWNER_WA),OWNER_WA,'telegram'),null);
  }finally{restore();}
});

test('each call goes to its app\'s front door, without the app\'s name',async()=>{
  const seen:[string,RuntimeOperation,unknown][]=[];
  const door=(id:string,offered:RuntimeOperation[]):RuntimeAdapter=>({id,
    capabilities:Object.fromEntries(runtimeOperations.map(op=>[op,offered.includes(op)])) as Record<RuntimeOperation,boolean>,
    call:async(operation,input)=>{seen.push([id,operation,input]);return {ok:true};}});
  const doors=frontDoors({telegram:door('telegram',['telegram.reply','source.file']),whatsapp:door('whatsapp',['telegram.reply'])});
  assert.equal(doors.id,'telegram+whatsapp');
  assert.ok(doors.capabilities['telegram.reply']&&doors.capabilities['source.file']&&!doors.capabilities['guard.detect']);
  await doors.call('telegram.reply',{app:'whatsapp',chat_id:OWNER_WA,text:'x'});
  await doors.call('telegram.reply',{chat_id:OWNER,text:'x'});
  assert.deepEqual(seen,[['whatsapp','telegram.reply',{chat_id:OWNER_WA,text:'x'}],['telegram','telegram.reply',{chat_id:OWNER,text:'x'}]],'Telegram when no app is named');
  await assert.rejects(doors.call('source.file',{app:'whatsapp',file_id:'f'}),{code:'runtime_capability_unavailable',status:409});
  await assert.rejects(doors.call('telegram.reply',{app:'slack',chat_id:'C1'}),{code:'front_door_unavailable',status:409});
  await assert.rejects(doors.call('telegram.reply',{app:'sms',chat_id:'1'}),{code:'front_door_unavailable'});
  assert.equal(frontDoors({}).id,'none');
});
