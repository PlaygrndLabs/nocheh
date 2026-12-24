import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DashboardLiveUpdates } from '../src/dashboard-live.js';
import { proxyNative } from '../src/dashboard-proxy.js';
import { authorize, failureSummary, HttpError, json, readJson, safeRoute, sendFile } from '../src/http.js';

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

test('a browser that leaves half-way frees the file, the Hermes answer and the live place it had', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'nocheh-http-')), file = join(folder, 'download');
  await writeFile(file, Buffer.alloc(16 * 1024 * 1024));
  const servers: ReturnType<typeof createServer>[] = [];
  const serve = async (listener: RequestListener) => {
    const server = createServer(listener); servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  };
  // The browser reads the start of the answer and closes the page.
  const leave = async (port: number, path = '/', method = 'GET') => {const asked = request({host: '127.0.0.1', port, path, method}); asked.end(); await once((await once(asked, 'response'))[0], 'data'); asked.destroy();};
  // The browser closes the page before any answer: once the server has the request, or has come as far as `ready` says.
  const abandon = async (port: number, path: string, ready = () => true, method = 'GET') => {
    const server = servers.find(one => (one.address() as AddressInfo).port === port)!, asked = request({host: '127.0.0.1', port, path, method}); asked.on('error', () => {});
    const came = once(server, 'request'); asked.end(); const [, res] = await came;
    while (!ready()) await new Promise(resolve => setTimeout(resolve, 5));
    asked.destroy(); if (!res.destroyed) await once(res, 'close'); await new Promise(resolve => setImmediate(resolve));
  };
  const soon = async (what: string, done: Promise<unknown>) => {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([done, new Promise((_, reject) => {timer = setTimeout(() => reject(new Error(what + ' is still held')), 5000);})]).finally(() => clearTimeout(timer));
  };
  try {
    let sent!: Promise<void>;
    const files = await serve((_req, res) => {res.writeHead(200); sent = sendFile(res, file);});
    await leave(files); await soon('the file', sent);

    // One that left before, as during its sign-in check, opens no file, and a file that is missing harms nobody.
    const opened: string[] = [];
    const late = await serve((req, res) => {res.once('close', () => {opened.push(req.url!); void sendFile(res, req.url === '/missing' ? file + '-2' : file);});});
    for (const path of ['/there', '/missing']) await abandon(late, path);
    assert.deepEqual(opened, ['/there', '/missing']);

    // Hermes streams, or answers only later. When the browser leaves half-way, before the answer or during the sign-in
    // check, Hermes stops too; only a change that it received whole is finished first.
    const closed: string[] = []; let answer: (() => void) | undefined; const waiting: Promise<unknown>[] = [];
    const hermes = await serve((req, res) => {
      waiting.push(once(res, 'close').then(() => closed.push(req.method + ' ' + req.url + (res.writableFinished ? ' answered' : ''))));
      if (req.url === '/stream') {res.writeHead(200, {'content-type': 'text/event-stream'}); res.write('data: 1\n\n');}
      else if (req.url === '/refused') json(res, 413, {});
      else req.resume().once('end', () => {if (req.method === 'POST') answer = () => json(res, 200, {text: 'x'.repeat(req.url === '/large' ? 20_000_000 : 1)});});
    });
    const pages = await serve((req, res) => {
      if (req.url === '/hermes/checked') {res.once('close', () => proxyNative(req, res, hermes, 'token', 'csrf')); return;}
      proxyNative(req, res, hermes, 'token', 'csrf');
    });
    await leave(pages, '/hermes/stream'); await soon('a stream of Hermes', waiting[0]!);
    await leave(pages, '/hermes/stream', 'POST'); await soon('a stream that a change brought', waiting[1]!);
    await abandon(pages, '/hermes/slow', () => waiting.length === 3); await soon('a slow answer of Hermes', waiting[2]!);
    await abandon(pages, '/hermes/save', () => answer !== undefined, 'POST'); await abandon(pages, '/hermes/checked');
    answer!(); await soon('a change', waiting[3]!);
    // An answer that nobody waits for any more is not read to its end.
    answer = undefined; await abandon(pages, '/hermes/large', () => answer !== undefined, 'POST'); answer!(); await soon('a large answer', waiting[4]!);
    assert.deepEqual(closed, ['GET /stream', 'POST /stream', 'GET /slow', 'POST /save answered', 'POST /large']);
    // The browser leaves in the middle of an upload: one that Hermes still reads, and one that it refused at once.
    const upload = (path: string) => {
      const sent = request({host: '127.0.0.1', port: pages, path, method: 'POST', headers: {'content-length': 50_000_000}});
      sent.on('error', () => {}); sent.write(Buffer.alloc(400_000)); return sent;
    };
    const half = upload('/hermes/half'); while (waiting.length < 6) await new Promise(resolve => setTimeout(resolve, 5));
    half.destroy(); await soon('half an upload', waiting[5]!);
    const refused = upload('/hermes/refused'), [refusal] = await once(refused, 'response'); assert.equal(refusal.statusCode, 413);
    await once(refusal.resume(), 'end'); refused.destroy();
    const connected = () => new Promise<number>(resolve => servers.find(one => (one.address() as AddressInfo).port === hermes)!.getConnections((_, count) => resolve(count)));
    for (let tries = 0; await connected() && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(await connected(), 0, 'no connection to Hermes stays open for a browser that left');

    // One place only: a browser that left during its sign-in check does not take it from the next one.
    const live = new DashboardLiveUpdates(4000, 1);
    const updates = await serve((req, res) => {
      if (req.url === '/early') {res.once('close', () => live.open(res)); return;}
      try {live.open(res);} catch {json(res, 429, {});}
    });
    await abandon(updates, '/early');
    assert.equal((await fetch(`http://127.0.0.1:${updates}`)).status, 200);
  } finally {
    for (const server of servers) {server.closeAllConnections(); server.close();}
    await rm(folder, {recursive: true, force: true});
  }
});
