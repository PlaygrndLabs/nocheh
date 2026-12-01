import {createServer,type IncomingMessage,type Server,type ServerResponse} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {RequestError,TooLarge,Unavailable} from './checks.js';
import type {Gateway} from './gateway.js';

/*
 * The authenticated HTTP service around the WhatsApp front door (services/telegram/server.py). Only Nocheh's core calls
 * it, with the service token; /health answers anyone, and never carries a pairing code, a number's digits beyond the
 * door's own account, or any text. There is no route for cards, notices, member reads or chat refreshes: those stay
 * Telegram's (ADR-0331 point 7), and the app's adapter declares none for WhatsApp.
 */

const BODY_LIMIT=4*1024*1024;
type Route=(gateway:Gateway,body:Record<string,unknown>)=>Promise<unknown>|unknown;
const ROUTES:Record<string,Route>={
  '/internal/whatsapp/identity':gateway=>gateway.identity(),
  '/internal/whatsapp/presence':(gateway,body)=>gateway.presence(body),
  '/internal/whatsapp/reply':(gateway,body)=>gateway.reply(body),
  '/internal/whatsapp/action':(gateway,body)=>gateway.action(body),
  '/internal/whatsapp/refusal':(gateway,body)=>gateway.refusal(body),
  '/internal/whatsapp/leave':(gateway,body)=>gateway.leave(body),
  '/internal/whatsapp/file':(gateway,body)=>gateway.file(body),
  '/internal/whatsapp/link':(gateway,body)=>gateway.link(body),
};

export function health(gateway:Gateway|null):Record<string,unknown> {
  const details=gateway?.health()??{state:'not_started'};
  return {ok:true,service:'whatsapp',whatsapp:details.state,whatsapp_details:details};
}

function send(res:ServerResponse,status:number,value:unknown):void {
  const body=Buffer.from(JSON.stringify(value));
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','content-length':String(body.length),'cache-control':'no-store'});
  res.end(body);
}

function authorized(req:IncomingMessage,token:string):boolean {
  const expected=Buffer.from(`Bearer ${token}`),actual=Buffer.from(req.headers.authorization??'');
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
}

/** The request's JSON object, or null for a body over the limit; anything that is not one object is a RequestError. */
async function body(req:IncomingMessage):Promise<Record<string,unknown>|null> {
  const declared=Number(req.headers['content-length']??'0');
  if(!(declared>0&&declared<=BODY_LIMIT))return null;
  const parts:Buffer[]=[];
  let size=0;
  for await(const chunk of req) {
    size+=(chunk as Buffer).length;
    if(size>BODY_LIMIT)return null;
    parts.push(chunk as Buffer);
  }
  let value:unknown;
  try {value=JSON.parse(Buffer.concat(parts).toString('utf8'));} catch {throw new RequestError('invalid_request');}
  if(!value||typeof value!=='object'||Array.isArray(value))throw new RequestError('expected_object');
  return value as Record<string,unknown>;
}

/** The door's server. `gateway` is read per request, so health answers while the door is still starting. */
export function doorServer(gateway:()=>Gateway|null,token:string,log:(event:string,fields?:Record<string,unknown>)=>void=()=>{}):Server {
  return createServer(async(req,res)=>{
    try {
      const path=(req.url??'').split('?')[0]!;
      if(req.method==='GET')return path==='/health'?send(res,200,health(gateway())):send(res,404,{error:'not_found'});
      if(req.method!=='POST')return send(res,405,{error:'method_not_allowed'});
      if(!authorized(req,token))return send(res,401,{error:'unauthorized'});
      const route=ROUTES[path];
      if(!route)return send(res,404,{error:'not_found'});
      const parsed=await body(req);
      if(!parsed)return send(res,413,{error:'invalid_body_size'});
      const door=gateway();
      if(!door)throw new Unavailable();
      send(res,200,await route(door,parsed));
    } catch(error) {
      if(res.headersSent)return void res.destroy();
      if(error instanceof TooLarge)return send(res,413,{error:'attachment_too_large'});
      if(error instanceof RequestError)return send(res,400,{error:error.code});
      if(error instanceof Unavailable)return send(res,503,{error:error.code});
      // Codes only: an error's own message may hold a chat's text or a number.
      const name=(error as Error)?.constructor?.name;
      log('whatsapp_route_failed',{error_type:typeof name==='string'&&/^[A-Za-z_]{1,64}$/.test(name)?name:null});
      send(res,503,{error:'whatsapp_unavailable',...(typeof name==='string'&&/^[A-Za-z_]{1,64}$/.test(name)?{error_type:name}:{})});
    }
  });
}
