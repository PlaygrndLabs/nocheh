import {createHash} from 'node:crypto';
import type pg from 'pg';
import {canonical,digest} from '../archive.js';
import {HttpError} from '../http.js';
import {flushAll,placeholder,vaultKeyReady} from '../vault.js';
import type {GuardRepository} from './guards.js';

/**
 * Guarded copies made before placeholders (ADR-0518) hide each secret as `***`. Each can get its placeholders from its
 * own original, with no new check: the parts between the `***` are the original's own words, in order, so what lies
 * between them is the secret each hid. This counts, and changes nothing.
 */

const STARS='***';

/**
 * The secrets `masked` hid of `original`, in order, or null when the two do not line up. A secret whose ends could lie in
 * more than one place is null: with "a b c" and "*** ***" the check may have hidden "a" and "b c", or "a b" and "c", and
 * a guessed value would be kept under a name that a later action fills in. The parts are placed as early as they fit and
 * as late as they fit; every way of lining up lies between those two, so where both agree there is no other.
 */
export function hiddenValues(original:string,masked:string):(string|null)[]|null {
  if(!masked.includes(STARS))return [];
  if(original.includes(STARS))return null;
  const parts=masked.split(STARS),first=parts[0]!,last=parts.at(-1)!,middle=parts.slice(1,-1);
  if(!original.startsWith(first)||!original.endsWith(last)||original.length<first.length+last.length+parts.length-1)return null;
  const end=original.length-last.length;
  // Where each middle part starts, placed as early as it fits; a secret is never empty, so each starts at least one on.
  const early:number[]=[];let at=first.length;
  for(const part of middle) {
    const found=part?original.indexOf(part,at+1):at+1;
    if(found<0||found+part.length>=end)return null;
    early.push(found);at=found+part.length;
  }
  // And as late as it fits, from the end.
  const late:number[]=[];let to=end;
  for(const part of [...middle].reverse()) {
    const from=to-1-part.length;
    const found=from<0?-1:part?original.lastIndexOf(part,from):from;
    if(found<0)return null;
    late.unshift(found);to=found;
  }
  const starts=[first.length,...early.map((found,index)=>found+middle[index]!.length)];
  const ends=[...early,end];
  const sure=(index:number)=>(index===0||early[index-1]===late[index-1])&&(index===middle.length||early[index]===late[index]);
  return starts.map((start,index)=>sure(index)?original.slice(start,ends[index]):null);
}

/** Each text of `masked` beside its text in `original`, walked together; null when their shapes differ. */
export function pairedTexts(original:unknown,masked:unknown,pairs:[string,string][]=[],depth=0):[string,string][]|null {
  if(depth>60)return null;
  if(typeof original==='string'&&typeof masked==='string'){if(original!==masked)pairs.push([original,masked]);return pairs;}
  if(Array.isArray(original)&&Array.isArray(masked)) {
    if(original.length!==masked.length)return null;
    for(const [index,item] of original.entries())if(!pairedTexts(item,masked[index],pairs,depth+1))return null;
    return pairs;
  }
  if(original&&masked&&typeof original==='object'&&typeof masked==='object'&&!Array.isArray(original)&&!Array.isArray(masked)) {
    const keys=Object.keys(original);
    if(keys.length!==Object.keys(masked).length||keys.some(key=>!(key in masked)))return null;
    for(const key of keys)if(!pairedTexts((original as any)[key],(masked as any)[key],pairs,depth+1))return null;
    return pairs;
  }
  return original===masked?pairs:null;
}

/** Whether any text in value holds `***`. */
function holdsStars(value:unknown,depth=0):boolean {
  if(typeof value==='string')return value.includes(STARS);
  if(depth>60||!value||typeof value!=='object')return false;
  return Object.values(value).some(item=>holdsStars(item,depth+1));
}

/** `unsure`: hidden spots that stay `***` because their ends could lie in more than one place; `unsure_only`: copies with
 *  no other spot, left as they are. */
