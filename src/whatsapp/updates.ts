import {join} from 'node:path';
import {normalizeMessageContent,proto,type GroupMetadata,type GroupParticipant,type WAMessage,type WAMessageKey} from '@whiskeysockets/baileys';
import {bytesOf,readJson,replaceFile,digest} from './durable.js';
import {appIds} from '../chat-app-ids.js';
import {groupOf,parseJid,personOf,type ChatId,type GroupId,type PersonId} from './ids.js';
import type {Counter,MessageStore,People} from './store.js';
import type {Envelope,StoredMessage,Transport,TransportEvent} from './types.js';

/*
 * WhatsApp's events as the captured updates the app reads (ADR-0331, ADR-0333): every front door writes its app's
 * messages in the Telegram Bot API update shape, with its own ids (src/chat-wire.ts chatUpdateKind), so the archive,
 * chat records, memory and the agent read a WhatsApp message as they read a Telegram one. The shape is the contract:
 * scope is message.chat.id (src/assistant-policy.ts conversationScope), a private chat's id is its person's id, the door's
 * own account is bot_id wherever it is named (src/stores/telegram-dispatch.ts groupAddressing), a file is any object with
 * a file_id under the key that says its kind (src/archive.ts attachmentRefs), and Telegram-only keys (topics,
 * sender_chat, callback_query, albums) are never written, not even as null.
 */

export interface BotIdentity {id:PersonId;pn:PersonId;lid:PersonId|null;name:string|null}

const MESSAGE_ID=/^[A-Za-z0-9]{1,128}$/;
/** A group title is fetched at most this long before the message goes on without it. */
const TITLE_WAIT_MS=5000;
const TITLE_FRESH_MS=10*60_000,TITLE_RETRY_MS=60_000;
/** The app shows reaction emoji up to this length (src/reaction-preview.ts). */
const EMOJI_LENGTH=16;
const EDIT=proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;
const RECENT_REACTIONS=2000;

type Json=Record<string,unknown>;
type Status='member'|'left'|'kicked';

/** A number from a proto field: a number, a numeric string, a bigint or a protobufjs Long. */
function numberOf(value:unknown):number|null {
  if(typeof value==='number')return Number.isFinite(value)?value:null;
  if(typeof value==='bigint')return Number(value);
  if(typeof value==='string'&&/^[0-9]{1,20}$/.test(value))return Number(value);
  if(value!==null&&typeof value==='object'&&typeof (value as {toNumber?:unknown}).toNumber==='function')return (value as {toNumber():number}).toNumber();
  if(value!==null&&typeof value==='object'&&typeof (value as {low?:unknown}).low==='number') {
    const {low,high=0}=value as {low:number;high?:number};return (high>>>0)*2**32+(low>>>0);
  }
  return null;
}
const whole=(value:unknown):number|null=>{const n=numberOf(value);return n!==null&&n>=0&&Number.isSafeInteger(Math.floor(n))?Math.floor(n):null;};
const clean=(value:unknown,length=256):string|null=>typeof value==='string'&&value.trim()?value.replace(/\s+/g,' ').trim().slice(0,length):null;
const nonEmpty=(value:unknown):string|null=>typeof value==='string'&&value.length>0?value:null;
function within<T>(promise:Promise<T>,ms:number):Promise<T> {
  promise.catch(()=>{});
  let timer:NodeJS.Timeout|undefined;
  return Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),ms);})]).finally(()=>clearTimeout(timer));
}

/** What a message says, in the Update's words: its text or caption, the one file it carries, and its context. */
interface Body {text?:string;caption?:string;file?:[string,Json];extra?:[string,Json];context:proto.IContextInfo|null}

/** Only the sizes the app reads as one picture's (src/archive.ts photoSizeFields); a size unknown is left out. */
function sized(base:Json,fields:Record<string,unknown>):Json {
  for(const [key,value] of Object.entries(fields)) {const n=whole(value);if(n!==null)base[key]=n;}
  return base;
}
function textOf(content:proto.IMessage):string|null {
  return nonEmpty(content.conversation)??nonEmpty(content.extendedTextMessage?.text)??
    nonEmpty(content.imageMessage?.caption)??nonEmpty(content.videoMessage?.caption)??nonEmpty(content.documentMessage?.caption);
}

