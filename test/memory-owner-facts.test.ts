import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Reader} from '../src/access.js';
import {HonchoEngine} from '../src/memory/honcho.js';
import {MemoryDashboard} from '../src/stores/memory-dashboard.js';

const admin:Reader={admin:true,scope:null},member={admin:false,scope:null} as Reader;
const fact='a'.repeat(21),copy='b'.repeat(21),made='n'.repeat(21);

test('the owner hides a long-term fact or corrects its words, through the engine, and a secret is never written (ADR-0423)',async()=>{
  const calls:unknown[][]=[];let literals:string[]=[],space:{id:string}|null={id:'w'};
  const engine={id:'fake',hideFacts:async(at:string,ids:readonly string[])=>{calls.push(['hide',at,ids]);return [...ids,copy];},
    correctFact:async(at:string,id:string,text:string)=>{calls.push(['correct',at,id,text]);return made;}};
  const memory={engine,dashboardSpace:async()=>space,detect:async(text:string)=>{calls.push(['detect',text]);return literals;}} as any;
  const dashboard=new MemoryDashboard({archive:{} as any,control:{} as any},memory,null as any,()=>({}) as any);

  assert.deepEqual(await dashboard.hideFacts(admin,{ids:[fact],operation_id:'op'}),{hidden:2},'the fact and its group copy');
  assert.deepEqual(await dashboard.correctFact(admin,{id:fact,text:'  Works at the new studio.  ',operation_id:'op'}),{id:made});
  assert.deepEqual(calls,[['hide','w',[fact]],['detect','Works at the new studio.'],['correct','w',fact,'Works at the new studio.']]);

  // The owner only, and well-formed asks only.
  await assert.rejects(dashboard.hideFacts(member,{ids:[fact]}),/owner_required/);
  await assert.rejects(dashboard.correctFact(member,{id:fact,text:'x'}),/owner_required/);
  for(const bad of [{},{ids:[]},{ids:['bad id']},{ids:Array(51).fill(fact)},{ids:[fact],more:1},null])
    await assert.rejects(dashboard.hideFacts(admin,bad),/invalid_hide_request/,JSON.stringify(bad));
  for(const bad of [{id:fact},{id:fact,text:'   '},{id:fact,text:'x'.repeat(2001)},{id:'bad id',text:'x'},{id:fact,text:'x',more:1}])
    await assert.rejects(dashboard.correctFact(admin,bad),/invalid_correction_request/,JSON.stringify(bad));

  // Words the secret check flags never reach memory.
  calls.length=0;literals=['hunter2'];
  await assert.rejects(dashboard.correctFact(admin,{id:fact,text:'The door code is hunter2'}),/memory_correction_secret/);
  assert.deepEqual(calls,[['detect','The door code is hunter2']]);
  // No memory connected, or an engine that can't: said, nothing written.
  literals=[];space=null;
  await assert.rejects(dashboard.hideFacts(admin,{ids:[fact]}),/memory_not_connected/);
  space={id:'w'};delete (engine as any).correctFact;
  await assert.rejects(dashboard.correctFact(admin,{id:fact,text:'x'}),/memory_correction_not_supported/);
});

test('Honcho hides and corrects through Nocheh\'s plugin routes and checks their answers (ADR-0423)',async()=>{
  const sent:unknown[][]=[];let answer:any={hidden:[fact,copy]};
  const honcho=new HonchoEngine(async(path,body)=>{sent.push([path,body]);return answer;});
  assert.deepEqual(await honcho.hideFacts('w',[fact]),[fact,copy]);
  answer={id:made};
  assert.equal(await honcho.correctFact('w',fact,' Works at the new studio. '),made);
  assert.deepEqual(sent,[['/v3/workspaces/w/nocheh/hide',{ids:[fact]}],['/v3/workspaces/w/nocheh/correct',{id:fact,content:'Works at the new studio.'}]]);
  answer={hidden:['bad id']};
  await assert.rejects(honcho.hideFacts('w',[fact]),/invalid_honcho_hide/);
  answer={id:null};
  await assert.rejects(honcho.correctFact('w',fact,'x'),/invalid_honcho_correction/);
  await assert.rejects(honcho.hideFacts('w',['short']),/invalid_hide_request/);
  await assert.rejects(honcho.correctFact('w',fact,'  '),/invalid_correction_request/);
});
