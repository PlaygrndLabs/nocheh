import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/* What the owner types in Settings › Privacy & data › Off the record, and the list it makes. */
const compiled = await build({entryPoints: ['dashboard/lib/off-record.ts'], bundle: true, write: false, format: 'esm', platform: 'node'});
const {addOffRecordTags, offRecordTags} = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

test('typed hashtags join the list once, with or without their #', () => {
  assert.deepEqual(offRecordTags(' OTR, credential,'), ['OTR', 'credential']);
  assert.deepEqual(offRecordTags(''), []);
  assert.deepEqual(offRecordTags('#OTR,otr,＃OFR,سري,سری'), ['OTR', 'OFR', 'سري'], 'as the service reads one written by hand');
  assert.deepEqual(addOffRecordTags(['OTR'], '#secret'), {tags: ['OTR', 'secret']});
  assert.deepEqual(addOffRecordTags(['OTR'], ' otr, #my_code2،محرمانه#two '), {tags: ['OTR', 'my_code2', 'محرمانه', 'two']});
  assert.deepEqual(addOffRecordTags(['سری'], '#سري'), {tags: ['سری']}, 'an Arabic keyboard writes the same word');
  assert.deepEqual(addOffRecordTags(['straße'], 'strasse'), {tags: ['straße', 'strasse']}, 'the service tells these apart');
  assert.deepEqual(addOffRecordTags(['OTR'], '  '), {tags: ['OTR']});
});

test('what is no hashtag, too long or one too many is refused with its reason', () => {
  for (const typed of ['2024', '_', 'a-b', 'ok two!']) assert.match(addOffRecordTags([], typed).problem, /can’t be a hashtag/, typed);
  assert.match(addOffRecordTags([], 'x'.repeat(33)).problem, /32 characters/);
  const full = Array.from({length: 20}, (_, n) => 't' + n);
  assert.match(addOffRecordTags(full, 'more').problem, /up to 20/);
  assert.deepEqual(addOffRecordTags(full, 'T3'), {tags: full});
});
