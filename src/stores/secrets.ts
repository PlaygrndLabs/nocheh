import type pg from 'pg';
import {chats} from '../chats.js';
import {HttpError,object} from '../http.js';
import {SECRET_PLACES_MOST,type SavedSecret,type SecretPage} from '../secret-wire.js';
import {secretPlace} from '../vault.js';


const NAME=/^(?:pass|key|phrase)_[a-km-np-z2-9]{6}$/,CURSOR=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?\|<(?:pass|key|phrase)_[a-km-np-z2-9]{6}>$/;
const PAGE=100,COLUMNS=`placeholder,kind,label,created_at,chats,allowed,(created_at AT TIME ZONE 'UTC')::text AS at`;

const shown=(row:any):SavedSecret=>({placeholder:row.placeholder,kind:row.kind,label:row.label,saved_at:row.created_at.toISOString(),
  chats:row.chats.map((chat:string)=>chats().resolve('telegram',chat)),allowed:row.allowed});

/**
 * The saved secrets, newest first, a page at a time: `from=credential` only those a #credential message saved, which
 * were sent on purpose, `from=check` only those the check found in other text; `q` matches a name or a placeholder.
 */
export async function listSecrets(derived:pg.Pool,input:URLSearchParams):Promise<SecretPage> {
  const from=input.get('from')??'',after=input.get('after')??'',q=(input.get('q')??'').trim().slice(0,100);
  if(!['','credential','check'].includes(from)||after&&!CURSOR.test(after))throw new HttpError(400,'invalid_secret_query');
  const [time,name]=after?after.split('|'):[null,null];
  const rows=(await derived.query(`SELECT ${COLUMNS} FROM secret_vault
    WHERE ($1='' OR ($1='credential')=(cardinality(chats)>0))
      AND ($2::timestamp IS NULL OR (created_at,placeholder)<($2::timestamp AT TIME ZONE 'UTC',$3::text))
      AND ($4='' OR strpos(lower(coalesce(label,'')||' '||placeholder),lower($4))>0)
    ORDER BY created_at DESC,placeholder DESC LIMIT $5`,[from,time,name,q,PAGE+1])).rows;
  const page=rows.slice(0,PAGE),last=page.at(-1);
  return {secrets:page.map(shown),next:rows.length>PAGE&&last?last.at+'|'+last.placeholder:null};
}

/** Set where a secret may be used. Each entry is a site's host or a tool; an empty list lets it into any action the
 *  owner approves, as before the list. */
export async function setSecretPlaces(derived:pg.Pool,name:string,input:unknown):Promise<SavedSecret> {
  if(!NAME.test(name))throw new HttpError(404,'secret_not_found');
  const body=object(input);
  if(Object.keys(body).some(key=>key!=='allowed')||!Array.isArray(body.allowed)||body.allowed.length>SECRET_PLACES_MOST||
    !body.allowed.every(entry=>typeof entry==='string'&&entry.length<=300))throw new HttpError(400,'invalid_secret_places');
  const allowed=[...new Set(body.allowed.map(entry=>{const place=secretPlace(entry as string);if(!place)throw new HttpError(400,'invalid_secret_place');return place;}))].sort();
  const row=(await derived.query(`UPDATE secret_vault SET allowed=$2 WHERE placeholder=$1 RETURNING ${COLUMNS}`,[`<${name}>`,allowed])).rows[0];
  if(!row)throw new HttpError(404,'secret_not_found');
  return shown(row);
}
