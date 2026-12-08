import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bareCommand,deliveredKinds,ownMembership,sendClassOf,sendClasses,unconsentableSendClasses,unlearnedSendClasses} from '../src/send-classes.js';
import {servicesFile} from './services-file.js';

test('Nocheh\'s sends carry one of twelve neutral classes, and only cards, card updates, refusals, notices, reminders and member reads are not learned',()=>{
  assert.deepEqual([...sendClasses],['reply','follow_up','private_answer','job_report','scheduled_run','approved_post',
    'card','card_update','refusal','notice','reminder','member_read']);
  assert.deepEqual([...unlearnedSendClasses].sort(),['card','card_update','member_read','notice','refusal','reminder']);
  assert.ok([...unlearnedSendClasses].every(name=>sendClasses.includes(name)));
  // An answer about a member's private chat (step 4b) is never learned, and no consent makes it learnable.
  assert.deepEqual([...unconsentableSendClasses],['member_read']);
  assert.ok([...unconsentableSendClasses].every(name=>unlearnedSendClasses.has(name)));
  for(const name of sendClasses)assert.equal(sendClassOf(name),name);
  for(const value of ['other','Reply',' reply','',null,undefined,1,{},['reply'],'constructor','__proto__'])assert.equal(sendClassOf(value),null,String(value));
  assert.deepEqual([...deliveredKinds].sort(),['browser_delivered_message','slack_delivered_message','telegram_delivered_message','whatsapp_delivered_message']);
});

test('a chat message that is only a bot command is a bare command',()=>{
  for(const text of ['/start','/help',' /start ','/start@a_bot','/My_Command_2'])assert.equal(bareCommand({message:{text}}),true,text);
  assert.equal(bareCommand({edited_message:{text:'/start'}}),true,'an edit to a bare command');
  for(const text of ['/start remember this','/start abc','hello /start','start','/','/@a_bot','/start@','/stärt','/'+'a'.repeat(33),'/start\nmore'])
    assert.equal(bareCommand({message:{text}}),false,text);
  for(const value of [null,undefined,{},{message:{caption:'/start'}},{message:{text:1}},{message:'/start'},'/start'])assert.equal(bareCommand(value),false,String(value));
});

test('Telegram\'s note that Nocheh itself joined or left a group, or that a group was made with it, is its own membership',()=>{
  const bot='9000001',person={id:9000002,first_name:'Robin'},nocheh={id:Number(bot),is_bot:true,first_name:'Helper'};
  const note=(fields:Record<string,unknown>)=>({message:{message_id:1,date:1,chat:{id:-100,type:'supergroup'},from:{id:9000003,first_name:'Alex'},...fields}});
  assert.equal(ownMembership(note({new_chat_members:[nocheh]}),bot),true,'Nocheh added');
  assert.equal(ownMembership(note({new_chat_members:[person,{...nocheh,id:bot}]}),bot),true,'Nocheh added with someone else, its id as text');
  assert.equal(ownMembership(note({left_chat_member:nocheh}),bot),true,'Nocheh removed');
  assert.equal(ownMembership(note({group_chat_created:true}),bot),true,'a group made with Nocheh in it');
  assert.equal(ownMembership(note({new_chat_members:[person]}),bot),false,'someone else joined');
  assert.equal(ownMembership(note({left_chat_member:person}),bot),false,'someone else left');
  assert.equal(ownMembership(note({new_chat_members:[{id:9000004,is_bot:true,first_name:'Other'}]}),bot),false,'another bot added');
  assert.equal(ownMembership(note({text:'welcome'}),bot),false,'an ordinary message');
  assert.equal(ownMembership(note({new_chat_members:[nocheh]}),null),false,'no account to compare with');
  assert.equal(ownMembership({edited_message:{new_chat_members:[nocheh]}},bot),false,'only a new message is a note');
  for(const value of [null,undefined,{},{message:null},{message:{new_chat_members:'x'}},'x'])assert.equal(ownMembership(value,bot),false,String(value));
});

test('the Telegram adapter stamps the same classes, and every route default is one of them',()=>{
  // The stores image has no services folder; its runner mounts one under PYTHONPATH instead.
  const sends=readFileSync(servicesFile('services/telegram/sends.py'),'utf8');
  const quoted=(text:string)=>[...text.matchAll(/'([a-z_:-]+)'/g)].map(match=>match[1]!);
  assert.deepEqual(quoted(sends.match(/^SEND_CLASSES = \(([^)]*)\)/m)?.[1]??''),[...sendClasses]);
  const defaults=quoted(sends.match(/^DEFAULT_CLASSES = \(([\s\S]*?)\)\n/m)?.[1]??'').filter(item=>!item.endsWith(':'));
  assert.ok(defaults.length>=9&&defaults.every(item=>sendClasses.includes(item as never)),defaults.join());
});
