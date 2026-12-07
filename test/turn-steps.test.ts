import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {promptKeys,promptProblem,stepLine,stepTexts,turnSteps} from '../src/prompts.js';
import {showPresence,stepStatus} from '../src/stores/telegram-reply.js';
import type {TurnReceipt} from '../src/agent/agent.js';
import {servicesFile} from './services-file.js';
import {installChatsForTest} from '../src/chats.js';
import {fixtureDirectory,GP1,GP1_TOPIC,OWNER} from './fixture-groups.js';

// ADR-0343: a private chat's live preview names the kind of tool the agent started last, in the owner's words.
test('every step the agent can name has a line, and only those',()=>{
  const python=readFileSync(servicesFile('services/hermes/turn_steps.py'),'utf8').match(/^STEPS=\(([^)]*)\)/m)?.[1];
  assert.ok(python,'turn_steps.py keeps its STEPS tuple');
  assert.deepEqual([...turnSteps],[...python!.matchAll(/'([a-z]+)'/g)].map(match=>match[1]),'Nocheh and Hermes know the same steps');
  assert.ok((promptKeys as readonly string[]).includes('telegram.step_texts'));
  assert.equal(promptProblem('telegram.step_texts',stepTexts),null);
  for(const step of turnSteps)assert.ok(stepLine(undefined,step)?.trim(),step);
  assert.equal(stepLine(undefined,'messages'),'🔎 Searching messages…');
  assert.equal(stepLine('messages: Looking through your chats\nweb:','messages'),'Looking through your chats','the owner\'s line is used');
  assert.equal(stepLine('messages: Looking through your chats\nweb:','web'),'🌐 Reading the web…','an empty line keeps its default');
  for(const unknown of ['terminal','constructor','__proto__',undefined,7])assert.equal(stepLine(undefined,unknown),undefined,String(unknown));
});

test('the preview line is one plain line the bot takes, and never stops a check when it cannot be read',async()=>{
  const restore=installChatsForTest(fixtureDirectory());
  try {
    const control=(texts:Record<string,string>)=>({query:async()=>({rows:[{texts}]})}) as any;
    const running=(step?:string):TurnReceipt=>({state:'running',...(step?{step}:{})});
    const chat=(space:string)=>({principal:{space},body:{},binding:{}}) as any,mine=chat(OWNER);
    assert.equal(await stepStatus(control({}),running(),mine),undefined,'nothing before the first tool');
    assert.equal(await stepStatus(control({}),running('web'),mine),'🌐 Reading the web…');
    assert.equal(await stepStatus(control({}),running('unknown'),mine),undefined);
    for(const space of [GP1,GP1_TOPIC,'unknown-chat'])assert.equal(await stepStatus(control({}),running('web'),chat(space)),undefined,'a group or topic keeps typing');
    assert.equal(await stepStatus(control({'telegram.step_texts':'web: \tReading\u0085 pages now '}),running('web'),mine),'Reading  pages now');
    const long=await stepStatus(control({'telegram.step_texts':'web: '+'🌐'.repeat(250)}),running('web'),mine);
    assert.equal([...long!].length,200,'cut to the bot\'s 200 characters');
    assert.equal(await stepStatus({query:async()=>{throw Error('control down');}} as any,running('web'),mine),undefined,'typing shows instead');
  }finally{restore();}
});

test('only Telegram gets the line, and Stop on it comes back to the caller',async()=>{
  const seen:Record<string,unknown>[]=[];let answer:Record<string,unknown>|Error={state:'shown'};
  const call=async(_operation:string,input:Record<string,unknown>)=>{seen.push(input);if(answer instanceof Error)throw answer;return answer;};
  const target=(app:'telegram'|'whatsapp')=>({app,id:'reply-1',chat_id:'42',message_id:'7',archive_credential:'pass'}) as any;
  assert.equal(await showPresence(call as any,target('telegram'),'🔎 Searching messages…'),null);
  assert.equal(seen.at(-1)!.status,'🔎 Searching messages…');
  await showPresence(call as any,target('whatsapp'),'🔎 Searching messages…');
  assert.equal(seen.at(-1)!.status,undefined,'WhatsApp keeps plain typing');
  await showPresence(call as any,target('telegram'));
  assert.equal('status' in seen.at(-1)!,false,'no line before the first tool');
  answer={state:'stop_asked'};assert.equal(await showPresence(call as any,target('telegram'),'x'),'stop_asked');
  answer=Error('bot down');assert.equal(await showPresence(call as any,target('telegram'),'x'),null,'presence stays cosmetic');
});
