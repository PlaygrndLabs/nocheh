import crypto from 'node:crypto';
import type pg from 'pg';
import {SECRET_TOOLS} from './secret-wire.js';

/**
 * The secret vault (ADR-0518): a secret the check finds is replaced, in what models read, with a short placeholder such
 * as `<pass_k3f9qa>`, and its value is kept here, sealed, so an action can put it back where it runs.
 *
 * A placeholder is named from the value with a keyed hash, so the same value has the same placeholder in every text
 * and every check, and naming needs no lookup: masking stays a pure function. The key is `NOCHEH_VAULT_KEY`, which
 * only Nocheh's own services hold; without it a secret is hidden as `***`, as before, and nothing is kept.
 */
export const VAULT_TABLE=`
CREATE TABLE IF NOT EXISTS secret_vault (
 placeholder text PRIMARY KEY,sealed bytea NOT NULL,kind text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
-- The chats a #credential message saved it from (ADR-0520); empty for a secret the check found in any text.
ALTER TABLE secret_vault ADD COLUMN IF NOT EXISTS chats text[] NOT NULL DEFAULT '{}';
-- The name a #credential message gave it, and the sites and tools the owner lets it be used on (ADR-0526).
ALTER TABLE secret_vault ADD COLUMN IF NOT EXISTS label text;
ALTER TABLE secret_vault ADD COLUMN IF NOT EXISTS allowed text[] NOT NULL DEFAULT '{}';`;
const ALPHABET='abcdefghijkmnpqrstuvwxyz23456789';
export const PLACEHOLDER=/<(?:pass|key|phrase)_[a-km-np-z2-9]{6}>/g;
const PROVIDER=/^(?:sk-|gh[pousr]_|github_pat_|xox[abprs]-|[sr]k_(?:live|test)_|AIza|hf_|AKIA|eyJ|-----BEGIN|\d{8,10}:AA)/;

let keys:{name:Buffer;seal:Buffer}|null|undefined;
function vaultKeys() {
  if(keys===undefined) {
    const secret=process.env.NOCHEH_VAULT_KEY??'';
    keys=secret.length>=32?{name:Buffer.from(crypto.hkdfSync('sha256',secret,'','nocheh-vault-name',32)),
                            seal:Buffer.from(crypto.hkdfSync('sha256',secret,'','nocheh-vault-seal',32))}:null;
  }
  return keys;
}
/** Whether this process holds a vault key, so secrets get placeholders and not `***`. */
export const vaultKeyReady=():boolean=>vaultKeys()!==null;

/** Read the key again, for tests that set or clear it. */
export function resetVaultKey():void {keys=undefined;}

/** What a value is, by its shape: a key in a provider's format or long and unbroken, a phrase of words, or else a
 *  password, codes of digits included. Only the placeholder's name says it; nothing depends on it. */
export function secretKind(value:string):'key'|'phrase'|'pass' {
  if(PROVIDER.test(value)||(value.length>=24&&!/\s/.test(value)))return 'key';
  if(/\S\s+\S/.test(value))return 'phrase';
  return 'pass';
}

/** The placeholder for value, or `***` without a vault key. A placeholder is remembered for the vault to keep. */
export function placeholder(value:string):string {
  const key=vaultKeys();
  if(!key)return '***';
  const hash=crypto.createHmac('sha256',key.name).update(value,'utf8').digest();
  let name='';
  for(let index=0;index<6;index++)name+=ALPHABET[hash[index]!%ALPHABET.length];
  const result=`<${secretKind(value)}_${name}>`;
  if(!known.has(result))remember(result,value);
  return result;
}

export function seal(value:string):Buffer {
  const key=vaultKeys();if(!key)throw new Error('vault_key_missing');
  const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key.seal,nonce);
  const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return Buffer.concat([nonce,cipher.getAuthTag(),body]);
}
export function unseal(sealed:Buffer):string {
  const key=vaultKeys();if(!key)throw new Error('vault_key_missing');
  const decipher=crypto.createDecipheriv('aes-256-gcm',key.seal,sealed.subarray(0,12));
  decipher.setAuthTag(sealed.subarray(12,28));
  return Buffer.concat([decipher.update(sealed.subarray(28)),decipher.final()]).toString('utf8');
}

