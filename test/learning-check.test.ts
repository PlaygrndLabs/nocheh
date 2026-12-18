import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HttpError} from '../src/http.js';
import {checkLearned} from '../src/stores/learning-engine.js';
import {learningCheckPrompt,promptProblem} from '../src/prompts.js';

// ADR-0418: the second look keeps only the items the message itself is about.
test('the second look drops what it rejects, in every list, and leaves everything in when it cannot answer', async () => {
  const answer=JSON.stringify({interpretations:[{subject:'a'},{subject:'b'}],entity_claims:[{content:'c'}],entity_suggestions:[{name:'d'}],organization:{creates:[]}});
  const asked:{instruction:string;evidence:string}[]=[];
  const engine=(reply:()=>Promise<string|null>)=>({check:async(_space:string,request:{instruction:string;evidence:string})=>{asked.push(request);return reply();}});
  const verdicts=(keep:boolean[])=>JSON.stringify({verdicts:['interpretations[0]','interpretations[1]','entity_claims[0]','entity_suggestions[0]'].map((item,i)=>({item,keep:keep[i],why:'w'+i}))});

  const checked=(await checkLearned(engine(async()=>verdicts([true,false,false,true])),'space','fixed','the evidence',answer))!;
  assert.deepEqual(JSON.parse(checked.text),{interpretations:[{subject:'a'}],entity_claims:[],entity_suggestions:[{name:'d'}],organization:{creates:[]}});
  assert.deepEqual(checked.check,{items:4,dropped:[{item:'interpretations[1]',why:'w1',value:{subject:'b'}},{item:'entity_claims[0]',why:'w2',value:{content:'c'}}]});
  assert.equal(asked[0]!.instruction,'fixed');
  assert.equal(asked[0]!.evidence,'EVIDENCE\nthe evidence\n\nITEMS\ninterpretations[0]: {"subject":"a"}\ninterpretations[1]: {"subject":"b"}\n'+
    'entity_claims[0]: {"content":"c"}\nentity_suggestions[0]: {"name":"d"}');

  // Nothing to check, or no JSON: the answer goes on to the checks after it, as it is.
  assert.equal(await checkLearned(engine(async()=>verdicts([])),'space','fixed','e',JSON.stringify({interpretations:[]})),null);
  assert.equal(await checkLearned(engine(async()=>verdicts([])),'space','fixed','e','not json'),null);
  assert.equal(await checkLearned({},'space','fixed','e',answer),null,'an engine without a second look');
  // A second look that cannot be asked, fails, or answers for other items leaves every item in.
  assert.deepEqual(await checkLearned(engine(async()=>null),'space','fixed','e',answer),{text:answer,check:{error:'check_unavailable'}});
  assert.deepEqual(await checkLearned(engine(async()=>{throw new HttpError(503,'honcho_down');}),'space','fixed','e',answer),{text:answer,check:{error:'check_unavailable'}});
  for(const reply of ['not json','{"verdicts":[]}',verdicts([true,true,true]).replace('entity_claims[0]','entity_claims[1]'),
    JSON.stringify({verdicts:[{item:'interpretations[0]',keep:'no'}]})])
    assert.deepEqual(await checkLearned(engine(async()=>reply),'space','fixed','e',answer),{text:answer,check:{error:'check_invalid'}},reply);
  assert.equal(promptProblem('learning.check',learningCheckPrompt),null);
});
