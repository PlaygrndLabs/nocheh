import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {proto} from '@whiskeysockets/baileys';
import {digest} from '../src/whatsapp/durable.js';
import {Counter,MESSAGE_RETENTION_DAYS,MessageStore,People} from '../src/whatsapp/store.js';
import type {StoredMessage} from '../src/whatsapp/types.js';

/*
 * What the WhatsApp door remembers (ADR-0333): its messages (to quote, edit, react to, download and give back to
 * WhatsApp), one id per person, and an update_id that never goes back. Synthetic numbers only.
 */

const ALICE='pn:15550000002',OWNER='pn:15550000001';
const temporary=()=>mkdtempSync(join(tmpdir(),'whatsapp-store-'));
const NOW=1_800_000_000_000,DATE=NOW/1000-60;
const fileId=(chat:string,id:string,kind:string)=>digest(chat+':'+id+':'+kind).slice(0,48);
function voice(id='3EB0A1000000000001',date=DATE):StoredMessage {
  const file_id=fileId(ALICE,id,'voice');
  return {chat:ALICE,id,key:{remoteJid:'88000000000002@lid',remoteJidAlt:'15550000002@s.whatsapp.net',fromMe:false,id},from:ALICE,from_me:false,date,
    message:proto.Message.fromObject({audioMessage:{mimetype:'audio/ogg; codecs=opus',fileLength:4096,seconds:7,ptt:true,mediaKey:Buffer.alloc(32,7),
      directPath:'/v/t62.7117-24/fixture.enc',url:'https://mmg.whatsapp.net/v/t62.7117-24/fixture.enc'}}),
    update:{message_id:id,date,chat:{id:ALICE,type:'private'},from:{id:ALICE,is_bot:false},voice:{file_id,mime_type:'audio/ogg; codecs=opus',duration:7,file_size:4096},
      reply_to_message:{message_id:'3EB0A10000000000FF',photo:[{file_id:fileId(ALICE,'3EB0A10000000000FF','photo')}]}},reactions:{}};
}