export type RemaskCount={copies:number;owner_edits:number;with_secrets:number;ready:number;not_lined_up:number;unsure_only:number;unsure:number;secrets:number};

type Copy={id:string;revision:number;input:unknown;content:unknown;author:string;version:string;expected:number|null};
/** Every current guarded copy, a page at a time. */
async function* currentCopies(derived:pg.Pool|pg.PoolClient,page:number):AsyncGenerator<Copy> {
  let after='';
  for(;;) {
    const rows=(await derived.query(`SELECT s.id,s.input,r.content,r.author,r.revision,r.preparation_version,r.expected_revision FROM guard_sources s
      JOIN guard_revisions r ON r.source_id=s.id AND r.revision=s.active_revision WHERE s.id>$1 ORDER BY s.id LIMIT $2`,[after,page])).rows;
    if(!rows.length)return;
    for(const row of rows)yield {id:row.id,revision:row.revision,author:row.author,version:row.preparation_version,expected:row.expected_revision,
      input:row.input?.length?JSON.parse(row.input.toString()):null,content:row.content?.length?JSON.parse(row.content.toString()):null};
    after=rows.at(-1)!.id;
  }
}

/** Each `***` of value's texts in turn given its own placeholder, by walking the copy beside its original. */
export function withPlaceholders(original:unknown,masked:unknown,depth=0):unknown {
  if(typeof masked==='string'&&typeof original==='string') {
    // A secret whose ends are unsure stays ***.
    const values=hiddenValues(original,masked)!;let index=0;
    return masked.split(STARS).reduce((text,part)=>{const value=values[index++];return text+(value===null?STARS:placeholder(value!))+part;});
  }
  if(Array.isArray(masked))return masked.map((item,index)=>withPlaceholders((original as unknown[])[index],item,depth+1));
  if(masked&&typeof masked==='object')return Object.fromEntries(Object.entries(masked).map(([key,item])=>[key,withPlaceholders((original as any)[key],item,depth+1)]));
  return masked;
}

/** What the rebuild would do (ADR-0522, ADR-0527): the count, and each copy that gets placeholders in place of its `***`. */
async function planRemask(derived:pg.Pool|pg.PoolClient,page=200) {
  const count:RemaskCount={copies:0,owner_edits:0,with_secrets:0,ready:0,not_lined_up:0,unsure_only:0,unsure:0,secrets:0};
  const seen=new Set<string>(),ready:Copy[]=[];
  for await(const copy of currentCopies(derived,page)) {
    count.copies++;
    if(copy.author==='owner'){count.owner_edits++;continue;}
    // An emptied copy is one removed as off the record (ADR-0405), and so is an emptied original (ADR-0456).
    if(copy.content===null)continue;
    const pairs=copy.input===null?null:pairedTexts(copy.input,copy.content);
    const hiding=pairs?pairs.filter(([,masked])=>masked.includes(STARS)):null;
    // A copy counts only when one of its texts hides something, whether or not it lines up with its original.
    if(hiding?!hiding.length:!holdsStars(copy.content))continue;
    count.with_secrets++;
    const values=hiding?hiding.map(([original,masked])=>hiddenValues(original,masked)):null;
    if(!values||values.some(found=>found===null)){count.not_lined_up++;continue;}
    const spots=values.flatMap(found=>found!),sure=spots.filter(value=>value!==null);
    count.unsure+=spots.length-sure.length;
    if(!sure.length){count.unsure_only++;continue;}
    count.ready++;ready.push(copy);
    // Only a short hash of each, to count them once: never the value.
    for(const value of sure)seen.add(createHash('sha256').update(value).digest('base64').slice(0,16));
  }
  count.secrets=seen.size;
  // The code names exactly these copies at these revisions, so a commit changes only what the owner read.
  return {count,ready,code:digest(canonical(ready.map(copy=>[copy.id,copy.revision]))).slice(0,12)};
}

