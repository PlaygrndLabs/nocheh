import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { authorize, failureSummary, HttpError, json, readJson, safeRoute } from '../src/http.js';

test('authentication precedes parsing and oversized or malformed bodies are rejected', async () => {
  const server = createServer((req, res) => { void (async () => {
    authorize(req, 'test-token-of-at-least-24-characters');
    json(res, 200, await readJson(req, 16));
  })().catch((e: unknown) => json(res, e instanceof HttpError ? e.status : 500, {error: 'rejected'})); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const addr = server.address(); assert(addr && typeof addr === 'object');
  try {
    const url = `http://127.0.0.1:${addr.port}`;
    assert.equal((await fetch(url, {method: 'POST', body: 'not json'})).status, 401);
    const headers = {authorization: 'Bearer test-token-of-at-least-24-characters'};
    assert.equal((await fetch(url, {method: 'POST', headers, body: '"over the size limit"'})).status, 413);
    assert.equal((await fetch(url, {method: 'POST', headers, body: 'not json'})).status, 400);
    assert.deepEqual(await (await fetch(url, {method: 'POST', headers, body: '{"ok":true}'})).json(), {ok: true});
  } finally { await new Promise<void>(r => server.close(() => r())); }
});

test('a failure log line names the error and its place, never its text or ids', () => {
  const crash = new RangeError('Maximum call stack size exceeded while reading a private note');
  const summary = failureSummary(crash);
  assert.equal(summary.kind, 'RangeError');
  assert.equal(summary.code, undefined);
  assert.ok(summary.frames?.length && summary.frames.every(frame => /\(http\.test\.js:\d+:\d+\)$|^at /.test(frame)));
  assert.ok(!JSON.stringify(summary).includes('private note') && !JSON.stringify(summary).includes('/dist/'));
  assert.equal(failureSummary(new HttpError(400, 'invalid_base64')).code, 'invalid_base64');
  // A message on several lines, as a parser quotes what it read, never reaches the frames.
  const quoted = failureSummary(new Error('Bad note:\nmeet Dana\n    at the old harbour\n    at noon'));
  assert.ok(quoted.frames?.length === 3 && !/Dana|harbour|noon/.test(JSON.stringify(quoted)));
  // A database error keeps its own code; the client's own timeouts and lost connections, which have none, get one.
  assert.equal(failureSummary(Object.assign(new Error('canceling statement'), {code: '57014'})).code, '57014');
  assert.equal(failureSummary(new Error('timeout exceeded when trying to connect')).code, 'database_connect_timeout');
  assert.equal(failureSummary(new Error('Connection terminated unexpectedly')).code, 'database_connection_lost');
  assert.equal(failureSummary(Object.assign(new Error('Dana was refused'), {code: 'Dana asked for the plan'})).code, undefined);
  const slow = failureSummary(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  assert.deepEqual([slow.kind, slow.code], ['TimeoutError', undefined]);
  // A fetch that fails says only "fetch failed"; the reason is its cause's code. The error's own code or word comes first.
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), {code: 'ECONNREFUSED'});
  assert.equal(failureSummary(new TypeError('fetch failed', {cause: refused})).code, 'ECONNREFUSED');
  assert.equal(failureSummary(new Error('agent_unavailable', {cause: refused})).code, 'agent_unavailable');
  assert.equal(failureSummary(new TypeError('fetch failed', {cause: Object.assign(new Error('x'), {code: 'Dana asked for the plan'})})).code, undefined);
  assert.deepEqual(failureSummary('a plain text'), {kind: 'unknown', code: undefined, frames: undefined});
  assert.equal(safeRoute('/v1/workflows/imports/0f1e2d3c-1111-2222-3333-444455556666?q=hello'), '/v1/workflows/imports/:id');
  assert.equal(safeRoute('/api/nocheh/people/Dana%20Lee/notes'), '/api/nocheh/people/:id/notes');
  assert.equal(safeRoute('/v1/legacy-imports/' + 'a1'.repeat(32)), '/v1/legacy-imports/:id');
});
