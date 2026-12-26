import {createHash} from 'node:crypto';
import type pg from 'pg';

/**
 * Guarded copies made before placeholders (ADR-0518) hide each secret as `***`. Each can get its placeholders from its
 * own original, with no new check: the parts between the `***` are the original's own words, in order, so what lies
 * between them is the secret each hid. This counts, and changes nothing.
 */

const STARS='***';

/** The secrets `masked` hid of `original`, in order, or null when the two do not line up. */
export function hiddenValues(original:string,masked:string):string[]|null {
  if(!masked.includes(STARS))return [];
  if(original.includes(STARS))return null;
  const parts=masked.split(STARS),first=parts[0]!,last=parts.at(-1)!;
  if(!original.startsWith(first)||!original.endsWith(last)||original.length<first.length+last.length+parts.length-1)return null;
  const values:string[]=[],end=original.length-last.length;
  let at=first.length;
  for(const part of parts.slice(1,-1)) {
    // A secret is never empty: the next part starts at least one character on.
    const found=part?original.indexOf(part,at+1):at+1;
    if(found<0||found>end)return null;
    values.push(original.slice(at,found));at=found+part.length;
  }
  if(at>=end)return null;
  values.push(original.slice(at,end));
  return values;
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

export type RemaskCount={copies:number;owner_edits:number;with_secrets:number;ready:number;not_lined_up:number;secrets:number};

/** How many current guarded copies hide a secret as `***`, and how many could get placeholders from their own original. */
export async function countRemask(derived:pg.Pool|pg.PoolClient,page=200):Promise<RemaskCount> {
  const count:RemaskCount={copies:0,owner_edits:0,with_secrets:0,ready:0,not_lined_up:0,secrets:0};
  const seen=new Set<string>();
  let after='';
  for(;;) {
    const rows=(await derived.query(`SELECT s.id,s.input,r.content,r.author FROM guard_sources s
      JOIN guard_revisions r ON r.source_id=s.id AND r.revision=s.active_revision WHERE s.id>$1 ORDER BY s.id LIMIT $2`,[after,page])).rows;
    if(!rows.length)return {...count,secrets:seen.size};
    for(const row of rows) {
      count.copies++;
      if(row.author==='owner'){count.owner_edits++;continue;}
      // An emptied copy is one removed as off the record (ADR-0405).
      if(!row.content.length)continue;
      const pairs=pairedTexts(JSON.parse(row.input.toString()),JSON.parse(row.content.toString()));
      const hiding=pairs?pairs.filter(([,masked])=>masked.includes(STARS)):null;
      if(hiding&&!hiding.length)continue;
      count.with_secrets++;
      const values=hiding?hiding.map(([original,masked])=>hiddenValues(original,masked)):null;
      if(!values||values.some(found=>found===null)){count.not_lined_up++;continue;}
      count.ready++;
      // Only a short hash of each, to count them once: never the value.
      for(const found of values)for(const value of found!)seen.add(createHash('sha256').update(value).digest('base64').slice(0,16));
    }
    after=rows.at(-1)!.id;
  }
}