// Placeholders named in this process and not yet kept. Masking is synchronous, so they are written a moment later by
// the process's vault writer; one never written is unknown, and an action that names it stops.
const known=new Set<string>(),waiting=new Map<string,string>();
let pool:pg.Pool|null=null,timer:NodeJS.Timeout|null=null,writing:Promise<void>|null=null;
const KNOWN_LIMIT=100_000;

function remember(name:string,value:string) {
  if(!pool)return;
  waiting.set(name,value);
  timer??=setTimeout(()=>{timer=null;void flushVault();},200);
  timer.unref?.();
}

/** Keep the vault in this pool's database. A process without one names placeholders that only another process keeps. */
export function attachVault(database:pg.Pool):void {pool=database;}
export function detachVault():void {pool=null;waiting.clear();known.clear();if(timer)clearTimeout(timer);timer=null;}

/** Write every waiting placeholder. A write that fails is tried again by the next one. */
export async function flushVault():Promise<void> {
  if(writing)await writing;
  if(!pool||!waiting.size)return;
  const batch=[...waiting].slice(0,1000);
  writing=(async()=>{
    try {
      await pool!.query(`INSERT INTO secret_vault(placeholder,sealed,kind)
        SELECT * FROM unnest($1::text[],$2::bytea[],$3::text[]) ON CONFLICT (placeholder) DO NOTHING`,
        [batch.map(([name])=>name),batch.map(([,value])=>seal(value)),batch.map(([name])=>name.slice(1,name.indexOf('_')))]);
      for(const [name] of batch) {
        waiting.delete(name);
        if(known.size>=KNOWN_LIMIT)known.clear();
        known.add(name);
      }
    } catch {
      // Left waiting; the next placeholder named tries again.
    }
  })();
  try {await writing;} finally {writing=null;}
  if(waiting.size&&!timer){timer=setTimeout(()=>{timer=null;void flushVault();},waiting.size>=1000?0:5000);timer.unref?.();}
}

/** Write every waiting placeholder now, a thousand at a time, until none is left or a write fails. */
export async function flushAll():Promise<void> {
  for(let left=Infinity;waiting.size&&waiting.size<left;) {left=waiting.size;await flushVault();}
}

/** The value behind a placeholder, or null when the vault does not hold it. */
export async function vaultValue(database:pg.Pool|pg.PoolClient,name:string):Promise<string|null> {
  const row=(await database.query('SELECT sealed FROM secret_vault WHERE placeholder=$1',[name])).rows[0];
  return row?unseal(row.sealed):null;
}

/** Every placeholder named in the strings of value, keys included, once each. */
export function placeholdersIn(value:unknown,found=new Set<string>(),depth=0):string[] {
  if(depth>60)return [...found];
  if(typeof value==='string')for(const name of value.match(PLACEHOLDER)??[])found.add(name);
  else if(Array.isArray(value))for(const item of value)placeholdersIn(item,found,depth+1);
  else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){placeholdersIn(key,found,depth+1);placeholdersIn(item,found,depth+1);}
  return [...found];
}

/** The value of each placeholder value names, or the first one the vault does not hold. A secret saved from chats
 *  (ADR-0520) is given only to an action of one of them or of the owner's private chat: `place` names the action's chat
 *  and the owner's, and a secret of another chat is `elsewhere`. A secret with a list of places (ADR-0526) is given only
 *  to an action whose own place, `place.where`, is on it, and is `notHere` anywhere else. */
export async function vaultValues(database:pg.Pool|pg.PoolClient,value:unknown,place?:{chat:string;owner:string|null;where?:string}):
  Promise<{values:Record<string,string>}|{unknown:string}|{elsewhere:string}|{notHere:string}> {
  const names=placeholdersIn(value);if(!names.length)return {values:{}};
  const rows=(await database.query('SELECT placeholder,sealed,chats,allowed FROM secret_vault WHERE placeholder=ANY($1::text[])',[names])).rows;
  const values:Record<string,string>={};
  for(const row of rows) {
    if(row.chats.length&&!(place&&(row.chats.includes(place.chat)||place.chat===place.owner)))return {elsewhere:row.placeholder};
    if(row.allowed.length&&!(place?.where&&row.allowed.some((entry:string)=>placeAllows(entry,place.where!))))return {notHere:row.placeholder};
    values[row.placeholder]=unseal(row.sealed);
  }
  const missing=names.find(name=>!(name in values));
  return missing?{unknown:missing}:{values};
}

const SITE=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,MACHINE=/^machine:[a-f0-9]{32}$/;

