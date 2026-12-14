import {HttpError} from '../http.js';
import {longFetch} from '../long-fetch.js';
import {engineRejected,engineUnavailable} from './engine.js';

/** Nocheh's own memory model call (ADR-0380): `system` is the fixed part, the same for every message, which the model
 *  provider keeps in its prompt cache; `user` is the one message's evidence. Answers the model's text, or null when the
 *  memory model is not one that can be asked this way, so the caller asks the memory engine instead. */
export type MemoryReasoner=(input:{space:string;system:string;user:string})=>Promise<string|null>;

/** The most output one learning answer may take: the meter's own bound. Only what the model writes is paid for. */
export const learningOutputTokens=8192;

/** The memory meter (services/honcho/meter.py) asks the memory model on Nocheh's behalf, as it does for Honcho: it has the
 *  provider key, checks the request for secrets through the archive, keeps the monthly thinking limit and prices the call
 *  with its cache reads. Its Messages route answers only when the memory model is Anthropic's own API. */
export function meterReasoner(base:string,token:string):MemoryReasoner {
  const url=new URL(base);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('invalid_memory_meter_url');
  return async({space,system,user})=>{
    let response:Response;
    try{response=await longFetch(url.origin+'/v1/messages',{method:'POST',signal:AbortSignal.timeout(480000),
      headers:{'content-type':'application/json',authorization:'Bearer '+token,'x-nocheh-workspace':space,'x-nocheh-priority':'background'},
      body:JSON.stringify({max_tokens:learningOutputTokens,system:[{type:'text',text:system,cache_control:{type:'ephemeral'}}],
        messages:[{role:'user',content:user}]})});}
    catch{throw engineUnavailable();}
    const text=await response.text();
    if(text.length>2*1024*1024)throw new HttpError(503,'memory_reasoning_response_limit');
    let body:any;try{body=JSON.parse(text);}catch{body=null;}
    if(!response.ok) {
      const reason=typeof body?.error?.message==='string'?body.error.message.slice(0,80):'';
      // Another memory provider, or a meter from before this route that a running update has not recreated yet.
      if(response.status===403&&(reason==='messages_route_unavailable'||reason==='route_denied'))return null;
      console.warn(JSON.stringify({event:'memory_reasoning_rejected',status:response.status,reason:/^[a-z_]+$/.test(reason)?reason:''}));
      throw response.status===503?engineUnavailable():engineRejected();
    }
    // A refusal or an answer without text is no learning result; asking again may answer.
    if(body?.stop_reason==='refusal'||!Array.isArray(body?.content))throw engineRejected();
    return body.content.filter((block:any)=>block?.type==='text'&&typeof block.text==='string').map((block:any)=>block.text as string).join('');
  };
}

/** The JSON object in a model's answer: a fence or a line around it is left out. The checks after it still decide. */
export function answerObject(text:string):string {
  const start=text.indexOf('{'),end=text.lastIndexOf('}');
  return start>=0&&end>start?text.slice(start,end+1):text;
}