/** How many current guarded copies hide a secret as `***`, how many could get placeholders from their own original, and
 *  the code that rebuilds exactly those. */
export async function countRemask(derived:pg.Pool|pg.PoolClient,page=200):Promise<RemaskCount&{code?:string}> {
  const plan=await planRemask(derived,page);
  return plan.ready.length?{...plan.count,code:plan.code}:plan.count;
}

export const REMASK_VERSION='placeholders-v1',UNDO_VERSION='placeholders-undo-v1';
const vaultRows=async(derived:pg.Pool|pg.PoolClient)=>Number((await derived.query('SELECT count(*)::int AS n FROM secret_vault')).rows[0].n);

/**
 * Rebuild the counted copies with placeholders in one batch (ADR-0527), when `code` is the count's: each secret is kept in
 * the vault first, then all copies are published with one epoch move. The originals, the owner's edits and memory stay
 * as they are.
 */
export async function remask(derived:pg.Pool,guards:GuardRepository,code:unknown) {
  if(typeof code!=='string'||!/^[a-f0-9]{12}$/.test(code))throw new HttpError(400,'invalid_placeholders_code');
  if(!vaultKeyReady())throw new HttpError(409,'vault_key_missing');
  const plan=await planRemask(derived);
  if(plan.code!==code||!plan.ready.length)throw new HttpError(409,'placeholders_changed');
  const before=await vaultRows(derived);
  const items=plan.ready.map(copy=>({id:copy.id,expected:copy.revision,content:withPlaceholders(copy.input,copy.content),
    operation_id:digest(canonical([REMASK_VERSION,copy.id,copy.revision]))}));
  // Every placeholder is in the vault before any copy names it, or nothing changes.
  await flushAll();
  const names=[...new Set(items.flatMap(item=>JSON.stringify(item.content).match(/<(?:pass|key|phrase)_[a-km-np-z2-9]{6}>/g)??[]))];
  const kept=Number((await derived.query('SELECT count(*)::int AS n FROM secret_vault WHERE placeholder=ANY($1::text[])',[names])).rows[0].n);
  if(kept!==names.length)throw new HttpError(503,'vault_unavailable');
  const result=await guards.publishBatch(items,REMASK_VERSION);
  return {...result,secrets:names.length,vault_before:before,vault_after:await vaultRows(derived),left:(await planRemask(derived)).count};
}

/** The copies the rebuild made that are still current: undo puts each one's earlier copy back, in one batch too. */
async function planUndo(derived:pg.Pool|pg.PoolClient) {
  const back:{id:string;revision:number;expected:number}[]=[];
  for await(const copy of currentCopies(derived,200))
    if(copy.author==='automatic'&&copy.version===REMASK_VERSION&&copy.expected!==null)back.push({id:copy.id,revision:copy.revision,expected:copy.expected});
  return {back,code:digest(canonical(['undo',...back.map(copy=>[copy.id,copy.revision])])).slice(0,12)};
}
export async function countUndo(derived:pg.Pool|pg.PoolClient) {
  const plan=await planUndo(derived);
  return plan.back.length?{rebuilt:plan.back.length,code:plan.code}:{rebuilt:0};
}
export async function undoRemask(derived:pg.Pool,guards:GuardRepository,code:unknown) {
  if(typeof code!=='string'||!/^[a-f0-9]{12}$/.test(code))throw new HttpError(400,'invalid_placeholders_code');
  const plan=await planUndo(derived);
  if(plan.code!==code||!plan.back.length)throw new HttpError(409,'placeholders_changed');
  const items=[];
  for(const copy of plan.back) {
    const earlier=(await derived.query('SELECT content FROM guard_revisions WHERE source_id=$1 AND revision=$2',[copy.id,copy.expected])).rows[0];
    items.push({id:copy.id,expected:copy.revision,content:JSON.parse(earlier.content.toString()),operation_id:digest(canonical([UNDO_VERSION,copy.id,copy.revision]))});
  }
  return guards.publishBatch(items,UNDO_VERSION);
}
