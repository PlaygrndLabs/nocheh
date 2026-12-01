import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {turnToken} from '../src/access.js';
import {RequestError,verifyTurnCredential} from '../src/whatsapp/checks.js';
import {Served,ServedList} from '../src/whatsapp/served.js';

// Synthetic ids only: a Nocheh chat id is opaque text, a WhatsApp id is pn:/lid:/g:.
const SECRET='s'.repeat(32),OWNER_PN='pn:15550000001',GROUP='g:120363000000000001',MEMBER_PN='pn:15550000003';
const list=()=>({epoch:3,owner_chat:'c-owner',
  owner_accounts:[{app:'telegram',external:'1001'},{app:'whatsapp',external:OWNER_PN}],
  chats:[
    {id:'c-owner',app:'telegram',kind:'private',state:'active',app_ids:[{external:'1001',state:'current'},{app:'whatsapp',external:OWNER_PN,state:'current'},
      {app:'whatsapp',external:'pn:15550000009',state:'old'}]},
    {id:'c-group',app:'whatsapp',kind:'group',state:'active',app_ids:[{external:GROUP,state:'current'}]},
    {id:'c-pending',app:'whatsapp',kind:'group',state:'pending',app_ids:[{external:'g:120363000000000002',state:'current'}]},
    {id:'c-member',app:'whatsapp',kind:'private',state:'off',member_private:true,app_ids:[{external:MEMBER_PN,state:'current'}]},
  ]});

test('the served list says what a WhatsApp id is and where a chat is now',()=>{
  const served=new Served(list());
  assert.equal(served.resolve(OWNER_PN,null,'whatsapp'),'c-owner','a door of the owner\'s private chat');
  assert.equal(served.resolve('pn:15550000009',null,'whatsapp'),'c-owner','an old id still names it');
  assert.equal(served.resolve(OWNER_PN),null,'an id is read only with its own app');
  assert.deepEqual(served.binding('c-owner','whatsapp'),{app:'whatsapp',chat:OWNER_PN,topic:null});
  assert.deepEqual(served.binding('c-owner'),{app:'telegram',chat:'1001',topic:null},'the home app by default');
  assert.equal(served.ownerExternal('whatsapp'),OWNER_PN);
  assert.equal(served.ownerUser('whatsapp'),OWNER_PN);
  assert.equal(served.group(served.resolve(GROUP,null,'whatsapp')),'c-group');
  assert.equal(served.group('c-pending'),null,'a pending group is not served');
  assert.ok(served.memberPrivate('c-member')&&!served.served('c-member'));
  assert.ok(served.isOwner('c-owner')&&!served.isOwner('c-group'));
});

test('a list the door cannot trust is refused whole',()=>{
  const bad=(change:(value:ReturnType<typeof list>)=>unknown)=>{const value=list();change(value);assert.throws(()=>new Served(value),/invalid_served_chats/);};
  bad(value=>{(value.chats[1]!.app_ids as unknown[]).push({app:'telegram',external:'-100',state:'current'});});
  bad(value=>{value.chats.push({...value.chats[1]!});});
  bad(value=>{(value as Record<string,unknown>).extra=1;});
  bad(value=>{value.chats[1]!.state='nope';});
  bad(value=>{(value.chats[1] as Record<string,unknown>).member_private=true;});
  bad(value=>{value.owner_accounts.push({app:'whatsapp',external:'pn:15550000002'});});
});

test('the list is read again when old, on a newer epoch, or when it lacks a chat; a failed read serves nothing',async()=>{
  let now=0,reads=0,fail=false;
  const fetcher=(async()=>{reads++;if(fail)throw new Error('down');return new Response(JSON.stringify(list()));}) as typeof fetch;
  const served=new ServedList({url:'http://app.invalid',token:'t',fetch:fetcher,clock:()=>now});
  assert.equal((await served.get()).epoch,3);
  await served.get();
  assert.equal(reads,1,'cached');
  now=2;
  await served.get(4);
  assert.equal(reads,2,'a newer epoch reads again');
  now=4;
  await served.get(null,60,current=>current.resolve('g:120363000000000077',null,'whatsapp')!==null);
  assert.equal(reads,3,'a chat the list lacks reads again');
  now=100;fail=true;
  const failed=await served.get();
  assert.equal(failed.available,false);
  assert.equal(failed.group('c-group'),null);
  await served.get();
  assert.equal(reads,4,'a failed read is tried again at most once a second');
});

const pass=(overrides:Record<string,unknown>={},expires=Date.now()+60000)=>turnToken(SECRET,null,expires,'e'.repeat(64),
  {space:'c-owner',revision:1,app:{app:'whatsapp',chat:OWNER_PN,topic:null},person:'owner',jti:randomBytes(16).toString('hex'),kind:'turn',...overrides});
const fixed={get:async()=>new Served(list())};

test('a turn pass binds a reply to its one WhatsApp chat',async()=>{
  const {claims}=await verifyTurnCredential(pass(),'e'.repeat(64),OWNER_PN,fixed,SECRET);
  assert.equal(claims.space,'c-owner');
  const group=turnToken(SECRET,'c-group',Date.now()+60000,'e'.repeat(64),{space:'c-group',revision:1,app:{app:'whatsapp',chat:GROUP,topic:null},
    person:'owner',jti:randomBytes(16).toString('hex'),kind:'turn'});
  assert.ok(await verifyTurnCredential(group,'e'.repeat(64),GROUP,fixed,SECRET));
  const refused=async(credential:string,chat=OWNER_PN,event='e'.repeat(64),secret=SECRET)=>
    assert.rejects(verifyTurnCredential(credential,event,chat,fixed,secret),(error:unknown)=>error instanceof RequestError&&error.code==='archive_capability_scope_mismatch');
  await refused(pass(),'pn:15550000002');
  await refused(pass(),OWNER_PN,'f'.repeat(64));
  await refused(pass(),OWNER_PN,'e'.repeat(64),'x'.repeat(32));
  await refused(pass({},Date.now()-1));
  await refused(pass({app:{app:'telegram',chat:OWNER_PN,topic:null}}));
  await refused(pass({kind:'scheduled'}),OWNER_PN);
  await refused(pass({space:'c-group'}),OWNER_PN);
  // A member's pass belongs in that member's own chat, never the owner's.
  const member='a'.repeat(64);
  const memberPass=(chat:string,space:string)=>turnToken(SECRET,space,Date.now()+60000,'e'.repeat(64),{space,revision:1,app:{app:'whatsapp',chat,topic:null},
    person:member,member,jti:randomBytes(16).toString('hex'),kind:'turn'});
  assert.ok(await verifyTurnCredential(memberPass(MEMBER_PN,'c-member'),'e'.repeat(64),MEMBER_PN,fixed,SECRET));
  await refused(memberPass(OWNER_PN,'c-owner'));
});