export class UpdateMapper {
  private readonly transport:Transport;
  private readonly store:MessageStore;
  private readonly people:People;
  private readonly counter:Counter;
  private readonly directory:string;
  private readonly now:()=>number;
  private readonly titleWait:number;
  private readonly log:(event:string,fields?:Record<string,unknown>)=>void;
  private readonly titles=new Map<string,{title:string|null;at:number}>();
  private readonly fetching=new Map<string,Promise<string|null>>();
  private readonly reactionIds=new Set<string>();
  private groups:Record<string,Status>;

  constructor(options:{transport:Transport;store:MessageStore;people:People;counter:Counter;directory:string;
    now?:()=>number;titleWaitMs?:number;log?:(event:string,fields?:Record<string,unknown>)=>void}) {
    this.transport=options.transport;this.store=options.store;this.people=options.people;this.counter=options.counter;
    this.directory=options.directory;this.now=options.now??Date.now;this.titleWait=options.titleWaitMs??TITLE_WAIT_MS;
    this.log=options.log??(()=>{});
    const stored=readJson(join(this.directory,'groups.json')) as {groups?:Record<string,Status>}|undefined;
    this.groups={...stored?.groups??{}};
  }

  /** null until linked (from transport.status().account) */
  bot():BotIdentity|null {
    const account=this.transport.status().account;
    return account.pn?{id:account.pn,pn:account.pn,lid:account.lid,name:account.name}:null;
  }

  /** every envelope this event yields, in order; also records messages in the store */
  async handle(event:TransportEvent):Promise<Envelope[]> {
    const bot=this.bot();
    // Until the door knows its own account it cannot name itself, so a mention or a reply to it could not be told apart.
    if(!bot)return [];
    const out:Envelope[]=[];
    const each=async<T>(items:readonly T[],map:(item:T)=>Promise<Envelope[]|Envelope|null>)=>{
      for(const item of items) {
        // One message the door cannot read never holds back the ones after it.
        try {const found=await map(item);if(Array.isArray(found))out.push(...found);else if(found)out.push(found);}
        catch(error) {this.log('whatsapp_update_skipped',{type:event.type,error:error instanceof Error?error.message.slice(0,80):'unknown'});}
      }
    };
    switch(event.type) {
      case 'messages':await each(event.messages,message=>this.message(message,bot));break;
      case 'reactions':await each(event.reactions,reaction=>this.reaction(reaction,bot));break;
      case 'group-participants':await each([event],change=>this.participants(change,bot));break;
      case 'groups-upsert':await each(event.groups,group=>this.joined(group,bot));break;
      case 'groups-update':
        for(const group of event.groups) {const title=clean(group.subject);if(group.id&&title)this.titles.set(group.id,{title,at:this.now()});}
        break;
      case 'lid-mapping':
        // Only for people already written: a mapping alone never makes a stranger a record.
        for(const {lid,pn} of event.mappings)if(this.people.known({lid,pn}))this.people.canonical({lid,pn});
        break;
      case 'status':break;
    }
    return out;
  }

