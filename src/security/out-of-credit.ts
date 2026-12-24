/** How providers say that the account is out of credit or at a spending, usage or budget limit (ADR-0485): the same three
 *  values as in services/hermes/usage.py, where they are explained. One list of answers tests both. */
const OUT_OF_CREDIT=new RegExp('(?:insufficient|not[ _]enough|out[ _]of|\\b(?:no|any))[ _](?:[a-z]+[ _]){0,2}(?:credit|balance|funds|quota)'+
  '|(?:credit|balance|quota|budget)s?[ _](?:[a-z]+[ _]){0,2}(?:too[ _]low|insufficient|exhausted|depleted|used[ _]up|exceeded|reached|failed)'+
  '|current[ _]quota|spend(?:ing)?[ _](?:limit|cap)|(?:usage|budget|billing|billing[ _]hard|daily|weekly|monthly|key)[ _]limit'+
  '|out[ _]of[ _](?:[a-z]+[ _])?usage|billing[ _](?:error|not[ _]active)|arrearage|payment[ _]required','i');
const SHORT_QUOTA=/per[ _]?(?:minute|second)|retry in \d|throttling|(?:concurrency|usage) allocated quota|increase your quota limit/i;
const REFUSAL_PARTS=['error','type','code','error_code','message','detail','details','metadata','raw','limit_source'];
/** The code Nocheh's own services pass on for it, never the provider's words. */
export const NO_CREDIT='provider_out_of_credit';
const BODY=16*1024,WAIT=5000;

const parsed=(text:string):unknown=>{try{return JSON.parse(text);}catch{return null;}};
/** What a provider's refusal says of itself, from its parsed body or its plain text. */
function refusalWords(body:unknown):string {
  const words:string[]=[],parts:unknown[]=Array.isArray(body)?[...body]:[body];
  for(const part of parts) {
    if(typeof part==='string') {
      const inner=/^\s*[{[]/.test(part)?parsed(part):null;
      if(inner&&typeof inner==='object')parts.push(...(Array.isArray(inner)?inner:[inner]));else words.push(part.slice(0,2000));
    } else if(part&&typeof part==='object'&&!Array.isArray(part))
      for(const name of REFUSAL_PARTS)if(name in part)parts.push((part as Record<string,unknown>)[name]);
  }
  return words.join(' ');
}
/** Whether a refusal says that the provider account is out of credit or at a limit. */
export function outOfCredit(status:number,text:string):boolean {
  if(status===402)return true;
  const words=refusalWords(parsed(text)??text);return status>=400&&OUT_OF_CREDIT.test(words)&&!SHORT_QUOTA.test(words);
}
/** The same for a refused answer, whose start is read, for a few seconds at most, and goes nowhere else. */
export async function refusedForCredit(response:Response):Promise<boolean> {
  const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
  const late=setTimeout(()=>{void reader?.cancel().catch(()=>{});},WAIT);
  try {
    while(reader&&size<=BODY){const {done,value}=await reader.read();if(done)break;size+=value.length;chunks.push(value);}
  }catch{/* what was read says enough, or nothing */}
  finally{clearTimeout(late);await reader?.cancel().catch(()=>{});}
  // A longer answer is no plain refusal: cut, it is not JSON any more, and may repeat the request.
  return outOfCredit(response.status,size<=BODY?Buffer.concat(chunks).toString():'');
}
