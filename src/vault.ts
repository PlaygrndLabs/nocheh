import crypto from 'node:crypto';
import type pg from 'pg';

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
);`;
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

/** The value behind a placeholder, or null when the vault does not hold it. */
export async function vaultValue(database:pg.Pool|pg.PoolClient,name:string):Promise<string|null> {
  const row=(await database.query('SELECT sealed FROM secret_vault WHERE placeholder=$1',[name])).rows[0];
  return row?unseal(row.sealed):null;
}