  /** the archive copy of a message the door sent (kind whatsapp_delivered_message), also stored */
  delivered(input:{chat:ChatId;sent:WAMessage;text:string;send_class:string|null;answers:string|null;reply_to:string|null}):Envelope {
    const bot=this.bot(),id=input.sent.key?.id;
    if(!bot)throw new Error('whatsapp_not_linked');
    if(typeof id!=='string'||!MESSAGE_ID.test(id)||!appIds.whatsapp.isChat(input.chat))throw new Error('invalid_delivered_message');
    const date=whole(input.sent.messageTimestamp)??Math.floor(this.now()/1000);
    const message:Json={message_id:id,date,chat:this.chatShape(input.chat,this.cachedTitle(input.chat)),from:this.botUser(bot),text:input.text};
    if(input.reply_to!==null) {
      const quoted=this.store.get(input.chat,input.reply_to);
      message.reply_to_message=quoted?.update?this.quoted(quoted.update):{message_id:input.reply_to};
    }
    this.store.put({chat:input.chat,id,key:input.sent.key,from:bot.id,from_me:true,date,message:input.sent.message??null,update:message,reactions:{}});
    const payload:Json={message,...input.send_class!==null?{send_class:input.send_class}:{},...input.answers!==null?{answers:input.answers}:{}};
    return {version:1,channel:'whatsapp',origin:'live',key:`whatsapp:${bot.id}:delivered:${input.chat}:${id}`,bot_id:bot.id,kind:'whatsapp_delivered_message',
      scope:input.chat,source_id:id,revision:'0',occurred_at:String(date),text:input.text,payload};
  }

  private envelope(bot:BotIdentity,scope:string,update:Json,source:string|null,occurred:number,text:string|null):Envelope {
    const update_id=update.update_id as number;
    return {version:1,channel:'whatsapp',origin:'live',key:`whatsapp:${bot.id}:update:${update_id}`,bot_id:bot.id,kind:'whatsapp_update',scope,
      source_id:source??String(update_id),revision:String(update_id),occurred_at:String(occurred),text,payload:update};
  }
  private isBot(bot:BotIdentity,jid:unknown):boolean {
    const id=personOf(jid);return id!==null&&(id===bot.pn||id===bot.lid);
  }
  private botUser(bot:BotIdentity):Json {return {id:bot.id,is_bot:true,first_name:bot.name??'Nocheh'};}

  /** The sticky id of the person these JIDs name, asking WhatsApp's local LID mapping for the other half when one is missing. */
  private async person(...jids:unknown[]):Promise<PersonId|null> {
    let lid:string|null=null,pn:string|null=null;
    for(const jid of jids) {
      const id=personOf(jid);
      if(id?.startsWith('lid:'))lid??=jid as string;else if(id)pn??=jid as string;
    }
    if(!lid&&!pn)return null;
    try {
      if(lid&&!pn)pn=await within(this.transport.pnForLid(lid),TITLE_WAIT_MS);
      else if(pn&&!lid)lid=await within(this.transport.lidForPn(pn),TITLE_WAIT_MS);
    } catch {}
    return this.people.canonical({lid,pn});
  }
  private user(id:PersonId,pushName?:string|null):Json {
    const name=this.people.name(id,pushName);
    return {id,is_bot:false,...name?{first_name:name}:{}};
  }
  private chatShape(chat:ChatId,title:string|null):Json {
    if(chat.startsWith('g:'))return {id:chat,type:'group',...title?{title}:{}};
    const name=this.people.name(chat as PersonId);
    return {id:chat,type:'private',...name?{first_name:name}:{}};
  }
  private cachedTitle(chat:ChatId):string|null {
    if(!chat.startsWith('g:'))return null;
    return this.titles.get(chat.slice(2)+'@g.us')?.title??null;
  }
  /** A group's subject, from the cache or WhatsApp; null when unknown. Never holds a message longer than TITLE_WAIT_MS. */
  private async title(jid:string,fetch=true):Promise<string|null> {
    const cached=this.titles.get(jid),now=this.now();
    if(cached&&now-cached.at<(cached.title?TITLE_FRESH_MS:TITLE_RETRY_MS)||!fetch)return cached?.title??null;
    let pending=this.fetching.get(jid);
    if(!pending) {
      pending=within(this.transport.groupMetadata(jid),this.titleWait).then(meta=>clean(meta.subject),()=>null)
        .then(title=>{this.titles.set(jid,{title:title??cached?.title??null,at:this.now()});return title??cached?.title??null;})
        .finally(()=>this.fetching.delete(jid));
      this.fetching.set(jid,pending);
    }
    return pending;
  }
  /** A stored message as another message's reply_to_message: as it was written, without its own reply. */
  private quoted(update:Json):Json {
    const {reply_to_message:_,edit_date:__,...rest}=update;
    return rest;
  }