test('a stored message comes back whole, its proto revived with its keys and sizes, and its file found by file_id',()=>{
  const directory=temporary();
  try {
    const store=new MessageStore(directory),stored=voice();
    store.put(stored);
    const back=store.get(ALICE,stored.id)!;
    assert.deepEqual(back.update,stored.update);
    assert.deepEqual(back.key,stored.key);
    const message=store.waMessage(back);
    assert.deepEqual(message.key,stored.key);
    assert.equal(message.messageTimestamp,DATE);
    assert.deepEqual(Buffer.from(message.message!.audioMessage!.mediaKey!),Buffer.alloc(32,7));
    assert.equal(Number(message.message!.audioMessage!.fileLength),4096);
    assert.equal(message.message!.audioMessage!.ptt,true);
    // From a new store too, as after a restart.
    const media=new MessageStore(directory).media(fileId(ALICE,stored.id,'voice'));
    assert.equal(media?.kind,'voice');
    assert.equal(media?.stored.id,stored.id);
    // A quoted message's file is that message's own, never this one's; an unknown or malformed file_id is nothing.
    assert.equal(store.media(fileId(ALICE,'3EB0A10000000000FF','photo')),null);
    assert.equal(store.media('0'.repeat(48)),null);
    assert.equal(store.media('../../etc/passwd'),null);
    // Messages are kept under their chat: the same id elsewhere is another message.
    assert.equal(store.get(OWNER,stored.id),null);
    assert.equal(store.get(ALICE,'not/an/id'),null);
    assert.throws(()=>store.put({...stored,chat:'15550000002@s.whatsapp.net' as never}),/invalid_stored_message/);
    assert.throws(()=>store.put({...stored,id:'../x'}),/invalid_stored_message/);
    // Files are the owner's only: written 0600.
    const name=digest(ALICE+':'+stored.id)+'.json';
    assert.equal(readdirSync(join(directory,'messages')).includes(name),true);
    assert.equal(statSync(join(directory,'messages',name)).mode&0o777,0o600);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('a file index entry whose message no longer names the file finds nothing',()=>{
  const directory=temporary();
  try {
    const store=new MessageStore(directory),stored=voice();
    store.put(stored);
    // The message is written again without its file (as a stub would be): its old file_id points at nothing.
    store.put({...stored,update:null});
    assert.equal(store.media(fileId(ALICE,stored.id,'voice')),null);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('prune drops messages past the retention, their file_ids, and files that no longer parse',()=>{
  const directory=temporary();
  try {
    const store=new MessageStore(directory),old=voice('3EB0A1000000000001',DATE-MESSAGE_RETENTION_DAYS*86400-10),fresh=voice('3EB0A1000000000002');
    store.put(old);store.put(fresh);
    writeFileSync(join(directory,'messages','f'.repeat(64)+'.json'),'{not json');
    assert.equal(store.prune(NOW),2);
    assert.equal(store.get(ALICE,old.id),null);
    assert.equal(store.media(fileId(ALICE,old.id,'voice')),null);
    assert.equal(existsSync(join(directory,'messages','files',fileId(ALICE,old.id,'voice')+'.json')),false);
    assert.equal(store.media(fileId(ALICE,fresh.id,'voice'))?.stored.id,fresh.id);
    assert.equal(store.prune(NOW),0);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('one sticky id per person: the phone number when known at first sight, else the first id, kept across restarts',()=>{
  const directory=temporary();
  try {
    const people=new People(directory);
    assert.equal(people.canonical({lid:'88000000000002@lid',pn:'15550000002@s.whatsapp.net'}),ALICE);
    assert.equal(people.canonical({lid:'88000000000002:3@lid'}),ALICE,'the LID alone, from any device, is the same person');
    // A person first seen by LID keeps it, even once their number shows up.
    assert.equal(people.canonical({lid:'88000000000005@lid'}),'lid:88000000000005');
    assert.equal(people.canonical({lid:'88000000000005@lid',pn:'15550000005@s.whatsapp.net'}),'lid:88000000000005');
    assert.equal(new People(directory).canonical({pn:'15550000005@s.whatsapp.net'}),'lid:88000000000005');
    // Baileys may put the phone number first: each JID is read for what it is.
    assert.equal(people.canonical({lid:'15550000006@s.whatsapp.net',pn:'88000000000006@lid'}),'pn:15550000006');
    assert.equal(people.canonical({lid:'status@broadcast'}),null);
    assert.equal(people.canonical({pn:'120363000000000001@g.us'}),null,'a group is not a person');
    assert.equal(people.known({lid:'88000000000007@lid'}),null);
    assert.equal(people.canonical({lid:'88000000000007@lid'}),'lid:88000000000007');
    assert.equal(people.known({lid:'88000000000007@lid'}),'lid:88000000000007');
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('the owner\'s pinned number wins over a LID the door wrote before it knew the number',()=>{
  const directory=temporary();
  try {
    const people=new People(directory);
    assert.equal(people.canonical({lid:'88000000000001@lid'}),'lid:88000000000001');
    people.pin(OWNER);
    // Once WhatsApp shows the LID with the owner's number, that LID is the owner's number from then on.
    assert.equal(people.canonical({lid:'88000000000001@lid',pn:'15550000001@s.whatsapp.net'}),OWNER);
    assert.equal(new People(directory).canonical({lid:'88000000000001@lid'}),OWNER);
    // A LID first written under the owner's number before the pin moves with it.
    const other=temporary();
    try {
      const fresh=new People(other);
      assert.equal(fresh.canonical({lid:'88000000000001@lid'}),'lid:88000000000001');
      assert.equal(fresh.canonical({lid:'88000000000001@lid',pn:'15550000001@s.whatsapp.net'}),'lid:88000000000001');
      fresh.pin(OWNER);
      assert.equal(fresh.canonical({lid:'88000000000001@lid'}),OWNER);
      assert.equal(fresh.known({pn:'15550000001@s.whatsapp.net'}),OWNER);
    } finally {rmSync(other,{recursive:true,force:true});}
    assert.throws(()=>people.pin('lid:88000000000001'),/invalid_whatsapp_owner/);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('a person\'s push name is remembered and the last one wins',()=>{
  const directory=temporary();
  try {
    const people=new People(directory);
    assert.equal(people.name(ALICE),null);
    assert.equal(people.name(ALICE,'  Alice \n B '),'Alice B');
    assert.equal(people.name(ALICE,''),'Alice B','an empty push name keeps the last one');
    assert.equal(new People(directory).name(ALICE,'Ali'),'Ali');
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('update_id only grows, across restarts too, and a counter file that cannot be read stops the door',()=>{
  const directory=temporary();
  try {
    const counter=new Counter(directory);
    assert.deepEqual([counter.next(),counter.next(),counter.next()],[1,2,3]);
    // The block is on disk before its first number is handed out.
    assert.equal(JSON.parse(readFileSync(join(directory,'counter.json'),'utf8')).reserved,1000);
    const restarted=new Counter(directory);
    const next=restarted.next();
    assert.ok(next>3&&Number.isSafeInteger(next));
    for(let i=0;i<1500;i++)restarted.next();
    assert.ok(new Counter(directory).next()>next+1500);
    writeFileSync(join(directory,'counter.json'),'{"reserved":-1}');
    assert.throws(()=>new Counter(directory),/whatsapp_counter_unreadable/);
    writeFileSync(join(directory,'counter.json'),'{broken');
    assert.throws(()=>new Counter(directory));
  } finally {rmSync(directory,{recursive:true,force:true});}
});
