import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {proto,type GroupMetadata,type WAMessage,type WAMessageKey} from '@whiskeysockets/baileys';
import {attachmentRefs,envelope as validEnvelope} from '../src/archive.js';
import {conversationScope} from '../src/assistant-policy.js';
import {chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {telegramUpdateFacts} from '../src/chats-telegram-updates.js';
import {observedSource} from '../src/observed-source.js';
import {groupAddressing} from '../src/stores/telegram-dispatch.js';
import {RECORDINGS} from '../src/stores/reprocessing.js';
import {digest} from '../src/whatsapp/durable.js';
import {Counter,MessageStore,People} from '../src/whatsapp/store.js';
import type {Envelope,LinkStatus,Transport,TransportEvent} from '../src/whatsapp/types.js';
import {UpdateMapper} from '../src/whatsapp/updates.js';
import {OWNER,fixtureChats} from './fixture-groups.js';

/*
 * The WhatsApp door's update mapper (ADR-0333): what Baileys hands over, written as the updates the app reads. Every
 * fixture is the shape Baileys 7.0.0-rc14 emits, with synthetic numbers only, and each update produced is read back by
 * the app's own readers, so the shape is checked against its consumers and not against itself.
 */

const BOT='pn:15550000099',BOT_LID_JID='88000000000099@lid';
const OWNER_WA='pn:15550000001',OWNER_LID_JID='88000000000001@lid',OWNER_PN_JID='15550000001@s.whatsapp.net';
const ALICE='pn:15550000002',ALICE_LID_JID='88000000000002@lid',ALICE_PN_JID='15550000002@s.whatsapp.net';
const GROUP_JID='120363000000000001@g.us',GROUP_WA='g:120363000000000001';
const NOW=1_800_000_000_000,SENT=1_799_999_000;
const MEDIA={mediaKey:Buffer.alloc(32,7),fileSha256:Buffer.alloc(32,8),fileEncSha256:Buffer.alloc(32,9),directPath:'/v/t62.7117-24/fixture.enc',
  url:'https://mmg.whatsapp.net/v/t62.7117-24/fixture.enc'};

class FakeTransport implements Transport {
  account:LinkStatus['account']={pn:BOT,lid:'lid:88000000000099',name:'Nocheh'};
  readonly lids=new Map<string,string>([[OWNER_LID_JID,OWNER_PN_JID]]);
  readonly meta=new Map<string,GroupMetadata|'hang'>([[GROUP_JID,{id:GROUP_JID,subject:'Family',owner:undefined,participants:[]}]]);
  metaCalls=0;
  status():LinkStatus {return {state:'connected',error_code:null,account:this.account,last_connected_at:null,last_message_at:null,pairing:null,retry_at:null};}
  async start() {}
  async stop() {}
  onEvent() {}
  async sendText():Promise<WAMessage> {throw new Error('unused');}
  async react() {}
  async presence() {}
  async read() {}
  async groupMetadata(jid:string):Promise<GroupMetadata> {
    this.metaCalls+=1;
    const found=this.meta.get(jid);
    if(found==='hang')return new Promise<GroupMetadata>(()=>{});
    if(!found)throw new Error('item-not-found');
    return found;
  }
  async leaveGroup() {}
  async download():Promise<Buffer> {throw new Error('unused');}
  async pnForLid(jid:string) {return this.lids.get(jid)??null;}
  async lidForPn(jid:string) {for(const [lid,pn] of this.lids)if(pn===jid)return lid;return null;}
  async pair():Promise<{code:string;expires_at:string}> {throw new Error('unused');}
  async unlink() {}
}

function setup() {
  const directory=mkdtempSync(join(tmpdir(),'whatsapp-updates-'));
  const transport=new FakeTransport(),store=new MessageStore(directory),people=new People(directory),counter=new Counter(directory);
  const mapper=new UpdateMapper({transport,store,people,counter,directory,now:()=>NOW,titleWaitMs:50});
  return {directory,transport,store,people,counter,mapper,done:()=>rmSync(directory,{recursive:true,force:true})};
}
const messages=(...items:WAMessage[]):TransportEvent=>({type:'messages',messages:items,upsert:'notify'});
const privateKey=(id:string,over:Partial<WAMessageKey>={}):WAMessageKey=>({remoteJid:ALICE_LID_JID,remoteJidAlt:ALICE_PN_JID,fromMe:false,id,addressingMode:'lid',...over});
const groupKey=(id:string,participant=OWNER_LID_JID,participantAlt:string|undefined=OWNER_PN_JID):WAMessageKey=>
  ({remoteJid:GROUP_JID,fromMe:false,id,participant,...participantAlt?{participantAlt}:{},addressingMode:'lid'});
const fileId=(chat:string,id:string,kind:string)=>digest(chat+':'+id+':'+kind).slice(0,48);
/** Every envelope the mapper writes passes the archive's own envelope check. */
const valid=(found:Envelope[])=>{for(const item of found)validEnvelope(JSON.parse(JSON.stringify(item)));return found;};
// The owner's private chat has a WhatsApp door, and one WhatsApp group is served (as test/chat-doors.test.ts).
const policy={enabled:true,owner_id:OWNER,group_ids:[]};
function doors() {
  const base=fixtureChats(),group=chatIdFor('whatsapp',GROUP_WA);
  return {group,directory:chatDirectory({...base,
    chats:[...base.chats,{id:group,app:'whatsapp',kind:'group',parent_id:null,topic_key:null,state:'active',title:'Family',is_forum:false,account_id:null,app_type:'group'}],
    ids:[...base.ids,{app:'whatsapp',external_id:OWNER_WA,chat_id:OWNER,state:'current'},{app:'whatsapp',external_id:GROUP_WA,chat_id:group,state:'current'}]})};
}

test('a private text from a LID with its phone number is one envelope in the private chat of that number',async()=>{
  const {mapper,done}=setup();
  try {
    const raw:WAMessage={key:privateKey('3EB0A1B2C3D4E5F60001'),messageTimestamp:SENT,pushName:'Alice',message:{conversation:'hello there'}};
    const found=valid(await mapper.handle(messages(raw)));
    assert.deepEqual(found,[{version:1,channel:'whatsapp',origin:'live',key:`whatsapp:${BOT}:update:1`,bot_id:BOT,kind:'whatsapp_update',scope:ALICE,
      source_id:'3EB0A1B2C3D4E5F60001',revision:'1',occurred_at:String(SENT),text:'hello there',payload:{update_id:1,message:{message_id:'3EB0A1B2C3D4E5F60001',date:SENT,
        chat:{id:ALICE,type:'private',first_name:'Alice'},from:{id:ALICE,is_bot:false,first_name:'Alice'},text:'hello there'}}}]);
    const facts=telegramUpdateFacts(found[0]!.payload,ALICE,BOT,'whatsapp');
    assert.deepEqual(facts.chat,{external:ALICE,kind:'private',app_type:'private',title:'Alice',is_forum:null,username:null});
    assert.deepEqual(facts.people,[{external:ALICE,bot:false,display_name:'Alice',username:null}]);
    assert.equal((observedSource(found[0]!).metadata as {audience?:{topic_state?:string}}|undefined)?.audience?.topic_state,'none','no topic key is ever written');
    // The same message again (a redelivery), the door's own echo, a status update and a newsletter post write nothing.
    assert.deepEqual(await mapper.handle(messages(raw)),[]);
    assert.deepEqual(await mapper.handle(messages({...raw,key:privateKey('3EB0A1B2C3D4E5F60002',{fromMe:true})})),[]);
    assert.deepEqual(await mapper.handle(messages({...raw,key:{remoteJid:'status@broadcast',participant:ALICE_LID_JID,fromMe:false,id:'3EB0A1B2C3D4E5F60003'}})),[]);
    assert.deepEqual(await mapper.handle(messages({...raw,key:{remoteJid:'120363000000000009@newsletter',fromMe:false,id:'3EB0A1B2C3D4E5F60004'}})),[]);
    // A reaction or a poll vote inside a message, a deletion and a group notice are not messages.
    for(const message of [{reactionMessage:{key:privateKey('3EB0A1B2C3D4E5F60001'),text:'👍'}},{protocolMessage:{type:proto.Message.ProtocolMessage.Type.REVOKE,key:privateKey('3EB0A1B2C3D4E5F60001')}},
      {pollUpdateMessage:{}}])
      assert.deepEqual(await mapper.handle(messages({...raw,key:privateKey('3EB0A1B2C3D4E5F60005'),message})),[],Object.keys(message).join());
    assert.deepEqual(await mapper.handle(messages({key:groupKey('3EB0A1B2C3D4E5F60006'),messageStubType:27,messageTimestamp:SENT})),[]);
    // The next envelope takes the next update_id: nothing above used one.
    const next=await mapper.handle(messages({...raw,key:privateKey('3EB0A1B2C3D4E5F60007'),message:{conversation:'again'}}));
    assert.equal(next[0]!.payload.update_id,2);
  } finally {done();}
});

test('the owner is written as the pinned number, from a LID alone too, and Nocheh answers them in the owner chat',async()=>{
  const {mapper,people,done}=setup();
  const {directory}=doors(),restore=installChatsForTest(directory);
  try {
    // Seen once by LID before the owner's number was known: the pin still wins.
    assert.equal(people.canonical({lid:OWNER_LID_JID}),'lid:88000000000001');
    people.pin(OWNER_WA);
    const found=valid(await mapper.handle(messages({key:{remoteJid:OWNER_LID_JID,fromMe:false,id:'3EB0B1000000000001',addressingMode:'lid'},
      messageTimestamp:SENT,pushName:'Owner',message:{extendedTextMessage:{text:'what is on today?'}}})));
    assert.equal(found[0]!.scope,OWNER_WA);
    assert.deepEqual(conversationScope(policy,found[0]!.payload,found[0]!.scope,'whatsapp'),{owner:true,chat_id:OWNER,user_id:OWNER_WA});
    // A stranger is written under the id WhatsApp gives, and is nobody the app answers.
    const stranger=valid(await mapper.handle(messages({key:{remoteJid:'88000000000005@lid',fromMe:false,id:'3EB0B1000000000002'},messageTimestamp:SENT,
      message:{conversation:'hi'}})));
    assert.equal(stranger[0]!.scope,'lid:88000000000005');
    assert.equal(conversationScope(policy,stranger[0]!.payload,stranger[0]!.scope,'whatsapp'),null);
    // Seen later with a phone number, the stranger keeps that first id: one person, one chat.
    const later=await mapper.handle(messages({key:{remoteJid:'88000000000005@lid',remoteJidAlt:'15550000005@s.whatsapp.net',fromMe:false,id:'3EB0B1000000000003'},
      messageTimestamp:SENT,message:{conversation:'hi again'}}));
    assert.equal(later[0]!.scope,'lid:88000000000005');
  } finally {restore();done();}
});

test('a group mention of Nocheh is a text_mention of bot_id, with the group title, and addresses the bot',async()=>{
  const {mapper,done}=setup();
  const {directory,group}=doors(),restore=installChatsForTest(directory);
  try {
    const text='@88000000000099 what time is the dinner? 🍲';
    const found=valid(await mapper.handle(messages({key:groupKey('3EB0C1000000000001'),messageTimestamp:SENT,pushName:'Owner',
      message:{extendedTextMessage:{text,contextInfo:{mentionedJid:[BOT_LID_JID,'88000000000002@lid']}}}})));
    assert.deepEqual(found[0]!.payload,{update_id:1,message:{message_id:'3EB0C1000000000001',date:SENT,chat:{id:GROUP_WA,type:'group',title:'Family'},
      from:{id:OWNER_WA,is_bot:false,first_name:'Owner'},text,entities:[{type:'text_mention',offset:0,length:15,user:{id:BOT,is_bot:true,first_name:'Nocheh'}}]}});
    assert.equal(found[0]!.scope,GROUP_WA);
    assert.deepEqual(groupAddressing(found[0]!.payload,BOT),{direct:true,handles:[]});
    assert.deepEqual(conversationScope(policy,found[0]!.payload,GROUP_WA,'whatsapp'),{owner:false,chat_id:group,user_id:OWNER_WA});
    const facts=telegramUpdateFacts(found[0]!.payload,GROUP_WA,BOT,'whatsapp');
    assert.equal(facts.chat?.title,'Family');
    assert.deepEqual(facts.memberships.map(m=>[m.person.external,m.state]),[[OWNER_WA,'in']]);
    // Someone else's mention, without Nocheh's, does not address it.
    const other=await mapper.handle(messages({key:groupKey('3EB0C1000000000002',ALICE_LID_JID,ALICE_PN_JID),messageTimestamp:SENT,
      message:{extendedTextMessage:{text:'@88000000000001 hi',contextInfo:{mentionedJid:[OWNER_LID_JID]}}}}));
    assert.equal((other[0]!.payload.message as Record<string,unknown>).entities,undefined);
    assert.deepEqual(groupAddressing(other[0]!.payload,BOT),{direct:false,handles:[]});
  } finally {restore();done();}
});

test('a group title never holds a message more than the wait, and is left out when unknown',async()=>{
  const {mapper,transport,done}=setup();
  try {
    transport.meta.set(GROUP_JID,'hang');
    const started=Date.now();
    const found=valid(await mapper.handle(messages({key:groupKey('3EB0D1000000000001'),messageTimestamp:SENT,message:{conversation:'hi'}})));
    assert.ok(Date.now()-started<2000);
    assert.deepEqual((found[0]!.payload.message as Record<string,unknown>).chat,{id:GROUP_WA,type:'group'});
    // A failed fetch is not retried for every message of a burst.
    await mapper.handle(messages({key:groupKey('3EB0D1000000000002'),messageTimestamp:SENT,message:{conversation:'hi'}}));
    assert.equal(transport.metaCalls,1);
    // A subject change WhatsApp announces is the title from then on.
    await mapper.handle({type:'groups-update',groups:[{id:GROUP_JID,subject:'Family trip'}]});
    const renamed=await mapper.handle(messages({key:groupKey('3EB0D1000000000003'),messageTimestamp:SENT,message:{conversation:'hi'}}));
    assert.equal(((renamed[0]!.payload.message as Record<string,unknown>).chat as Record<string,unknown>).title,'Family trip');
  } finally {done();}
});

test('a reply to Nocheh quotes its delivered message as bot_id; the delivered copy is a whatsapp_delivered_message',async()=>{
  const {mapper,store,done}=setup();
  const {directory}=doors(),restore=installChatsForTest(directory);
  try {
    const sent:WAMessage={key:{remoteJid:GROUP_JID,fromMe:true,id:'3EB0E1000000000001'},messageTimestamp:SENT,message:proto.Message.fromObject({extendedTextMessage:{text:'Dinner is at 8.'}})};
    const delivered=mapper.delivered({chat:GROUP_WA,sent,text:'Dinner is at 8.',send_class:'reply',answers:'a'.repeat(64),reply_to:null});
    valid([delivered]);
    assert.deepEqual(delivered,{version:1,channel:'whatsapp',origin:'live',key:`whatsapp:${BOT}:delivered:${GROUP_WA}:3EB0E1000000000001`,bot_id:BOT,
      kind:'whatsapp_delivered_message',scope:GROUP_WA,source_id:'3EB0E1000000000001',revision:'0',occurred_at:String(SENT),text:'Dinner is at 8.',
      payload:{message:{message_id:'3EB0E1000000000001',date:SENT,chat:{id:GROUP_WA,type:'group'},from:{id:BOT,is_bot:true,first_name:'Nocheh'},text:'Dinner is at 8.'},
        send_class:'reply',answers:'a'.repeat(64)}});
    assert.equal(store.get(GROUP_WA,'3EB0E1000000000001')?.from_me,true,'kept so WhatsApp can have it again');
    // Quoting Nocheh by its LID (as WhatsApp does in a LID group) is a reply to bot_id.
    const reply=valid(await mapper.handle(messages({key:groupKey('3EB0E1000000000002',ALICE_LID_JID,ALICE_PN_JID),messageTimestamp:SENT+60,pushName:'Alice',
      message:{extendedTextMessage:{text:'and dessert?',contextInfo:{stanzaId:'3EB0E1000000000001',participant:BOT_LID_JID,
        quotedMessage:{conversation:'Dinner is at 8.'}}}}})));
    const message=reply[0]!.payload.message as Record<string,unknown>;
    assert.deepEqual(message.reply_to_message,{message_id:'3EB0E1000000000001',date:SENT,chat:{id:GROUP_WA,type:'group'},from:{id:BOT,is_bot:true,first_name:'Nocheh'},text:'Dinner is at 8.'});
    assert.deepEqual(groupAddressing(reply[0]!.payload,BOT),{direct:true,handles:[]});
    const relations=observedSource(reply[0]!).relations??[];
    assert.ok(relations.some(r=>r.kind==='reply_to'&&r.target.external_id==='3EB0E1000000000001'),'the reply resolves to the delivered message');
    // A quote the door never saw still names its author; a quote of a status update is no reply here.
    const unknown=await mapper.handle(messages({key:privateKey('3EB0E1000000000003'),messageTimestamp:SENT,
      message:{extendedTextMessage:{text:'this one',contextInfo:{stanzaId:'3EB0E10000000000FF',participant:ALICE_LID_JID,quotedMessage:{imageMessage:{caption:'old photo'}}}}}}));
    assert.deepEqual((unknown[0]!.payload.message as Record<string,unknown>).reply_to_message,
      {message_id:'3EB0E10000000000FF',chat:{id:ALICE,type:'private',first_name:'Alice'},from:{id:ALICE,is_bot:false,first_name:'Alice'},caption:'old photo'});
    const status=await mapper.handle(messages({key:privateKey('3EB0E1000000000004'),messageTimestamp:SENT,
      message:{extendedTextMessage:{text:'nice',contextInfo:{stanzaId:'3EB0E10000000000FE',participant:ALICE_LID_JID,remoteJid:'status@broadcast'}}}}));
    assert.equal((status[0]!.payload.message as Record<string,unknown>).reply_to_message,undefined);
    // A forward carries someone else's words.
    const forward=await mapper.handle(messages({key:privateKey('3EB0E1000000000005'),messageTimestamp:SENT,
      message:{extendedTextMessage:{text:'/approve',contextInfo:{isForwarded:true,forwardingScore:1}}}}));
    assert.deepEqual((forward[0]!.payload.message as Record<string,unknown>).forward_origin,{type:'hidden_user',date:SENT});
    assert.throws(()=>mapper.delivered({chat:'15550000002@s.whatsapp.net' as never,sent,text:'x',send_class:null,answers:null,reply_to:null}),/invalid_delivered_message/);
  } finally {restore();done();}
});

test('a voice note, a photo with a caption and a document are files the app fetches by file_id alone',async()=>{
  const {mapper,store,done}=setup();
  try {
    const voice=valid(await mapper.handle(messages({key:privateKey('3EB0F1000000000001'),messageTimestamp:SENT,pushName:'Alice',
      message:proto.Message.fromObject({audioMessage:{...MEDIA,mimetype:'audio/ogg; codecs=opus',fileLength:4096,seconds:7,ptt:true}})})));
    const voiceId=fileId(ALICE,'3EB0F1000000000001','voice');
    assert.deepEqual((voice[0]!.payload.message as Record<string,unknown>).voice,{file_id:voiceId,mime_type:'audio/ogg; codecs=opus',duration:7,file_size:4096});
    assert.equal(voice[0]!.text,null);
    const refs=attachmentRefs(voice[0]!.payload);
    assert.deepEqual(refs.map(ref=>[ref.kind,ref.ref]),[['voice',voiceId]]);
    assert.ok(RECORDINGS.includes(refs[0]!.kind),'a voice note goes to the transcriber');
    const media=store.media(voiceId);
    assert.equal(media?.kind,'voice');
    const revived=store.waMessage(media!.stored);
    assert.deepEqual(Buffer.from(revived.message!.audioMessage!.mediaKey!),MEDIA.mediaKey,'the media key survives the store, so the file downloads later');
    assert.equal(revived.message!.audioMessage!.directPath,MEDIA.directPath);

    const photo=valid(await mapper.handle(messages({key:privateKey('3EB0F1000000000002'),messageTimestamp:SENT,
      message:{ephemeralMessage:{message:{imageMessage:{...MEDIA,mimetype:'image/jpeg',caption:'our receipt',fileLength:52000,width:960,height:1280,jpegThumbnail:Buffer.alloc(10)}}}}})));
    const photoId=fileId(ALICE,'3EB0F1000000000002','photo');
    const message=photo[0]!.payload.message as Record<string,unknown>;
    assert.deepEqual(message.photo,[{file_id:photoId,file_unique_id:photoId,width:960,height:1280,file_size:52000}]);
    assert.equal(message.caption,'our receipt');
    assert.equal(photo[0]!.text,'our receipt');
    assert.deepEqual(attachmentRefs(photo[0]!.payload).map(ref=>[ref.kind,ref.ref]),[['photo',photoId]],'one picture, read by vision');

    const document=valid(await mapper.handle(messages({key:privateKey('3EB0F1000000000003'),messageTimestamp:SENT,
      message:{documentWithCaptionMessage:{message:{documentMessage:{...MEDIA,mimetype:'application/pdf',fileName:'plan.pdf',fileLength:1234,caption:'see this'}}}}})));
    const documentId=fileId(ALICE,'3EB0F1000000000003','document');
    assert.deepEqual((document[0]!.payload.message as Record<string,unknown>).document,{file_id:documentId,file_name:'plan.pdf',mime_type:'application/pdf',file_size:1234});
    assert.equal(document[0]!.text,'see this');
    assert.equal(store.media(documentId)?.kind,'document');
    assert.equal(store.media('0'.repeat(48)),null);
  } finally {done();}
});

test('an edit repeats the original message with its new text; only its author edits it, once',async()=>{
  const {mapper,done}=setup();
  const {directory}=doors(),restore=installChatsForTest(directory);
  try {
    await mapper.handle(messages({key:privateKey('3EB0A1000000000001'),messageTimestamp:SENT,pushName:'Alice',message:{conversation:'meet at 7'}}));
    const edit=(id:string,key:WAMessageKey,text:string):WAMessage=>({key,messageTimestamp:SENT+100,
      message:{editedMessage:{message:{protocolMessage:{key:{remoteJid:ALICE_LID_JID,fromMe:false,id},type:proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
        editedMessage:{conversation:text},timestampMs:(SENT+90)*1000}}}}});
    const found=valid(await mapper.handle(messages(edit('3EB0A1000000000001',privateKey('3EB0A1000000000009'),'meet at 8'))));
    assert.deepEqual(found,[{version:1,channel:'whatsapp',origin:'live',key:`whatsapp:${BOT}:update:2`,bot_id:BOT,kind:'whatsapp_update',scope:ALICE,
      source_id:'3EB0A1000000000001',revision:'2',occurred_at:String(SENT+90),text:'meet at 8',payload:{update_id:2,edited_message:{message_id:'3EB0A1000000000001',
        date:SENT,chat:{id:ALICE,type:'private',first_name:'Alice'},from:{id:ALICE,is_bot:false,first_name:'Alice'},text:'meet at 8',edit_date:SENT+90}}}]);
    assert.equal(conversationScope(policy,found[0]!.payload,ALICE,'whatsapp'),null,'an edit is archived, never answered');
    assert.equal(telegramUpdateFacts(found[0]!.payload,ALICE,BOT,'whatsapp').message,true);
    // The same edit stanza again, an edit of a message the door never saw, and someone else's edit write nothing.
    assert.deepEqual(await mapper.handle(messages(edit('3EB0A1000000000001',privateKey('3EB0A1000000000009'),'meet at 8'))),[]);
    assert.deepEqual(await mapper.handle(messages(edit('3EB0A10000000000FF',privateKey('3EB0A100000000000A'),'meet at 9'))),[]);
    const other=edit('3EB0A1000000000001',groupKey('3EB0A100000000000B'),'meet at 9');
    await mapper.handle(messages({key:groupKey('3EB0A100000000000C',ALICE_LID_JID,ALICE_PN_JID),messageTimestamp:SENT,message:{conversation:'group words'}}));
    const forged=edit('3EB0A100000000000C',groupKey('3EB0A100000000000D'),'not yours');
    assert.deepEqual(await mapper.handle(messages(other)),[]);
    assert.deepEqual(await mapper.handle(messages(forged)),[],'the owner cannot edit Alice\'s group message');
  } finally {restore();done();}
});

test('reactions carry the reaction they replace; repeats and Nocheh\'s own reactions write nothing',async()=>{
  const {mapper,done}=setup();
  try {
    await mapper.handle(messages({key:privateKey('3EB0B1000000000001'),messageTimestamp:SENT,pushName:'Alice',message:{conversation:'done!'}}));
    const target={remoteJid:ALICE_LID_JID,fromMe:false,id:'3EB0B1000000000001'};
    const react=(id:string,text:string,fromMe=false)=>({type:'reactions' as const,reactions:[{key:target,
      reaction:{key:{remoteJid:ALICE_LID_JID,remoteJidAlt:ALICE_PN_JID,fromMe,id},text,senderTimestampMs:(SENT+5)*1000}}]});
    const reaction=(found:Envelope[])=>found.map(item=>[item.source_id,item.text,(item.payload.message_reaction as Record<string,unknown>)]);
    const added=valid(await mapper.handle(react('3EB0B2000000000001','👍')));
    assert.deepEqual(reaction(added),[['3EB0B1000000000001',null,{chat:{id:ALICE,type:'private'},message_id:'3EB0B1000000000001',
      user:{id:ALICE,is_bot:false,first_name:'Alice'},date:SENT+5,old_reaction:[],new_reaction:[{type:'emoji',emoji:'👍'}]}]]);
    const observed=(observedSource(added[0]!).metadata as {reaction?:{added?:unknown;sequence?:unknown}}|undefined)?.reaction;
    assert.deepEqual(observed?.added,[{type:'emoji',emoji:'👍'}]);
    assert.equal(observed?.sequence,'2','the update_id orders reactions');
    assert.deepEqual(await mapper.handle(react('3EB0B2000000000001','👍')),[],'the same reaction stanza again');
    const changed=await mapper.handle(react('3EB0B2000000000002','❤️'));
    assert.deepEqual(reaction(changed)[0]![2],{chat:{id:ALICE,type:'private'},message_id:'3EB0B1000000000001',user:{id:ALICE,is_bot:false,first_name:'Alice'},
      date:SENT+5,old_reaction:[{type:'emoji',emoji:'👍'}],new_reaction:[{type:'emoji',emoji:'❤️'}]});
    const removed=await mapper.handle(react('3EB0B2000000000003',''));
    assert.deepEqual([(removed[0]!.payload.message_reaction as Record<string,unknown>).old_reaction,(removed[0]!.payload.message_reaction as Record<string,unknown>).new_reaction],
      [[{type:'emoji',emoji:'❤️'}],[]]);
    assert.deepEqual(await mapper.handle(react('3EB0B2000000000004','')),[],'nothing left to remove');
    assert.deepEqual(await mapper.handle(react('3EB0B2000000000005','👀',true)),[],'Nocheh\'s own presence reaction');
  } finally {done();}
});

test('Nocheh added by the owner, then removed, is one my_chat_member each; repeats across restarts write nothing',async()=>{
  const {directory,transport,store,people,counter,mapper,done}=setup();
  try {
    const change=(action:'add'|'remove',author:string,authorPn:string|undefined,participant={id:BOT_LID_JID,phoneNumber:'15550000099@s.whatsapp.net'}):TransportEvent=>
      ({type:'group-participants',id:GROUP_JID,author,...authorPn?{authorPn}:{},participants:[participant],action});
    const added=valid(await mapper.handle(change('add',OWNER_LID_JID,OWNER_PN_JID)));
    assert.deepEqual(added,[{version:1,channel:'whatsapp',origin:'live',key:`whatsapp:${BOT}:update:1`,bot_id:BOT,kind:'whatsapp_update',scope:GROUP_WA,source_id:'1',
      revision:'1',occurred_at:String(NOW/1000),text:null,payload:{update_id:1,my_chat_member:{chat:{id:GROUP_WA,type:'group',title:'Family'},from:{id:OWNER_WA,is_bot:false},
        date:NOW/1000,old_chat_member:{user:{id:BOT,is_bot:true},status:'left'},new_chat_member:{user:{id:BOT,is_bot:true},status:'member'}}}}]);
    assert.equal('message' in added[0]!.payload,false);
    assert.deepEqual(telegramUpdateFacts(added[0]!.payload,GROUP_WA,BOT,'whatsapp').bot_status,
      {was_in:false,now_in:true,by:{external:OWNER_WA,bot:false,display_name:null,username:null},anonymous:false,self:false});
    // A reconnect that repeats the add, here in a new mapper as after a restart, writes nothing.
    const again=new UpdateMapper({transport,store,people,counter,directory,now:()=>NOW,titleWaitMs:50});
    assert.deepEqual(await again.handle(change('add',OWNER_LID_JID,OWNER_PN_JID)),[]);
    assert.deepEqual(await again.handle({type:'groups-upsert',groups:[{id:GROUP_JID,subject:'Family',owner:OWNER_LID_JID,participants:[{id:BOT_LID_JID}]}]}),[]);
    const kicked=valid(await again.handle(change('remove',ALICE_LID_JID,ALICE_PN_JID)));
    assert.deepEqual(telegramUpdateFacts(kicked[0]!.payload,GROUP_WA,BOT,'whatsapp').bot_status,
      {was_in:true,now_in:false,by:{external:ALICE,bot:false,display_name:null,username:null},anonymous:false,self:false});
    assert.equal(((kicked[0]!.payload.my_chat_member as Record<string,unknown>).new_chat_member as Record<string,unknown>).status,'kicked');
    assert.equal(((kicked[0]!.payload.my_chat_member as Record<string,unknown>).chat as Record<string,unknown>).title,'Family','from the cache once out');
    // Created anew with Nocheh in it by the owner, then Nocheh leaving on its own.
    const created=await again.handle({type:'groups-upsert',groups:[{id:GROUP_JID,subject:'Family',owner:OWNER_LID_JID,ownerPn:OWNER_PN_JID,participants:[{id:BOT_LID_JID}]}]});
    assert.equal(telegramUpdateFacts(created[0]!.payload,GROUP_WA,BOT,'whatsapp').bot_status?.by?.external,OWNER_WA);
    const left=await again.handle(change('remove',BOT_LID_JID,undefined));
    assert.deepEqual(telegramUpdateFacts(left[0]!.payload,GROUP_WA,BOT,'whatsapp').bot_status,
      {was_in:true,now_in:false,by:{external:BOT,bot:true,display_name:'Nocheh',username:null},anonymous:false,self:true});
  } finally {done();}
});

test('a member joining or leaving is a chat_member update the chat records read',async()=>{
  const {mapper,done}=setup();
  try {
    const joined=valid(await mapper.handle({type:'group-participants',id:GROUP_JID,author:OWNER_LID_JID,authorPn:OWNER_PN_JID,
      participants:[{id:'88000000000003@lid',phoneNumber:'15550000003@s.whatsapp.net'}],action:'add'}));
    assert.deepEqual(joined[0]!.payload.chat_member,{chat:{id:GROUP_WA,type:'group',title:'Family'},from:{id:OWNER_WA,is_bot:false},date:NOW/1000,
      old_chat_member:{user:{id:'pn:15550000003',is_bot:false},status:'left'},new_chat_member:{user:{id:'pn:15550000003',is_bot:false},status:'member'}});
    assert.deepEqual(telegramUpdateFacts(joined[0]!.payload,GROUP_WA,BOT,'whatsapp').memberships.map(m=>[m.person.external,m.state]),[['pn:15550000003','in']]);
    const left=await mapper.handle({type:'group-participants',id:GROUP_JID,author:'88000000000003@lid',participants:[{id:'88000000000003@lid'}],action:'remove'});
    assert.equal(((left[0]!.payload.chat_member as Record<string,unknown>).new_chat_member as Record<string,unknown>).status,'left');
    assert.deepEqual(telegramUpdateFacts(left[0]!.payload,GROUP_WA,BOT,'whatsapp').memberships.map(m=>[m.person.external,m.state]),[['pn:15550000003','left']]);
    assert.deepEqual(await mapper.handle({type:'group-participants',id:GROUP_JID,author:OWNER_LID_JID,participants:[{id:'88000000000003@lid'}],action:'promote'}),[]);
  } finally {done();}
});

test('until the door knows its own account it writes nothing',async()=>{
  const {mapper,transport,done}=setup();
  try {
    transport.account={pn:null,lid:null,name:null};
    assert.equal(mapper.bot(),null);
    assert.deepEqual(await mapper.handle(messages({key:privateKey('3EB0C1000000000001'),messageTimestamp:SENT,message:{conversation:'hi'}})),[]);
    assert.throws(()=>mapper.delivered({chat:ALICE,sent:{key:{id:'3EB0C1000000000009'}},text:'x',send_class:null,answers:null,reply_to:null}),/whatsapp_not_linked/);
  } finally {done();}
});
