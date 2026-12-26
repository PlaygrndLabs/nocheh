import {test} from 'node:test';
import assert from 'node:assert/strict';
import {literalSpans,mask,patternSpans} from '../src/guard.js';
import {placeholder,resetVaultKey,secretKind,seal,unseal,PLACEHOLDER} from '../src/vault.js';
import {wordsToFind} from '../src/stores/off-record-purge.js';

function withKey<T>(key:string|undefined,run:()=>T):T {
  const before=process.env.NOCHEH_VAULT_KEY;
  if(key===undefined)delete process.env.NOCHEH_VAULT_KEY;else process.env.NOCHEH_VAULT_KEY=key;
  resetVaultKey();
  try {return run();} finally {
    if(before===undefined)delete process.env.NOCHEH_VAULT_KEY;else process.env.NOCHEH_VAULT_KEY=before;
    resetVaultKey();
  }
}
const KEY='synthetic-vault-key-'.padEnd(64,'x'),OTHER='another-vault-key-'.padEnd(64,'y');

test('a secret becomes the same short placeholder in every text, named by its kind',()=>withKey(KEY,()=>{
  const first='wifi password=2341414 and otp 4821',second='again: 2341414';
  const one=mask(first,literalSpans(first,['2341414','4821'])).text,two=mask(second,literalSpans(second,['2341414'])).text;
  const names=one.match(PLACEHOLDER)!;
  assert.equal(names.length,2);
  assert.match(one,/^wifi password=<pass_[a-z2-9]{6}> and otp <pass_[a-z2-9]{6}>$/);
  assert.equal(two,`again: ${names[0]}`);
  assert.equal(placeholder('2341414'),names[0]);
  // Every character around it stays as it was.
  const text='😃 Aws\r\n\tSYNTHETIC-1-密\u0000 end';
  assert.equal(mask(text,literalSpans(text,['SYNTHETIC-1-密'])).text.replace(PLACEHOLDER,'#'),'😃 Aws\r\n\t#\u0000 end');
}));

test('another vault key names every secret anew, and without one a secret is hidden as ***',()=>{
  const name=withKey(KEY,()=>placeholder('Tulip-Harbor-58'));
  assert.notEqual(withKey(OTHER,()=>placeholder('Tulip-Harbor-58')),name);
  assert.equal(withKey(undefined,()=>mask('pass: 123456',patternSpans('pass: 123456')).text),'pass: ***');
  assert.equal(withKey('short',()=>placeholder('Tulip-Harbor-58')),'***');
});

test('kinds come from the shape of the value',()=>{
  assert.equal(secretKind('482913'),'pass');
  assert.equal(secretKind('۴۸۲۹۱۳'),'pass');
  assert.equal(secretKind('gh'+'p_'+'x7Y'.repeat(12)),'key');
  assert.equal(secretKind('A'.repeat(30)),'key');
  assert.equal(secretKind('apple river stone cloud'),'phrase');
  assert.equal(secretKind('Blue-Fox_99'),'pass');
});

test('a sealed value opens only with its own key and is never stored as written',()=>{
  const sealed=withKey(KEY,()=>seal('Tulip-Harbor-58'));
  assert.ok(!sealed.includes(Buffer.from('Tulip-Harbor-58')));
  assert.equal(withKey(KEY,()=>unseal(sealed)),'Tulip-Harbor-58');
  assert.throws(()=>withKey(OTHER,()=>unseal(sealed)));
  assert.throws(()=>withKey(undefined,()=>seal('x')),/vault_key_missing/);
});

test('a placeholder ends a run of words to look for, as *** does',()=>withKey(KEY,()=>{
  const name=placeholder('Tulip-Harbor-58');
  assert.equal(wordsToFind(`the staging box password is ${name} and the user is the usual one`),'and the user is the usual one');
}));
