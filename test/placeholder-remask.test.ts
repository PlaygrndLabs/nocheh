import {test} from 'node:test';
import assert from 'node:assert/strict';
import {countRemask,hiddenValues,pairedTexts} from '../src/stores/placeholder-remask.js';

test('the secrets a *** copy hid come back from its own original, in order, or not at all',()=>{
  assert.deepEqual(hiddenValues('login password=Tulip-Harbor-58 and pin 4821 ok','login password=*** and pin *** ok'),['Tulip-Harbor-58','4821']);
  assert.deepEqual(hiddenValues('Tulip-Harbor-58','***'),['Tulip-Harbor-58']);
  assert.deepEqual(hiddenValues('a b','a b'),[]);
  assert.deepEqual(hiddenValues('key: x1 then x1 again','key: *** then *** again'),['x1','x1']);
  assert.equal(hiddenValues('already *** here secret','already *** here ***'),null,'an original with *** of its own is left for a fresh check');
  assert.equal(hiddenValues('one two','one *** three'),null);
  assert.equal(hiddenValues('ab','ab***'),null,'a secret is never empty');
});

test('texts are paired by their place, and copies that changed shape are not',()=>{
  assert.deepEqual(pairedTexts({text:'pin 4821',payload:{a:['x','y']}},{text:'pin ***',payload:{a:['x','y']}}),[['pin 4821','pin ***']]);
  assert.equal(pairedTexts({text:'a'},{text:'a',more:1}),null);
  assert.equal(pairedTexts(['a'],['a','b']),null);
});

test('the count reads every current copy a page at a time, skips the owner\'s edits and names no value',async()=>{
  const rows=[
    {id:'a',input:{text:'pin 4821'},content:{text:'pin ***'},author:'automatic'},
    {id:'b',input:{text:'pin 4821 again'},content:{text:'pin *** again'},author:'automatic'},
    {id:'c',input:{text:'hello'},content:{text:'hello'},author:'automatic'},
    {id:'d',input:{text:'pin 4821'},content:{text:'my own words'},author:'owner'},
    {id:'e',input:{text:'*** pin 9'},content:{text:'*** pin ***'},author:'automatic'},
    {id:'f',input:{text:'gone'},content:null,author:'automatic'},
  ].map(row=>({...row,input:Buffer.from(JSON.stringify(row.input)),content:row.content?Buffer.from(JSON.stringify(row.content)):Buffer.alloc(0)}));
  const asked:unknown[][]=[];
  const db={query:async(_sql:string,params:unknown[])=>{asked.push(params);const [after,page]=params as [string,number];return {rows:rows.filter(row=>row.id>after).slice(0,page)};}};
  const counted=await countRemask(db as any,4);
  assert.deepEqual(counted,{copies:6,owner_edits:1,with_secrets:3,ready:2,not_lined_up:1,secrets:1,code:counted.code});
  assert.match(counted.code!,/^[a-f0-9]{12}$/);
  assert.deepEqual(asked.map(params=>params[0]),['','d','f']);
});
