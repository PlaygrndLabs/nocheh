import {closeSync,fsyncSync,linkSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

/*
 * The WhatsApp front door's files, written the way services/durable.py writes the Telegram door's: canonical JSON, a
 * temporary file fsynced and linked into place, mode 0600, so a reader never sees half a file. Spool files and receipts
 * are written once (`immutableFile`); the door's own state (its linked-device keys, its update counter, its message
 * index) is replaced whole (`replaceFile`).
 */

// The same as src/archive.ts, kept here so the door loads none of storage's modules.
export const digest=(value:string|Uint8Array):string=>createHash('sha256').update(value).digest('hex');
export function canonical(value:unknown):string {
  if(Array.isArray(value))return `[${value.map(canonical).join(',')}]`;
  if(value!==null&&typeof value==='object')return `{${Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value)??'null';
}

/** Canonical JSON bytes, as the Python services write them. */
export const bytesOf=(value:unknown):Buffer=>Buffer.from(canonical(value),'utf8');

function syncDirectory(directory:string):void {
  const fd=openSync(directory,'r');
  try {fsyncSync(fd);} finally {closeSync(fd);}
}

function writeTemporary(directory:string,data:Buffer):string {
  mkdirSync(directory,{recursive:true,mode:0o700});
  const temporary=join(directory,'.'+randomUUID().replace(/-/g,'')+'.tmp');
  const fd=openSync(temporary,'wx',0o600);
  try {
    let written=0;
    while(written<data.length)written+=writeSync(fd,data,written,data.length-written);
    fsyncSync(fd);
  } finally {closeSync(fd);}
  return temporary;
}

/** Writes `name` once. True when it was created now; false when it already held these exact bytes; a different content
 * there throws `immutable_capture_conflict`, as the Python services do. */
export function immutableFile(directory:string,name:string,data:Buffer):boolean {
  const temporary=writeTemporary(directory,data);
  let created=true;
  try {
    try {linkSync(temporary,join(directory,name));}
    catch(error) {
      if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
      created=false;
      if(!readFileSync(join(directory,name)).equals(data))throw new Error('immutable_capture_conflict');
    }
    syncDirectory(directory);
    return created;
  } finally {
    try {unlinkSync(temporary);} catch {}
  }
}

/** Replaces `name` whole: a reader sees the old file or the new one, never a mix. */
export function replaceFile(directory:string,name:string,data:Buffer):void {
  const temporary=writeTemporary(directory,data);
  try {renameSync(temporary,join(directory,name));}
  catch(error) {try {unlinkSync(temporary);} catch {} throw error;}
  syncDirectory(directory);
}

/** A JSON file's value, or undefined when it is missing. A file that cannot be parsed throws: state is never guessed. */
export function readJson(path:string):unknown {
  let text:string;
  try {text=readFileSync(path,'utf8');}
  catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
  return JSON.parse(text);
}
