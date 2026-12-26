import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { request, type IncomingMessage, type RequestOptions, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { pageType } from './source-content.js';

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
/** The database client's own errors that carry no code, by their fixed words: no free connection or no answer in time,
 *  or a connection that was lost. */
const databaseClientErrors = new Map([
  ['timeout exceeded when trying to connect', 'database_connect_timeout'],
  ['Connection terminated due to connection timeout', 'database_connect_timeout'],
  ['Connection terminated unexpectedly', 'database_connection_lost'],
  ['Connection terminated', 'database_connection_lost'],
  ['Query read timeout', 'database_query_timeout'],
]);
/** An error's own code when it is a plain word or a number, never free text. */
function plainCode(error: unknown): string | number | undefined {
  // A web API's error, such as a fetch's timeout, has only an old number for a code; its name says it.
  const given = error instanceof DOMException ? undefined : (error as {code?: unknown} | undefined)?.code;
  return typeof given === 'number' || typeof given === 'string' && /^[\w.:,-]{1,120}$/.test(given) ? given : undefined;
}
/**
 * What went wrong, for a log line: the error's class, its plain code, and its top three frames as file:line. An error
 * without a code gives its cause's: a fetch that fails says only "fetch failed", and its cause holds the reason, such as
 * ECONNREFUSED. Never its message text, which can quote what it was working on, and on more than one line.
 */
export function failureSummary(error: unknown): {kind: string; code: unknown; frames: string[] | undefined} {
  const message = error instanceof Error ? error.message : '';
  const code = plainCode(error) ?? databaseClientErrors.get(message) ?? (/^[a-z_]{3,80}$/.test(message) ? message : undefined)
    ?? (error instanceof Error ? plainCode(error.cause) : undefined);
  const stack = error instanceof Error ? error.stack : undefined, start = stack?.indexOf(message) ?? -1;
  const frames = stack?.slice(start < 0 ? 0 : start + message.length).split('\n').filter(line => /^\s+at \S/.test(line)).slice(0, 3);
  return {kind: error instanceof Error ? error.name : 'unknown', code,
    frames: frames?.map(line => line.trim().replace(/\(?\S*\/([^/\s]+:\d+:\d+)\)?$/, '($1)'))};
}
/** A request's path for a log line: its words stay, and ids or anything else become `:id`, so no name or text is logged. */
export function safeRoute(url: string | undefined): string {
  return new URL(url ?? '/', 'http://local').pathname.split('/').map(part => !part || /^(?:[a-z][a-z_-]{0,40}|v\d)$/.test(part) ? part : ':id').join('/');
}
export function authorize(req: IncomingMessage, token: string): void {
  const expected = Buffer.from(`Bearer ${token}`), actual = Buffer.from(req.headers.authorization ?? '');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new HttpError(401, 'unauthorized');
}
export async function readJson(req: IncomingMessage, max = 2 * 1024 * 1024): Promise<unknown> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += bytes.length;
    if (size > max) throw new HttpError(413, 'body_too_large');
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new HttpError(400, 'invalid_json'); }
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'expected_object');
  return value as Record<string, unknown>;
}
export function string(value: unknown, max = 100000): string {
  if (typeof value !== 'string' || value.length > max) throw new HttpError(400, 'invalid_string');
  return value;
}
const base64Chars = new Uint8Array(128);
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/') base64Chars[c.charCodeAt(0)] = 1;
/** Padded standard base64: whole 4-character groups, the last one may end in `=` or `==`; the empty string counts.
 * A plain loop, because the equivalent regular expression overflows the stack on inputs above about 4 million characters. */
export function isBase64(value: string): boolean {
  if (value.length % 4) return false;
  const end = value.length - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
  for (let i = 0; i < end; i++) if (!base64Chars[value.charCodeAt(i)]) return false;
  return true;
}
/**
 * Writes a part of an answer and waits until the next one may follow. False when whoever asked has left: a response tells
 * that it closed only once, so waiting for it afterwards would never end. The wait goes with its listeners, so a long
 * stream leaves none behind.
 */
export async function writePart(res: ServerResponse, part: Uint8Array): Promise<boolean> {
  if (!res.destroyed && !res.write(part) && !res.destroyed) {
    const waited = new AbortController();
    await Promise.race([once(res, 'drain', {signal: waited.signal}), once(res, 'close', {signal: waited.signal})]).finally(() => waited.abort());
  }
  return !res.destroyed;
}
/** Sends a file as the answer's body, and closes it when the reader leaves half-way too: a plain pipe keeps it open then.
 *  For one who left before, no file is opened: a pipeline to a closed answer throws and leaves the file open. */
export async function sendFile(res: ServerResponse, path: string): Promise<void> {
  if (res.destroyed) return;
  await pipeline(createReadStream(path), res).catch(() => {res.destroy();});
}
/** Asks another of Nocheh's own services, and answers as soon as its answer starts to come in. */
export function ask(options: RequestOptions, body?: Buffer): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request(options, resolve);
    req.on('timeout', () => req.destroy(Error('service_timeout')));
    req.on('error', reject);
    req.end(body);
  });
}
/** Passes a file of a task's messages (ADR-0524) on while it comes in from another of Nocheh's services: as a type that a page may show, never
 *  stored, and with no other header of that service. A refusal goes on as the JSON it is. */
export async function passFile(res: ServerResponse, from: IncomingMessage): Promise<void> {
  const status = from.statusCode ?? 502, length = from.headers['content-length'];
  res.writeHead(status, {'content-type': status === 200 ? pageType(from.headers['content-type']) : 'application/json; charset=utf-8', 'cache-control': 'no-store',
    ...(length ? {'content-length': length} : {})});
  await pipeline(from, res).catch(() => {res.destroy();});
}
export function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
  res.end(JSON.stringify(value));
}