  /** The text, caption, file and context of a message's content; null for anything the door does not write. */
  private body(content:proto.IMessage,chat:ChatId,id:string):Body|null {
    const fileId=(kind:string)=>digest(chat+':'+id+':'+kind).slice(0,48);
    const conversation=nonEmpty(content.conversation);
    if(conversation!==null)return {text:conversation,context:null};
    const extended=content.extendedTextMessage;
    if(extended&&nonEmpty(extended.text)!==null)return {text:extended.text!,context:extended.contextInfo??null};
    const caption=(value:unknown)=>nonEmpty(value)!==null?{caption:value as string}:{};
    const image=content.imageMessage;
    if(image) {
      const file_id=fileId('photo');
      return {file:['photo',[sized({file_id,file_unique_id:file_id},{width:image.width,height:image.height,file_size:image.fileLength})] as unknown as Json],
        ...caption(image.caption),context:image.contextInfo??null};
    }
    const note=content.ptvMessage;
    if(note)return {file:['video_note',sized({file_id:fileId('video_note'),mime_type:note.mimetype||'video/mp4'},{duration:note.seconds,file_size:note.fileLength})],context:note.contextInfo??null};
    const video=content.videoMessage;
    if(video)return {file:['video',sized({file_id:fileId('video'),mime_type:video.mimetype||'video/mp4'},{duration:video.seconds,width:video.width,height:video.height,file_size:video.fileLength})],
      ...caption(video.caption),context:video.contextInfo??null};
    const audio=content.audioMessage;
    if(audio) {
      // A push-to-talk note is the sender's own voice; any other audio is a file they sent.
      const kind=audio.ptt?'voice':'audio';
      return {file:[kind,sized({file_id:fileId(kind),mime_type:audio.mimetype||(audio.ptt?'audio/ogg; codecs=opus':'audio/mpeg')},{duration:audio.seconds,file_size:audio.fileLength})],
        context:audio.contextInfo??null};
    }
    const document=content.documentMessage;
    if(document) {
      const name=clean(document.fileName,255)??clean(document.title,255);
      return {file:['document',sized({file_id:fileId('document'),...name?{file_name:name}:{},mime_type:document.mimetype||'application/octet-stream'},{file_size:document.fileLength})],
        ...caption(document.caption),context:document.contextInfo??null};
    }
    const sticker=content.stickerMessage;
    if(sticker)return {file:['sticker',sized({file_id:fileId('sticker')},{width:sticker.width,height:sticker.height,file_size:sticker.fileLength})],context:sticker.contextInfo??null};
    const location=content.locationMessage;
    if(location&&typeof location.degreesLatitude==='number'&&typeof location.degreesLongitude==='number')
      return {extra:['location',{latitude:location.degreesLatitude,longitude:location.degreesLongitude}],context:location.contextInfo??null};
    return null;
  }
  /** Nocheh's mentions in a text, as Telegram writes a tap on a user's name: offsets in UTF-16 units, as JS strings count. */
  private mentions(bot:BotIdentity,text:string,context:proto.IContextInfo|null):Json[] {
    const entities:Json[]=[],used=new Set<number>();
    for(const jid of context?.mentionedJid??[]) {
      if(!this.isBot(bot,jid))continue;
      // WhatsApp writes a mention as @<digits> of the id it used; either of the account's ids may appear.
      const tokens=[parseJid(jid)?.user,bot.pn.slice(3),bot.lid?.slice(4)].filter((user):user is string=>!!user).map(user=>'@'+user);
      let offset=-1,length=0;
      for(const token of tokens) {
        let at=text.indexOf(token);
        while(at>=0&&used.has(at))at=text.indexOf(token,at+1);
        if(at>=0) {offset=at;length=token.length;break;}
      }
      // WhatsApp says Nocheh was mentioned even when the text does not show it where expected: the mention still counts.
      if(offset<0) {if(used.has(-1))continue;offset=0;length=0;used.add(-1);} else used.add(offset);
      entities.push({type:'text_mention',offset,length,user:this.botUser(bot)});
    }
    return entities;
  }
  private setText(message:Json,bot:BotIdentity,body:{text?:string;caption?:string;context:proto.IContextInfo|null}):void {
    for(const key of ['text','entities','caption','caption_entities'])delete message[key];
    if(body.text!==undefined) {
      message.text=body.text;
      const entities=this.mentions(bot,body.text,body.context);if(entities.length)message.entities=entities;
    }
    if(body.caption!==undefined) {
      message.caption=body.caption;
      const entities=this.mentions(bot,body.caption,body.context);if(entities.length)message.caption_entities=entities;
    }
  }
  private async replyTo(bot:BotIdentity,chat:ChatId,context:proto.IContextInfo|null):Promise<Json|null> {
    const id=context?.stanzaId;
    if(typeof id!=='string'||!MESSAGE_ID.test(id))return null;
    // A quote of another chat (a status update, a message in another group) is not a reply in this one.
    if(context!.remoteJid) {
      const group=groupOf(context!.remoteJid);
      if(chat.startsWith('g:')?group!==chat:group!==null||personOf(context!.remoteJid)===null)return null;
    }
    const stored=this.store.get(chat,id);
    if(stored?.update)return this.quoted(stored.update);
    const reply:Json={message_id:id,chat:this.chatShape(chat,this.cachedTitle(chat))};
    const author=context!.participant;
    if(this.isBot(bot,author))reply.from=this.botUser(bot);
    else {const person=await this.person(author);if(person)reply.from=this.user(person);}
    const quoted=normalizeMessageContent(context!.quotedMessage);
    if(quoted) {
      const text=nonEmpty(quoted.conversation)??nonEmpty(quoted.extendedTextMessage?.text);
      const caption=nonEmpty(quoted.imageMessage?.caption)??nonEmpty(quoted.videoMessage?.caption)??nonEmpty(quoted.documentMessage?.caption);
      if(text!==null)reply.text=text;else if(caption!==null)reply.caption=caption;
    }
    return reply;
  }

