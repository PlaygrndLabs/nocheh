/*
 * The chats Nocheh serves, as the app tells its front doors (ADR-0252): a port of services/chats.py's Served and
 * ServedList, so the WhatsApp door decides exactly as the Telegram door does. GET {ARCHIVE_URL}/internal/chats lists every
 * served chat, the owner's private chat and each member's own private chat open now, by their Nocheh ids, each with its
 * ids in its apps, and the owner's account in each app. The door asks this list what a chat is and where it is in
 * WhatsApp now; it never reads either from the shape of an id. A list that cannot be read serves nothing (ADR-0242).
 */

const KINDS=['private','group','topic'] as const;
const STATES=['active','off','pending','left','removed','could_not_leave','archived'] as const;

type Kind=typeof KINDS[number];
type AppId={app:string;external:string;state:'current'|'old'};
interface Row {id:string;app:string;kind:Kind;parent_id:string|null;topic_key:string|null;state:string;app_ids:AppId[];
  member_private:boolean;member_assistant:boolean}
export interface Binding {app:string;chat:string;topic:string|null}

const invalid=()=>new Error('invalid_served_chats');
/** An opaque id: printable, no whitespace, bounded. Never parsed. */
function text(value:unknown,limit=200):string {
  if(typeof value!=='string'||!value.length||value.length>limit||[...value].some(c=>c.charCodeAt(0)<33||c.charCodeAt(0)===127))throw invalid();
  return value;
}
const isObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** One read of the served list. Unknown ids are not served, have no address and resolve to nothing. */
export class Served {
  /** False for the empty list a failed read leaves: nothing is served either way, but a caller that must not take a failed
   * read for an answer can tell them apart. */
  available=true;
  readonly epoch:number;
  readonly owner_chat:string|null;
  readonly owner_accounts=new Map<string,string>();
  private readonly chats=new Map<string,Row>();
  private readonly externals=new Map<string,string>();
  private readonly topicRows=new Map<string,string>();

  constructor(payload:unknown) {
    if(!isObject(payload)||Object.keys(payload).some(key=>!['epoch','owner_chat','owner_accounts','chats'].includes(key)))throw invalid();
    const epoch=payload.epoch??0,owner=payload.owner_chat??null,accounts=payload.owner_accounts??[],chats=payload.chats??[];
    if(!Number.isSafeInteger(epoch)||(epoch as number)<0||!Array.isArray(chats)||chats.length>10000)throw invalid();
    this.epoch=epoch as number;
    this.owner_chat=owner===null?null:text(owner);
    if(!Array.isArray(accounts)||accounts.length>16)throw invalid();
    for(const account of accounts) {
      if(!isObject(account)||Object.keys(account).sort().join()!=='app,external')throw invalid();
      const app=text(account.app,32);
      if(this.owner_accounts.has(app))throw invalid();
      this.owner_accounts.set(app,text(account.external));
    }
    for(const chat of chats) {
      if(!isObject(chat))throw invalid();
      const row:Row={id:text(chat.id),app:text(chat.app,32),kind:chat.kind as Kind,parent_id:chat.parent_id==null?null:text(chat.parent_id),
        topic_key:chat.topic_key==null?null:text(chat.topic_key),state:chat.state as string,app_ids:[],
        member_private:(chat.member_private??false) as boolean,member_assistant:(chat.member_assistant??false) as boolean};
      if(!KINDS.includes(row.kind)||!(STATES as readonly unknown[]).includes(row.state)||(row.kind==='topic')!==(row.parent_id!==null)||
        (row.kind==='topic')!==(row.topic_key!==null)||this.chats.has(row.id))throw invalid();
      // A member's own private chat open now (step 4): listed only so a member's pass is taken there, never served and
      // never the owner's. Anything else carrying the mark is a list this door cannot trust.
      if(row.member_private!==false&&(row.member_private!==true||row.kind!=='private'||row.state==='active'||row.id===this.owner_chat))throw invalid();
      if(row.member_assistant!==false&&(row.member_assistant!==true||row.member_private!==true))throw invalid();
      const ids=chat.app_ids??[];
      // A topic has no app ids of its own: it is its chat's, with its key.
      if(!Array.isArray(ids)||row.kind==='topic'&&ids.length)throw invalid();
      for(const entry of ids) {
        if(!isObject(entry)||(entry.state!=='current'&&entry.state!=='old'))throw invalid();
        const app=text(entry.app??row.app,32),external=text(entry.external),key=`${app}\n${external}`;
        // Only a private chat has doors in other apps.
        if(app!==row.app&&row.kind!=='private'||this.externals.has(key))throw invalid();
        this.externals.set(key,row.id);
        row.app_ids.push({app,external,state:entry.state});
      }
      // The current ids first, the home app's first, as the app lists them.
      const rank=(entry:AppId)=>(entry.state!=='current'?2:0)+(entry.app!==row.app?1:0);
      row.app_ids.sort((a,b)=>rank(a)-rank(b));
      const current=row.app_ids.filter(entry=>entry.state==='current').map(entry=>entry.app);
      if(current.length!==new Set(current).size)throw invalid();
      this.chats.set(row.id,row);
    }
    for(const row of this.chats.values()) {
      if(row.kind!=='topic')continue;
      const parent=this.chats.get(row.parent_id!);
      if(!parent||parent.kind==='topic')throw invalid();
      this.topicRows.set(`${row.parent_id}\n${row.topic_key}`,row.id);
    }
  }

