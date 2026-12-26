import {test} from 'node:test';
import assert from 'node:assert/strict';
import {countRemask,hiddenValues,pairedTexts,withPlaceholders} from '../src/stores/placeholder-remask.js';
import {detachVault,placeholder,resetVaultKey} from '../src/vault.js';

test('the secrets a *** copy hid come back from its own original, in order, or not at all',()=>{
  assert.deepEqual(hiddenValues('login password=Tulip-Harbor-58 and pin 4821 ok','login password=*** and pin *** ok'),['Tulip-Harbor-58','4821']);
  assert.deepEqual(hiddenValues('Tulip-Harbor-58','***'),['Tulip-Harbor-58']);
  assert.deepEqual(hiddenValues('a b','a b'),[]);
  assert.deepEqual(hiddenValues('key: x1 then x1 again','key: *** then *** again'),['x1','x1']);
  assert.equal(hiddenValues('already *** here secret','already *** here ***'),null,'an original with *** of its own is left for a fresh check');
  assert.equal(hiddenValues('one two','one *** three'),null);
  assert.equal(hiddenValues('ab','ab***'),null,'a secret is never empty');
});

test('a secret whose ends could lie in more than one place is not guessed',()=>{
  // "a b" and "c", or "a" and "b c": the check may have hidden either.
  assert.deepEqual(hiddenValues('a b c','*** ***'),[null,null]);
  assert.deepEqual(hiddenValues('pin 4821 code Kx 9 Lm end','pin *** code *** *** end'),['4821',null,null]);
  assert.deepEqual(hiddenValues('code Kx-9 Lm-2 end','code *** *** end'),['Kx-9','Lm-2'],'one space between them: one way only');
  assert.deepEqual(hiddenValues('abc','******'),[null,null],'two secrets side by side');
  assert.deepEqual(hiddenValues('user:alice pass:Kx9','user:*** pass:***'),['alice','Kx9']);
  assert.deepEqual(hiddenValues('a, b, c','***, ***'),[null,null]);
  assert.deepEqual(hiddenValues('one 1 two 2','one *** two ***'),['1','2']);
  // The rebuild gives the sure ones a placeholder and leaves the rest ***.
  const before=process.env.NOCHEH_VAULT_KEY;
  process.env.NOCHEH_VAULT_KEY='synthetic-vault-key-'.padEnd(64,'x');resetVaultKey();
  try {
    assert.deepEqual(withPlaceholders({text:'pin 4821 code Kx 9 Lm end'},{text:'pin *** code *** *** end'}),{text:`pin ${placeholder('4821')} code *** *** end`});
  } finally {
    detachVault();
    if(before===undefined)delete process.env.NOCHEH_VAULT_KEY;else process.env.NOCHEH_VAULT_KEY=before;
    resetVaultKey();
  }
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
    {id:'g',input:{text:'a b c'},content:{text:'*** ***'},author:'automatic'},
    {id:'h',input:{text:'pin 4821 then x y z'},content:{text:'pin *** then *** ***'},author:'automatic'},
    // Off-the-record removals leave an empty original (ADR-0456): such a copy counts only if it hides something.
    {id:'i',input:null,content:null,author:'automatic'},
    {id:'j',input:null,content:{text:'pin ***'},author:'automatic'},
    {id:'k',input:null,content:{text:'hello'},author:'automatic'},
    {id:'l',input:{text:'a'},content:{text:'a',more:'b'},author:'automatic'},
  ].map(row=>({...row,input:row.input?Buffer.from(JSON.stringify(row.input)):Buffer.alloc(0),content:row.content?Buffer.from(JSON.stringify(row.content)):Buffer.alloc(0)}));
  const asked:unknown[][]=[];
  const db={query:async(_sql:string,params:unknown[])=>{asked.push(params);const [after,page]=params as [string,number];return {rows:rows.filter(row=>row.id>after).slice(0,page)};}};
  const counted=await countRemask(db as any,4);
  assert.deepEqual(counted,{copies:12,owner_edits:1,with_secrets:6,ready:3,not_lined_up:2,unsure_only:1,unsure:4,secrets:1,code:counted.code});
  assert.match(counted.code!,/^[a-f0-9]{12}$/);
  assert.deepEqual(asked.map(params=>params[0]),['','d','h','l']);
});