  private async message(raw:WAMessage,bot:BotIdentity):Promise<Envelope|null> {
    const key=raw.key;
    // The door's own messages are written when it sends them (delivered), never as someone else's.
    if(!key||key.fromMe||typeof key.id!=='string'||!MESSAGE_ID.test(key.id))return null;
    const group=groupOf(key.remoteJid);
    // A status update, broadcast list, newsletter or server JID is no chat Nocheh is in.
    if(!group&&!personOf(key.remoteJid))return null;
    const authorJids=group?[key.participant,key.participantAlt]:[key.remoteJid,key.remoteJidAlt];
    if(authorJids.some(jid=>this.isBot(bot,jid)))return null;
    const content=normalizeMessageContent(raw.message);
    if(!content)return null;
    const author=await this.person(...authorJids);
    if(!author)return null;
    const chat:ChatId=group??author;
    if(this.store.get(chat,key.id))return null;
    const date=whole(raw.messageTimestamp)??Math.floor(this.now()/1000);
    if(content.protocolMessage)return content.protocolMessage.type===EDIT?this.edit(raw,content.protocolMessage,bot,chat,author,date):null;
    const body=this.body(content,chat,key.id);
    if(!body)return null;
    const title=group?await this.title(key.remoteJid!):null;
    const name=this.people.name(author,raw.pushName);
    const message:Json={message_id:key.id,date,chat:this.chatShape(chat,title),from:{id:author,is_bot:false,...name?{first_name:name}:{}}};
    this.setText(message,bot,body);
    if(body.file)message[body.file[0]]=body.file[1];
    if(body.extra)message[body.extra[0]]=body.extra[1];
    const reply=await this.replyTo(bot,chat,body.context);
    if(reply)message.reply_to_message=reply;
    // A forward carries someone else's words, and a forwarded owner command never runs (src/forwarded.ts).
    if(body.context?.isForwarded)message.forward_origin={type:'hidden_user',date};
    this.store.put({chat,id:key.id,key,from:author,from_me:false,date,message:raw.message??null,update:message,reactions:{}});
    const update={update_id:this.counter.next(),message};
    return this.envelope(bot,chat,update,key.id,date,body.text??body.caption??null);
  }