  /** Nothing is served: what the door holds until its first good read, or after a failed one (unavailable). */
  static empty(available=true):Served {
    const served=new Served({epoch:0,owner_chat:null,owner_accounts:[],chats:[]});
    served.available=available;
    return served;
  }

  private row(id:unknown):Row|null {return typeof id==='string'?this.chats.get(id)??null:null;}
  kind(id:unknown):Kind|null {return this.row(id)?.kind??null;}
  /** A topic's chat; null for a chat, or an id the list does not hold. */
  parent(id:unknown):string|null {return this.row(id)?.parent_id??null;}
  /** The chat itself, or a topic's chat; null for an id the list does not hold. */
  chatOf(id:unknown):string|null {const row=this.row(id);return row?row.parent_id??row.id:null;}
  /** The chat, or a topic's chat, is active. */
  served(id:unknown):boolean {return this.row(this.chatOf(id))?.state==='active';}
  /** The owner's private chat, or one of its topics. */
  isOwner(id:unknown):boolean {return this.owner_chat!==null&&this.chatOf(id)===this.owner_chat;}
  /** A member's own private chat that is open now, as the app marks it (step 4): never a topic, never the owner's, never
   * served. */
  memberPrivate(id:unknown):boolean {
    const row=this.row(id);
    return !!row&&row.member_private&&row.kind==='private'&&row.state!=='active'&&row.id!==this.owner_chat;
  }
  /** A served group, or a topic of one: its group's id, else null. */
  group(id:unknown):string|null {const chat=this.chatOf(id);return chat&&this.kind(chat)==='group'&&this.served(chat)?chat:null;}

  /** [app id now, topic key or null] of a chat or topic in its home app, or in `app` (a private chat's door there); null
   * for an id the list does not hold or a chat with no door in that app. A topic is only in its chat's home app. */
  address(id:unknown,app?:string):[string,string|null]|null {
    const row=this.row(id),chat=this.row(this.chatOf(id));
    if(!row||!chat)return null;
    const wanted=app??chat.app;
    if(row.kind==='topic'&&wanted!==chat.app)return null;
    const current=chat.app_ids.find(entry=>entry.state==='current'&&entry.app===wanted)?.external;
    return current===undefined?null:[current,row.topic_key];
  }
  /** The app binding a turn pass carries for this chat or topic, in its home app or `app`. */
  binding(id:unknown,app?:string):Binding|null {
    const address=this.address(id,app),chat=this.row(this.chatOf(id));
    return address&&chat?{app:app??chat.app,chat:address[0],topic:address[1]}:null;
  }
  /** The Nocheh chat an app id names (current or old), or that chat's topic with this key; null when the list holds none. */
  resolve(external:unknown,topic:string|null=null,app='telegram'):string|null {
    const chat=typeof external==='string'?this.externals.get(`${app}\n${external}`)??null:null;
    if(chat===null||topic===null||topic==='')return chat;
    return this.topicRows.get(`${chat}\n${topic}`)??null;
  }
  /** The owner's private chat's id in `app` now (its door there), or null. */
  ownerExternal(app:string):string|null {return this.owner_chat?this.address(this.owner_chat,app)?.[0]??null:null;}
  /** The owner's account in `app`, or null. */
  ownerUser(app:string):string|null {return this.owner_accounts.get(app)??null;}
}

type Fetch=typeof fetch;
/** The door's served list: read on first use, again when older than the caller allows, and again (at most once a second)
 * while a pass carries a newer guard epoch, or when the caller's `holds` test fails on it (a chat the app recorded after
 * the list was read moves no epoch). A failed read holds nothing, so nothing is served until a read succeeds; it is tried
 * again at most once a second. Reads are one at a time, so a burst of turns asks the app once. */
export class ServedList {
  private value:Served|null=null;
  private readAt=0;
  private failedAt:number|null=null;
  private queue:Promise<unknown>=Promise.resolve();

  constructor(private readonly options:{url:string;token:string;fetch?:Fetch;clock?:()=>number}) {}

  private now():number {return (this.options.clock??(()=>performance.now()/1000))();}

  private async fetchList():Promise<Served> {
    const response=await (this.options.fetch??fetch)(this.options.url.replace(/\/+$/,'')+'/internal/chats',
      {headers:{authorization:`Bearer ${this.options.token}`},signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error('served_list_unavailable');
    const body=await response.text();
    if(body.length>8*1024*1024)throw new Error('served_list_too_large');
    return new Served(JSON.parse(body));
  }

  get(epoch:number|null=null,maxAge=5,holds?:(served:Served)=>boolean):Promise<Served> {
    const next=this.queue.then(()=>this.read(epoch,maxAge,holds));
    this.queue=next.catch(()=>{});
    return next;
  }

  private async read(epoch:number|null,maxAge:number,holds?:(served:Served)=>boolean):Promise<Served> {
    const now=this.now(),value=this.value;
    const newer=epoch!==null&&value!==null&&epoch>value.epoch&&now-this.readAt>=1;
    const missing=holds!==undefined&&value!==null&&now-this.readAt>=1&&!holds(value);
    if(value&&now-this.readAt<=maxAge&&!newer&&!missing)return value;
    if(this.failedAt!==null&&now-this.failedAt<1)return Served.empty(false);
    try {
      this.value=await this.fetchList();
      this.readAt=now;
      this.failedAt=null;
      return this.value;
    } catch {
      this.value=null;
      this.failedAt=now;
      return Served.empty(false);
    }
  }
}
