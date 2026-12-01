/*
 * Links Nocheh's WhatsApp door from the command line, inside its container:
 *   node dist/src/whatsapp/pair.js status | pair <phone digits> | unlink
 * It asks the running door on 127.0.0.1 and prints its answer as one JSON line: the pairing code to type on the spare
 * phone (WhatsApp › Linked devices › Link with phone number) and when it stops working. The exit code is 0 when the door
 * answered, 1 otherwise.
 */

const [action,phone,...rest]=process.argv.slice(2);
const out=(value:unknown,code:number)=>{process.stdout.write(JSON.stringify(value)+'\n');process.exit(code);};

async function run():Promise<void> {
  const body=action==='status'||action==='unlink'?{action}:action==='pair'&&phone&&/^\d{7,15}$/.test(phone)?{action,phone}:null;
  if(!body||rest.length||action!=='pair'&&phone!==undefined)return out({error:'usage',usage:'status | pair <phone digits, 7-15> | unlink'},1);
  const token=(process.env.SERVICE_TOKEN??'').trim(),port=process.env.PORT||'8791';
  if(!token)return out({error:'service_token_missing'},1);
  let response:Response;
  try {
    response=await fetch(`http://127.0.0.1:${port}/internal/whatsapp/link`,{method:'POST',body:JSON.stringify(body),
      headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},signal:AbortSignal.timeout(60000)});
  } catch {return out({error:'whatsapp_door_unreachable'},1);}
  let answer:unknown;
  try {answer=await response.json();} catch {answer={error:'whatsapp_answer_invalid'};}
  out(answer,response.ok?0:1);
}

void run();