  /** An edit: the whole original message again, with its new text and edit_date (as Telegram's edited_message). */
  private edit(raw:WAMessage,edit:proto.Message.IProtocolMessage,bot:BotIdentity,chat:ChatId,author:PersonId,date:number):Envelope|null {
    const target=edit.key?.id;
    if(typeof target!=='string'||!MESSAGE_ID.test(target))return null;
    const original=this.store.get(chat,target);
    // Without the original the door cannot repeat it, and only its own author may change it.
    if(!original?.update||original.from_me||original.from!==author)return null;
    const content=normalizeMessageContent(edit.editedMessage);
    const text=content?textOf(content):null;
    if(text===null)return null;
    const context=content?.extendedTextMessage?.contextInfo??content?.imageMessage?.contextInfo??content?.videoMessage?.contextInfo??content?.documentMessage?.contextInfo??null;
    const message:Json={...original.update};
    this.setText(message,bot,'caption' in original.update?{caption:text,context}:{text,context});
    const edited=whole(numberOf(edit.timestampMs)!==null?numberOf(edit.timestampMs)!/1000:null)??date;
    this.store.put({...original,update:message});
    // The edit's own stanza is kept too, so WhatsApp sending it again does not edit twice.
    this.store.put({chat,id:raw.key.id!,key:raw.key,from:author,from_me:false,date,message:raw.message??null,update:null,reactions:{}});
    const update={update_id:this.counter.next(),edited_message:{...message,edit_date:edited}};
    return this.envelope(bot,chat,update,target,edited,text);
  }

  private async reaction(item:{key:WAMessageKey;reaction:proto.IReaction},bot:BotIdentity):Promise<Envelope|null> {
    const by=item.reaction.key as WAMessageKey|null|undefined,target=item.key?.id;
    if(!by||by.fromMe||typeof target!=='string'||!MESSAGE_ID.test(target))return null;
    const group=groupOf(by.remoteJid);
    if(!group&&!personOf(by.remoteJid))return null;
    if(group&&item.key.remoteJid&&groupOf(item.key.remoteJid)!==group)return null;
    const jids=group?[by.participant,by.participantAlt]:[by.remoteJid,by.remoteJidAlt];
    if(jids.some(jid=>this.isBot(bot,jid)))return null;
    const emoji=typeof item.reaction.text==='string'?item.reaction.text:'';
    if(emoji.length>EMOJI_LENGTH)return null;
    if(by.id) {
      // WhatsApp may hand the same reaction over twice (once live, once with the offline backlog).
      if(this.reactionIds.has(by.id+':'+target))return null;
      this.reactionIds.add(by.id+':'+target);
      if(this.reactionIds.size>RECENT_REACTIONS)this.reactionIds.delete(this.reactionIds.values().next().value!);
    }
    const person=await this.person(...jids);
    if(!person)return null;
    const chat:ChatId=group??person,stored=this.store.get(chat,target);
    const old=stored?.reactions[person]??'';
    if(old===emoji)return null;
    const ms=numberOf(item.reaction.senderTimestampMs);
    const date=ms!==null&&ms>0?Math.floor(ms/1000):Math.floor(this.now()/1000);
    if(stored) {
      const reactions={...stored.reactions};
      if(emoji)reactions[person]=emoji;else delete reactions[person];
      this.store.put({...stored,reactions});
    }
    const list=(value:string)=>value?[{type:'emoji',emoji:value}]:[];
    const update={update_id:this.counter.next(),message_reaction:{chat:{id:chat,type:group?'group':'private'},message_id:target,
      user:this.user(person),date,old_reaction:list(old),new_reaction:list(emoji)}};
    return this.envelope(bot,chat,update,target,date,null);
  }

