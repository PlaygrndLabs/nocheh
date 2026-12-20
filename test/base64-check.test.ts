import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { HttpError, isBase64 } from '../src/http.js';
import { decodeBytes } from '../src/retrieval.js';
import { envelope } from '../src/archive.js';

/** The check that each upload used before: right for short inputs, but it overflows the stack on big ones. */
const oldCheck = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

test('the base64 check agrees with the old check on short inputs', () => {
  for (const sample of ['', 'AAAA', 'AA==', 'AAA=', 'A===', '====', '==', 'A', 'AAAAA', 'AA=A', 'A=AA', 'AAAA====', 'AAAA\n',
    'AA-_', 'AAA ', 'Zm9vYmFy', 'Zm9vYg==', 'Zm9vYmE=', 'Zm9v\u00e9mFy', 'AAAA=AAA']) assert.equal(isBase64(sample), oldCheck.test(sample), sample);
  // Seeded, so a failure names a sample that can be run again.
  let seed = 20261220;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const odd = ['=', '-', '_', ' ', '\n', '.', '\u00e9', '\u0000'];
  for (let n = 0; n < 300000; n++) {
    const length = next() % 17;
    let sample = '';
    for (let i = 0; i < length; i++) sample += next() % 6 ? alphabet[next() % 64] : odd[next() % odd.length];
    if (next() % 3 === 0) sample = sample.slice(0, sample.length - 2) + '=='.slice(0, 1 + next() % 2);
    assert.equal(isBase64(sample), oldCheck.test(sample), JSON.stringify(sample));
  }
});

test('files over 5 MB decode, and broken big inputs are still refused', () => {
  const bytes = randomBytes(8 * 1024 * 1024 + 1), encoded = bytes.toString('base64');
  assert.throws(() => oldCheck.test(encoded), RangeError);
  assert.equal(isBase64(encoded), true);
  assert.deepEqual(decodeBytes(encoded), bytes);
  const refused = (value: string) => assert.throws(() => decodeBytes(value), (e: unknown) => e instanceof HttpError && e.status === 400 && e.code === 'invalid_base64');
  refused(encoded.slice(0, -1));
  refused('-' + encoded.slice(1));
  refused(encoded.slice(0, 4 * 1024 * 1024) + '====' + encoded.slice(4 * 1024 * 1024 + 4));
  assert.throws(() => decodeBytes(randomBytes(3075).toString('base64'), 3073), (e: unknown) => e instanceof HttpError && e.status === 413);
});

test('a message with a wire copy over 5 MB is accepted', () => {
  const wire = randomBytes(6 * 1024 * 1024).toString('base64');
  const value = {version: 1, key: 'telegram:1:2', origin: 'live', bot_id: 'bot', kind: 'message', scope: 'chat', source_id: '2', revision: '0',
    occurred_at: null, payload: {}, text: null, source: {version: 1, adapter: 'nocheh.telegram', adapter_version: '1',
      object: {platform: 'telegram', namespace: 'chat', kind: 'message', external_id: '2'}, operation: 'create', completeness: 'full', relations: []}};
  assert.equal(envelope({...value, wire_base64: wire}).wire_base64, wire);
  assert.throws(() => envelope({...value, wire_base64: wire + '='}), (e: unknown) => e instanceof HttpError && e.code === 'invalid_wire');
});
