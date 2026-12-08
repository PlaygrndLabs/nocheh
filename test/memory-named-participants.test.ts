import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {EngineFact,MemoryEngine} from '../src/memory/engine.js';
import {namedParticipants} from '../src/memory/named-participants.js';

// ADR-0354: Honcho writes a person's participant id as the subject of every fact, so each text a read gives back names the
// person instead, and the assistant's id reads "Nocheh".
const dana='a'.repeat(64),lee='b'.repeat(64),gone='c'.repeat(64);
const fact=(content:string):EngineFact=>({id:'f'.repeat(21),content,session:null,writes:[],exact:null,complete:false,derived:0,createdAt:'2026-01-01T00:00:00Z'});

test('every text a read gives back names people and the assistant, never by participant id',async()=>{
  const asked:string[][]=[];let writes=0;
  const text=`person_${dana} asked nocheh_assistant about person_${lee}'s invoice; person_${gone} replied.`;
  const engine={id:'fixture',name:'Fixture',protocol:'fixture',questionLimits:{characters:100,bytes:100},inspectable:true,
    async write(){writes++;return [];},
    async context(){return {summary:text,subject:`person_${dana} prefers tea.`,summaryMessage:'m'};},
    async profile(){return text;},
    async ask(_space:string,_participant:string,_question:string,options:{format?:unknown}){return {text:options.format?JSON.stringify({about:`person_${dana}`}):text,evidence:['e']};},
    async facts(){return {facts:[fact(text)],next:'n',limitations:['x']};},
    async factsById(){return {facts:[fact(`person_${lee} paid.`)],limitations:[]};},
    async mostDerived(){return {facts:[fact(`person_${dana} lives in a city.`)],complete:true,limitations:[]};},
    async everyFact(){return {facts:[{...fact(`person_${dana} likes jazz.`),participant:`person_${dana}`}],next:null,limitations:[]};},
    async hiddenFacts(){return {facts:[{id:'h',content:`person_${lee} moved.`,participant:`person_${lee}`,wall:false,copyOf:null,reason:'unused' as const,hiddenAt:null,createdAt:''}],next:null};},
  } as unknown as MemoryEngine;
  const named=namedParticipants(engine,async ids=>{asked.push([...ids].sort());return new Map([[dana,'Dana Example'],[lee,'the owner'],[gone,'a person']]);},
    {id:'nocheh_assistant',name:'Nocheh'});
  const expected="Dana Example asked Nocheh about the owner's invoice; a person replied.";

  const context=await named.context('s','c',{subject:null,limitToSession:false,tokens:10});
  assert.deepEqual(context,{summary:expected,subject:'Dana Example prefers tea.',summaryMessage:'m'});
  assert.equal(await named.profile('s','p'),expected);
  assert.deepEqual(await named.ask('s','p','q',{sessions:null,evidence:true}),{text:expected,evidence:['e']});
  assert.deepEqual(await named.facts!('s','p',{sessions:null,size:10,cursor:null}),{facts:[fact(expected)],next:'n',limitations:['x']});
  assert.equal((await named.factsById!('s','p',['f'],{sessions:null})).facts[0]!.content,'the owner paid.');
  assert.equal((await named.mostDerived!('s','p',{sessions:null})).facts[0]!.content,'Dana Example lives in a city.');
  const every=(await named.everyFact!('s',{sessions:null,size:10,cursor:null})).facts[0]!;
  assert.deepEqual([every.content,every.participant],['Dana Example likes jazz.',`person_${dana}`],'only the text changes');
  assert.equal((await named.hiddenFacts!('s',{after:null,size:10})).facts[0]!.content,'the owner moved.');
  assert.deepEqual(asked[0],[dana,gone,lee].sort(),'one lookup per read, for the ids it holds');

  // An answer in a set format is code's to read, and stays as the engine gave it.
  assert.equal((await named.ask('s','p','q',{sessions:null,evidence:false,format:{}})).text,JSON.stringify({about:`person_${dana}`}));
  // Everything else is the engine's own, run on the engine.
  await named.write('s','c',{author:'a',content:'x',receipt:'r',sourceRevision:1,guardedRevision:1});
  assert.equal(writes,1);
  assert.equal(named.id,'fixture');
  assert.equal(named.trace,undefined,'a method the engine lacks stays absent');
});

test('a failed name lookup leaves the text as the engine gave it',async()=>{
  const text=`person_${dana} prefers tea.`;
  const engine={id:'fixture',async profile(){return text;}} as unknown as MemoryEngine;
  const named=namedParticipants(engine,async()=>{throw new Error('lookup_failed');},{id:'nocheh_assistant',name:'Nocheh'});
  assert.equal(await named.profile('s','p'),text);
  // A text with no person's id asks for no names.
  const quiet=namedParticipants({...engine,async profile(){return 'nocheh_assistant replied.';}} as unknown as MemoryEngine,
    async()=>{throw new Error('not_asked');},{id:'nocheh_assistant',name:'Nocheh'});
  assert.equal(await quiet.profile('s','p'),'Nocheh replied.');
});