  private saveGroups():void {replaceFile(this.directory,'groups.json',bytesOf({version:1,groups:this.groups}));}
  /** Nocheh's own membership change in a group, once per change: a reconnect that repeats it writes nothing. */
  private botStatus(bot:BotIdentity,group:GroupId,status:Status,from:PersonId|'bot'|null,title:string|null):Envelope|null {
    const before=this.groups[group];
    const wasIn=before==='member',nowIn=status==='member';
    // An unknown group was not joined before an add, and was joined before a removal.
    if(before!==undefined&&wasIn===nowIn)return null;
    this.groups[group]=status;this.saveGroups();
    const date=Math.floor(this.now()/1000),user={id:bot.id,is_bot:true};
    const sender=from==='bot'?this.botUser(bot):from?this.user(from):null;
    const update={update_id:this.counter.next(),my_chat_member:{chat:{id:group,type:'group',...title?{title}:{}},...sender?{from:sender}:{},date,
      old_chat_member:{user,status:before??(nowIn?'left':'member')},new_chat_member:{user,status}}};
    return this.envelope(bot,group,update,null,date,null);
  }
  private async participants(event:Extract<TransportEvent,{type:'group-participants'}>,bot:BotIdentity):Promise<Envelope[]> {
    const group=groupOf(event.id);
    if(!group||event.action!=='add'&&event.action!=='remove')return [];
    const byBot=this.isBot(bot,event.author)||this.isBot(bot,event.authorPn);
    const author=byBot?null:await this.person(event.author,event.authorPn);
    const out:Envelope[]=[];
    for(const participant of event.participants) {
      const jids=[participant.id,participant.phoneNumber,participant.lid];
      if(jids.some(jid=>this.isBot(bot,jid))) {
        const status:Status=event.action==='add'?'member':byBot?'left':'kicked';
        // Once removed, WhatsApp no longer answers for the group: its title comes from the cache.
        const title=await this.title(event.id,status==='member');
        const found=this.botStatus(bot,group,status,byBot?'bot':author,title);
        if(found)out.push(found);
        continue;
      }
      const person=await this.person(...jids);
      if(!person)continue;
      // Someone who removed themselves left; anyone removed by another was kicked. An unnamed remover counts as leaving.
      const self=person===author||!author&&!byBot;
      const status:Status=event.action==='add'?'member':self?'left':'kicked';
      const title=await this.title(event.id);
      const date=Math.floor(this.now()/1000),user=this.user(person);
      const from=self?user:author?this.user(author):byBot?this.botUser(bot):null;
      const update={update_id:this.counter.next(),chat_member:{chat:{id:group,type:'group',...title?{title}:{}},...from?{from}:{},date,
        old_chat_member:{user,status:status==='member'?'left':'member'},new_chat_member:{user,status}}};
      out.push(this.envelope(bot,group,update,null,date,null));
    }
    return out;
  }
  /** A group that appeared with Nocheh in it (it was created with Nocheh, or WhatsApp listed it anew). */
  private async joined(meta:GroupMetadata,bot:BotIdentity):Promise<Envelope|null> {
    const group=groupOf(meta.id);
    if(!group)return null;
    const participants:GroupParticipant[]=Array.isArray(meta.participants)?meta.participants:[];
    if(participants.length&&!participants.some(p=>[p.id,p.phoneNumber,p.lid].some(jid=>this.isBot(bot,jid))))return null;
    const title=clean(meta.subject);
    if(title)this.titles.set(meta.id,{title,at:this.now()});
    const [jid,alt]=meta.author?[meta.author,meta.authorPn]:[meta.owner,meta.ownerPn];
    const byBot=this.isBot(bot,jid)||this.isBot(bot,alt);
    const from=byBot?'bot' as const:await this.person(jid,alt);
    return this.botStatus(bot,group,'member',from,title??await this.title(meta.id,false));
  }
}
