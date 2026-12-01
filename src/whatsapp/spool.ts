import {existsSync,readdirSync,readFileSync,statSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {bytesOf,digest,immutableFile} from './durable.js';
import type {Envelope} from './types.js';

/*
 * What the WhatsApp door leaves in the spool it shares with the app, written the way services/telegram writes its own:
 * envelopes in spool/pending for the archive (written once each), receipts that make every send at most once, and a
 * content-free send record per message, reaction and leave in spool/sends for "Sent to apps" (services/telegram/sends.py).
 */

/** The door's receipts. Not the Telegram door's spool/dispatch: that service marks every intent it finds without a result
 * as ambiguous when it starts, and would do so to a WhatsApp send that is under way. */
export const RECEIPTS='whatsapp-dispatch';

export class Spool {
  readonly pending:string;
  readonly receipts:Receipts;
  readonly sends:Sends;
  constructor(readonly root:string,account:()=>string|null) {
    this.pending=join(root,'pending');
    this.receipts=new Receipts(join(root,RECEIPTS));
    this.sends=new Sends(join(root,'sends'),account);
  }
  /** Hands an envelope to the archive; the same key with other bytes throws immutable_capture_conflict. */
  enqueue(envelope:Envelope):boolean {return immutableFile(this.pending,digest(envelope.key)+'.json',bytesOf(envelope));}
}

/** Per-send receipts: an intent written before anything leaves, a result once it settled. Each is written once. */
export class Receipts {
  constructor(readonly directory:string) {}
  private path(name:string,suffix:'intent'|'result'):string {return join(this.directory,`${name}.${suffix}`);}
  result(name:string):Record<string,unknown>|null {
    try {return JSON.parse(readFileSync(this.path(name,'result'),'utf8')) as Record<string,unknown>;}
    catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
  }
  intended(name:string):boolean {return existsSync(this.path(name,'intent'));}
  intend(name:string,value:Record<string,unknown>):void {immutableFile(this.directory,`${name}.intent`,bytesOf(value));}
  settle(name:string,value:Record<string,unknown>):void {immutableFile(this.directory,`${name}.result`,bytesOf(value));}
  /** Drops an intent whose send surely reached nobody, so the next try is not taken for a lost answer. */
  withdraw(name:string):void {try {unlinkSync(this.path(name,'intent'));} catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
  /** On boot: a send that recorded its intent but no result may have reached WhatsApp. Never infer it did not. */
  recover():number {
    let count=0;
    for(const name of this.names('.intent')) {
      if(existsSync(this.path(name,'result')))continue;
      this.settle(name,{state:'ambiguous',error_code:'runtime_restart_during_dispatch'});
      count++;
    }
    return count;
  }
  private names(suffix:string):string[] {
    try {return readdirSync(this.directory).filter(name=>name.endsWith(suffix)&&!name.startsWith('.')).map(name=>name.slice(0,-suffix.length));}
    catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
  }
  /** Removes finished receipts whose result is older than `days` (services/telegram/retention.py); 0 keeps everything. The
   * intent goes first, so an interrupted pass never leaves an intent that looks unanswered. */
  prune(days:number,now=Date.now()):number {
    if(!days)return 0;
    const cutoff=now-days*86400000;
    let removed=0;
    for(const name of this.names('.result')) {
      try {
        if(statSync(this.path(name,'result')).mtimeMs>=cutoff)continue;
        JSON.parse(readFileSync(this.path(name,'result'),'utf8'));
      } catch {continue;}
      try {unlinkSync(this.path(name,'intent'));} catch {}
      try {unlinkSync(this.path(name,'result'));removed++;} catch {}
    }
    return removed;
  }
}

export type SendKind='reply'|'approved_send'|'refusal'|'leave'|'reaction';
export type SendState='sent'|'failed'|'uncertain'|'not_sent';
export interface SendNote {kind:SendKind;method:string;chat:string;message_id?:string|null;detail?:string|null;state:SendState;
  error_code?:string|null;reference?:string|null;ms?:number|null}

const APP_ID=/^-?[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/,CODE=/^[a-z0-9_]{1,64}$/,REFERENCE=/^[A-Za-z0-9_.:@=+/-]{1,300}$/;
const appId=(value:unknown)=>typeof value==='string'&&APP_ID.test(value)?value:null;

/** Send records under spool/sends, version 2, the shape src/stores/chat-sends.ts chatSend() accepts: codes and ids only,
 * never text. A record never decides a send, and writing one never fails, blocks or slows it. "typing…" never has one. */
export class Sends {
  private readonly pending=new Set<Promise<void>>();
  constructor(readonly directory:string,private readonly account:()=>string|null) {}

  build(note:SendNote,at=new Date()):Record<string,unknown> {
    // The record's account is the door's phone digits: chat-sends keys allow no colon.
    const raw=this.account(),account=raw&&/^[A-Za-z0-9_.-]{1,64}$/.test(raw)?raw:null;
    const code=note.state==='sent'||note.error_code==null?null:CODE.test(note.error_code)?note.error_code:'rejected';
    const detail=note.kind==='reaction'?note.detail===''||note.detail==null?'clear':/^[^\p{L}\p{N}\s]{1,16}$/u.test(note.detail)?note.detail:null:null;
    return {version:2,key:`send:whatsapp:${account??''}:${randomUUID().replace(/-/g,'')}`,channel:'whatsapp',account,
      at:at.toISOString(),kind:note.kind,method:note.method,chat:appId(note.chat),thread:null,message_id:appId(note.message_id),detail,
      state:note.state,status:0,error_code:code,
      reference:note.kind!=='reaction'&&typeof note.reference==='string'&&REFERENCE.test(note.reference)?note.reference:null,
      ms:typeof note.ms==='number'&&Number.isSafeInteger(note.ms)?Math.min(86400000,Math.max(0,note.ms)):null};
  }

  /** Writes a record off the request's path; any failure only loses the record. */
  note(note:SendNote):void {
    let record:Record<string,unknown>;
    try {record=this.build(note);} catch {return;}
    const task=new Promise<void>(resolve=>setImmediate(()=>{
      try {immutableFile(this.directory,digest(record.key as string)+'.json',bytesOf(record));} catch {}
      resolve();
    }));
    this.pending.add(task);
    void task.then(()=>this.pending.delete(task));
  }

  /** Waits for the records already handed off, such as before shutdown. */
  async settle():Promise<void> {while(this.pending.size)await Promise.all([...this.pending]);}
}
