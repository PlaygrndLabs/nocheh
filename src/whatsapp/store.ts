import {readdirSync,readFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {BufferJSON,proto,type WAMessage} from '@whiskeysockets/baileys';
import {bytesOf,digest,readJson,replaceFile} from './durable.js';
import {appIds} from '../chat-app-ids.js';
import {personOf,type ChatId,type PersonId} from './ids.js';
import type {StoredMessage} from './types.js';

/*
 * What the WhatsApp front door remembers between messages (ADR-0333), each in the door's own state folder:
 * - MessageStore: the messages it has seen or sent, so a reply can quote one, an edit can repeat its original, a file
 *   can be downloaded later from its file_id alone, a reaction knows the reaction it replaces, and WhatsApp can have a
 *   message again when a recipient's phone could not decrypt it.
 * - People: one id per person, however WhatsApp names them (a phone number or a private LID).
 * - Counter: the update_id every captured update carries, which only ever grows, across restarts too: the app ignores an
 *   update older than one it already applied, so a counter that went back would silence the door's chat changes.
 * Every file is replaced whole (durable.ts).
 */

export const MESSAGE_RETENTION_DAYS=30;
const MESSAGE_ID=/^[A-Za-z0-9]{1,128}$/;
const FILE_ID=/^[a-f0-9]{48}$/;
/** A quoted message's files are that message's, not the quoting one's (as src/archive.ts attachmentRefs reads them). */
const nested=new Set(['reply_to_message','external_reply','pinned_message']);

const encode=(value:unknown):Buffer=>Buffer.from(JSON.stringify(value,BufferJSON.replacer),'utf8');
function decode(path:string):unknown {
  let text:string;
  try {text=readFileSync(path,'utf8');}
  catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
  return JSON.parse(text,BufferJSON.reviver);
}
/** Every file_id an update message holds, with the key that held it (voice, photo, document...). */
function fileIds(update:unknown):{file_id:string;kind:string}[] {
  const found=new Map<string,string>();
  const visit=(value:unknown,kind:string,depth:number):void=>{
    if(depth>10||value===null||typeof value!=='object')return;
    if(Array.isArray(value)) {for(const item of value)visit(item,kind,depth+1);return;}
    const item=value as Record<string,unknown>;
    if(typeof item.file_id==='string'&&FILE_ID.test(item.file_id)&&!found.has(item.file_id))found.set(item.file_id,kind);
    for(const [key,inner] of Object.entries(item))if(!nested.has(key))visit(inner,key,depth+1);
  };
  visit(update,'file',0);
  return [...found].map(([file_id,kind])=>({file_id,kind}));
}

export class MessageStore {
  private readonly messages:string;
  private readonly files:string;
  /** `directory` is the door's state folder: messages live in its messages/ folder, file_ids in messages/files/. */
  constructor(directory:string) {
    this.messages=join(directory,'messages');
    this.files=join(this.messages,'files');
  }
  private name(chat:string,id:string):string {return digest(chat+':'+id)+'.json';}

  get(chat:ChatId,id:string):StoredMessage|null {
    if(!appIds.whatsapp.isChat(chat)||!MESSAGE_ID.test(id))return null;
    const value=decode(join(this.messages,this.name(chat,id))) as StoredMessage|undefined;
    // A file under another message's name is never handed out as this one.
    return value&&value.chat===chat&&value.id===id?value:null;
  }
  put(message:StoredMessage):void {
    if(!appIds.whatsapp.isChat(message.chat)||!MESSAGE_ID.test(message.id))throw new Error('invalid_stored_message');
    replaceFile(this.messages,this.name(message.chat,message.id),encode(message));
    for(const {file_id,kind} of fileIds(message.update))replaceFile(this.files,file_id+'.json',bytesOf({chat:message.chat,id:message.id,kind}));
  }
  /** the message holding a file_id the door wrote, and the Update key that held it ('voice','photo',...) */
  media(fileId:string):{stored:StoredMessage;kind:string}|null {
    if(typeof fileId!=='string'||!FILE_ID.test(fileId))return null;
    const entry=readJson(join(this.files,fileId+'.json')) as {chat?:unknown;id?:unknown;kind?:unknown}|undefined;
    if(!entry||typeof entry.chat!=='string'||typeof entry.id!=='string'||typeof entry.kind!=='string')return null;
    const stored=this.get(entry.chat as ChatId,entry.id);
    // The index only points; the message itself must still name this file, under the same key.
    return stored&&fileIds(stored.update).some(item=>item.file_id===fileId&&item.kind===entry.kind)?{stored,kind:entry.kind}:null;
  }
  /** Baileys' WAMessage for a stored one (key + revived proto), for quoting, downloading and getMessage */
  waMessage(stored:StoredMessage):WAMessage {
    const content=stored.message!==null&&typeof stored.message==='object'?proto.Message.fromObject(stored.message as Record<string,unknown>):undefined;
    return {key:{...stored.key},...content?{message:content}:{},messageTimestamp:stored.date};
  }
  /** Removes messages older than MESSAGE_RETENTION_DAYS, and file_ids whose message is gone. Returns how many messages. */
  prune(now=Date.now()):number {
    const cutoff=Math.floor(now/1000)-MESSAGE_RETENTION_DAYS*86400;
    let removed=0;
    for(const name of list(this.messages)) {
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const path=join(this.messages,name);
      let value:Partial<StoredMessage>|undefined;
      // A file that no longer parses holds nothing the door can use: it goes too.
      try {value=decode(path) as Partial<StoredMessage>|undefined;} catch {value={date:0};}
      if(value&&typeof value.date==='number'&&value.date>=cutoff)continue;
      try {unlinkSync(path);removed+=1;} catch {}
    }
    for(const name of list(this.files)) {
      if(!/^[a-f0-9]{48}\.json$/.test(name))continue;
      let alive=false;
      try {alive=this.media(name.slice(0,48))!==null;} catch {}
      if(!alive)try {unlinkSync(join(this.files,name));} catch {}
    }
    return removed;
  }
}
function list(directory:string):string[] {
  try {return readdirSync(directory);}
  catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
}

/** The person a set of JIDs names: its phone id and private id, each only when the JID is that kind. */
function personIds(jids:{lid?:string|null;pn?:string|null}):{lid:PersonId|null;pn:PersonId|null} {
  // Baileys puts the phone number first in a group that addresses by phone number, so each JID is read for what it is.
  let lid:PersonId|null=null,pn:PersonId|null=null;
  for(const jid of [jids.lid,jids.pn]) {
    const id=personOf(jid);
    if(id?.startsWith('lid:'))lid??=id;else if(id)pn??=id;
  }
  return {lid,pn};
}

interface PeopleFile {version:1;ids:Record<string,PersonId>;names:Record<string,string>;pinned:PersonId[]}

/**
 * One sticky id per person. WhatsApp names a person by a private id (LID) and, when it shares it, a phone number (PN);
 * the app keeps one chat per id, so a person written once as pn: and once as lid: would become two chats. The first id
 * written for a person stays theirs, with the phone number preferred when it is known at first sight. A pinned phone id
 * (the owner's number) always wins, so the owner's messages reach the owner's chat whichever id WhatsApp uses.
 */
export class People {
  private readonly directory:string;
  private data:PeopleFile;
  /** `directory` is the door's state folder: people.json. */
  constructor(directory:string) {
    this.directory=directory;
    const stored=readJson(join(directory,'people.json')) as Partial<PeopleFile>|undefined;
    this.data={version:1,ids:{...stored?.ids??{}},names:{...stored?.names??{}},pinned:[...stored?.pinned??[]]};
  }
  private save():void {replaceFile(this.directory,'people.json',bytesOf(this.data));}

  /** the sticky id for a person seen under any of these JIDs (lid and/or pn), recording it; null when none parses */
  canonical(jids:{lid?:string|null;pn?:string|null}):PersonId|null {
    const {lid,pn}=personIds(jids);
    if(!lid&&!pn)return null;
    const known=(id:PersonId|null)=>id?this.data.ids[id]??null:null;
    const pinned=(id:PersonId|null)=>id!==null&&this.data.pinned.includes(id);
    let id:PersonId;
    if(pn&&pinned(pn))id=pn;
    else if(pinned(known(lid)))id=known(lid)!;
    else id=known(lid)??known(pn)??pn??lid!;
    let changed=false;
    for(const seen of [lid,pn])if(seen&&this.data.ids[seen]!==id&&(this.data.ids[seen]===undefined||id===pn&&pinned(pn))) {this.data.ids[seen]=id;changed=true;}
    if(this.data.ids[id]===undefined) {this.data.ids[id]=id;changed=true;}
    if(changed)this.save();
    return id;
  }
  /** the id already recorded for any of these JIDs, recording nothing: null for someone the door has never written */
  known(jids:{lid?:string|null;pn?:string|null}):PersonId|null {
    const {lid,pn}=personIds(jids);
    return (pn&&this.data.pinned.includes(pn)?pn:null)??(lid?this.data.ids[lid]:undefined)??(pn?this.data.ids[pn]:undefined)??null;
  }
  /** the owner's number: always used for its LID too */
  pin(pn:PersonId):void {
    if(!pn.startsWith('pn:')||!appIds.whatsapp.isAccount(pn))throw new Error('invalid_whatsapp_owner');
    if(this.data.pinned.includes(pn)&&this.data.ids[pn]===pn)return;
    if(!this.data.pinned.includes(pn))this.data.pinned.push(pn);
    // A LID already recorded under this number (as itself or as an earlier id) now writes the pinned number.
    const before=this.data.ids[pn];
    for(const [seen,id] of Object.entries(this.data.ids))if(before!==undefined&&id===before)this.data.ids[seen]=pn;
    this.data.ids[pn]=pn;
    this.save();
  }
  /** remembers/returns the last push name */
  name(id:PersonId,pushName?:string|null):string|null {
    const name=typeof pushName==='string'?pushName.replace(/\s+/g,' ').trim().slice(0,128):'';
    if(name&&this.data.names[id]!==name) {this.data.names[id]=name;this.save();}
    return this.data.names[id]??null;
  }
}

/** update_id: blocks of BLOCK are reserved on disk before use, so a restart starts past anything handed out before. */
const BLOCK=1000;
export class Counter {
  private readonly directory:string;
  private reserved:number;
  private last:number;
  /** `directory` is the door's state folder: counter.json. */
  constructor(directory:string) {
    this.directory=directory;
    const stored=readJson(join(directory,'counter.json')) as {reserved?:unknown}|undefined;
    const reserved=stored===undefined?0:stored.reserved;
    // A counter file that cannot be read is never guessed at: an update_id that goes back silences the door's chats.
    if(typeof reserved!=='number'||!Number.isSafeInteger(reserved)||reserved<0)throw new Error('whatsapp_counter_unreadable');
    this.reserved=reserved;
    this.last=reserved;
  }
  next():number {
    if(this.last>=this.reserved) {
      const reserved=this.reserved+BLOCK;
      if(!Number.isSafeInteger(reserved))throw new Error('whatsapp_counter_exhausted');
      replaceFile(this.directory,'counter.json',bytesOf({version:1,reserved}));
      this.reserved=reserved;
    }
    this.last+=1;
    return this.last;
  }
}