/** One entry of a secret's list, as the owner typed it, in the form it is kept; null when it is neither a site nor a tool.
 *  A site may be given as an address: only its host is kept. */
export function secretPlace(value:string):string|null {
  let entry=value.trim().toLowerCase();
  if((SECRET_TOOLS as readonly string[]).includes(entry)||MACHINE.test(entry))return entry;
  if(/^https?:\/\//.test(entry)){try{entry=new URL(entry).hostname;}catch{return null;}}
  entry=entry.replace(/^\*\./,'').replace(/\.$/,'');
  return SITE.test(entry)?entry:null;
}

/** Whether an entry of a secret's list lets it into an action at where: the same tool, or a site that is where's host or
 *  one of its parents, so `example.com` covers `login.example.com`. */
export function placeAllows(entry:string,where:string):boolean {
  return entry===where||(!entry.includes(':')&&SITE.test(entry)&&where.endsWith('.'+entry));
}

/** Where an action runs, as a secret's list names it: the host of the site it opens or calls, the connected service, or
 *  commands. */
export function actionPlace(kind:string,args:unknown):string {
  const value=(args&&typeof args==='object'?args:{}) as Record<string,unknown>;
  if(kind==='mcp'&&typeof value.connection==='string')return value.connection;
  if((kind==='browser'||kind==='mcp')&&typeof value.url==='string'){try{return new URL(value.url).hostname.toLowerCase();}catch{return '';}}
  return kind==='shell'?'commands':'';
}

// Shorter values are hidden only as written: their encodings are too short to be told from ordinary text.
export const ENCODED_MIN=6;
const quoted=(value:string,plus:boolean)=>[...Buffer.from(value)].map(byte=>{
  const char=String.fromCharCode(byte);
  return /[A-Za-z0-9_.~-]/.test(char)?char:plus&&char===' '?'+':'%'+byte.toString(16).toUpperCase().padStart(2,'0');
}).join('');

/** The ways a value is often written in a command's output, longest first, the value itself included: as
 *  tools/operations/security/secret_values.py writes them. */
export function spellings(secret:string):string[] {
  const found=new Set([secret]);
  if(secret.length>=ENCODED_MIN) {
    const raw=Buffer.from(secret);
    for(const encoded of [raw.toString('base64'),raw.toString('base64').replace(/\+/g,'-').replace(/\//g,'_')])found.add(encoded).add(encoded.replace(/=+$/,''));
    found.add(quoted(secret,false)).add(quoted(secret,true)).add(raw.toString('hex')).add(raw.toString('hex').toUpperCase());
  }
  return [...found].sort((a,b)=>b.length-a.length);
}

/**
 * A command's output as it streams, with each secret it was given, in any of its spellings, replaced by its placeholder.
 * The last bytes, as many as the longest spelling less one, wait for the next part, so a value cut between two parts is
 * still found; `end` gives them.
 */
export class OutputHider {
  private readonly pairs:[Buffer,Buffer][];
  private readonly hold:number;
  private carry=Buffer.alloc(0);
  constructor(secrets:Record<string,string>) {
    this.pairs=Object.entries(secrets).filter(([,secret])=>secret).flatMap(([name,secret])=>spellings(secret).map(spelling=>[Buffer.from(spelling),Buffer.from(name)] as [Buffer,Buffer]))
      .sort((a,b)=>b[0].length-a[0].length);
    this.hold=Math.max(0,...this.pairs.map(([spelling])=>spelling.length-1));
  }
  push(part:Buffer):Buffer {return this.take(Buffer.concat([this.carry,part]),false);}
  end():Buffer {return this.take(this.carry,true);}
  private take(text:Buffer,last:boolean):Buffer {
    const cut=last?text.length:Math.max(0,text.length-this.hold),out:Buffer[]=[];
    let at=0;
    while(at<cut) {
      // The first spelling that starts before the cut; the longest at one place. One that starts there ends in text.
      let best:[number,Buffer,Buffer]|null=null;
      for(const [spelling,name] of this.pairs) {
        const found=text.indexOf(spelling,at);
        if(found>=0&&found<cut&&(!best||found<best[0]))best=[found,spelling,name];
      }
      if(!best){out.push(text.subarray(at,cut));at=cut;break;}
      out.push(text.subarray(at,best[0]),best[2]);at=best[0]+best[1].length;
    }
    this.carry=Buffer.from(text.subarray(at));
    return Buffer.concat(out);
  }
}
