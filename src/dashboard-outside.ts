import {createPublicKey,verify,type KeyObject} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import {HttpError} from './http.js';

/**
 * The dashboard from outside (ADR-0333): one https address the owner sets, reached through the mini app's Cloudflare
 * tunnel, with Cloudflare Access in front. Every request on it must carry an Access token for that application.
 */
export type Outside={origin:string;host:string;team:string;aud:string};

const HOST=/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The address and Access application from .env, or null unless all three are set and well formed. */
export function outsideSettings(value:Record<string,unknown>):Outside|null {
  const address=String(value.url??''),team=String(value.team??''),aud=String(value.aud??'');
  if(!address||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(team)||!/^[0-9a-f]{64}$/.test(aud))return null;
  let url:URL;try{url=new URL(address);}catch{return null;}
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.search||url.hash||url.pathname!=='/'||!HOST.test(url.hostname))return null;
  return {origin:url.origin,host:url.hostname,team,aud};
}

/**
 * A request that came through Cloudflare: Cloudflare adds these to every request it passes on. Such a request is
 * never taken as local, whatever Host it names, so a tunnel that rewrites Host cannot skip the Access check.
 */
export const throughCloudflare=(req:IncomingMessage)=>['cf-ray','cf-connecting-ip','cf-access-jwt-assertion'].some(name=>name in req.headers);

const decode=(part:string)=>JSON.parse(Buffer.from(part,'base64url').toString('utf8')) as Record<string,unknown>;

/** The team's signing keys, fetched when a token names a key not seen yet, at most once a minute. */
export class AccessKeys {
  private keys=new Map<string,KeyObject>();private fetched=0;private pending:Promise<void>|undefined;
  constructor(readonly team:string,private readonly load:(url:string)=>Promise<unknown>=defaultLoad,private readonly clock=()=>Date.now()){}
  async key(kid:string):Promise<KeyObject|undefined> {
    if(!this.keys.has(kid)&&this.clock()-this.fetched>=60_000)await (this.pending??=this.refresh().finally(()=>{this.pending=undefined;}));
    return this.keys.get(kid);
  }
  private async refresh() {
    this.fetched=this.clock();
    // Only the HTTP tests point this elsewhere; Compose never sets it.
    const url=process.env.NOCHEH_TEST_ACCESS_CERTS_URL||`https://${this.team}.cloudflareaccess.com/cdn-cgi/access/certs`;
    const body=await this.load(url) as {keys?:unknown};
    const keys=new Map<string,KeyObject>();
    for(const jwk of Array.isArray(body?.keys)?body.keys as Record<string,unknown>[]:[]) {
      if(typeof jwk.kid!=='string'||jwk.kty!=='RSA')continue;
      try{keys.set(jwk.kid,createPublicKey({key:jwk as never,format:'jwk'}));}catch{/* a key Node cannot read is left out */}
    }
    if(keys.size)this.keys=keys;
  }
}

async function defaultLoad(url:string):Promise<unknown> {
  const response=await fetch(url,{signal:AbortSignal.timeout(10_000)});
  if(!response.ok)throw new HttpError(503,'access_keys_unavailable');
  return response.json();
}

/** Checks Cloudflare Access's token for this application: its signature, team, audience and time. */
export async function verifyAccess(token:string,outside:Outside,keys:AccessKeys,now=Date.now()):Promise<void> {
  const refuse=()=>new HttpError(403,'access_required');
  const parts=token.split('.');
  if(token.length>8192||parts.length!==3)throw refuse();
  let header:Record<string,unknown>,claims:Record<string,unknown>;
  try{header=decode(parts[0]!);claims=decode(parts[1]!);}catch{throw refuse();}
  if(header.alg!=='RS256'||typeof header.kid!=='string')throw refuse();
  const key=await keys.key(header.kid).catch(()=>undefined);
  if(!key||!verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),key,Buffer.from(parts[2]!,'base64url')))throw refuse();
  const audience=Array.isArray(claims.aud)?claims.aud:[claims.aud];
  const seconds=now/1000;
  if(claims.iss!==`https://${outside.team}.cloudflareaccess.com`||!audience.includes(outside.aud))throw refuse();
  if(typeof claims.exp!=='number'||claims.exp<=seconds)throw refuse();
  if(typeof claims.nbf==='number'&&claims.nbf>seconds+60)throw refuse();
}
