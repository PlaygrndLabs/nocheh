import {mkdirSync,readFileSync} from 'node:fs';
import {Archive} from './checks.js';
import {bytesOf,replaceFile} from './durable.js';
import {Gateway,type Log} from './gateway.js';
import {isPersonId} from './ids.js';
import {BaileysLink} from './link.js';
import {ServedList} from './served.js';
import {doorServer} from './server.js';
import {Spool} from './spool.js';
import {Counter,MessageStore,People} from './store.js';
import type {TransportEvent} from './types.js';
import {UpdateMapper} from './updates.js';

/*
 * The nocheh-whatsapp service (ADR-0333): Nocheh's linked device on a spare WhatsApp number. It captures what WhatsApp
 * sends into the spool the app drains, and answers only when the app asks, through the routes in gateway.ts. A fatal
 * error leaves a content-free incident file and ends the process after a short while, so Compose starts it afresh, as
 * nocheh-telegram does.
 */

const DAY=86400000;
// Diagnostics read the failure from health for this long before the process exits and Compose restarts it.
const FATAL_EXIT_MS=15000;

/** One JSON line per event, codes and counts only: never message text, a phone number or a token. */
const log:Log=(event,fields={})=>{
  try {process.stdout.write(JSON.stringify({event,service:'whatsapp',...fields})+'\n');} catch {/* A lost line must not stop the door. */}
};

/** A value from the environment, or from the file NAME_FILE names (for secret managers). */
function secret(name:string):string {
  const file=process.env[`${name}_FILE`];
  return (process.env[name]??(file?readFileSync(file,'utf8'):'')).trim();
}
/** An on/off owner setting; a malformed one stops startup. */
function setting(name:string,fallback:boolean):boolean {
  const value=(process.env[name]??'').trim()||String(fallback);
  if(value!=='true'&&value!=='false')throw new Error(`invalid_${name.toLowerCase()}`);
  return value==='true';
}
/** The owner's "Keep delivery logs" days, as the Telegram door reads them: empty or 0 keeps every receipt. */
function retentionDays():number {
  const value=(process.env.NOCHEH_HERMES_JOURNAL_RETENTION_DAYS??'').trim()||'0';
  if(!/^\d{1,4}$/.test(value)||Number(value)>3650)throw new Error('invalid_journal_retention');
  return Number(value);
}
const errorType=(error:unknown)=>{const name=(error as Error)?.constructor?.name;return typeof name==='string'&&/^[A-Za-z_]{1,64}$/.test(name)?name:null;};
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

async function main():Promise<void> {
  const token=secret('SERVICE_TOKEN');
  if(token.length<24)throw new Error('service_token_missing');
  const enabled=setting('WHATSAPP_ENABLED',false),typing=setting('WHATSAPP_TYPING',true),reactions=setting('WHATSAPP_REACTIONS',true);
  const spoolRoot=process.env.NOCHEH_SPOOL_DIR||'/data/spool',state=process.env.NOCHEH_WHATSAPP_STATE||'/whatsapp-state';
  const archiveUrl=process.env.ARCHIVE_URL||'http://nocheh-app:8780',port=Number(process.env.PORT||'8791'),days=retentionDays();
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('invalid_port');
  mkdirSync(state,{recursive:true,mode:0o700});

  const store=new MessageStore(state),people=new People(state),counter=new Counter(state);
  const link=new BaileysLink({directory:state,enabled,store,log});
  const mapper=new UpdateMapper({transport:link,store,people,counter,directory:state});
  // The send records' account is the door's phone digits: chat-sends keys allow no colon.
  const spool=new Spool(spoolRoot,()=>mapper.bot()?.pn.slice(3)??null);
  const served=new ServedList({url:archiveUrl,token});
  const gateway=new Gateway({transport:link,store,mapper,spool,served,archive:new Archive({url:archiveUrl,token}),token,typing,reactions,log});
  const server=doorServer(()=>gateway,token,log);

  let failed=false,stopping=false;
  const fatal=(code:string,error?:unknown)=>{
    if(failed||stopping)return;
    failed=true;
    gateway.failure=code;
    const health=gateway.health();
    // Kept across the restart for Health; content-free, without even the door's own number.
    try {
      replaceFile(state,'whatsapp-incident.json',bytesOf({state:'failed',error_code:code,recorded_at:new Date().toISOString(),
        last_connected_at:health.last_connected_at??null,last_message_at:health.last_message_at??null}));
    } catch {/* Failed diagnostics must not prevent recovery. */}
    log('whatsapp_failed',{code,error_type:errorType(error),restart:true});
    // The link goes now: the replacement process would otherwise meet this one's connection, and WhatsApp ends both.
    void link.stop().catch(()=>{});
    setTimeout(()=>process.exit(1),FATAL_EXIT_MS);
  };
  process.on('uncaughtException',error=>fatal('whatsapp_adapter_failed',error));
  process.on('unhandledRejection',error=>fatal('whatsapp_adapter_failed',error));

  // What WhatsApp sends, captured in the order it came: each event's envelopes are in the spool before the next is read.
  let capture:Promise<void>=Promise.resolve();
  const handle=async(event:TransportEvent)=>{
    let envelopes;
    try {envelopes=await mapper.handle(event);}
    catch(error) {log('whatsapp_update_unmapped',{type:event.type,error_type:errorType(error)});return;}
    for(const envelope of envelopes) {
      // A full disk or a moment's error gets two more tries; then the update is logged lost, and capture goes on.
      for(let attempt=0;;attempt++) {
        try {spool.enqueue(envelope);break;}
        catch(error) {
          if(attempt>=2) {log('whatsapp_capture_failed',{kind:envelope.kind,error_type:errorType(error)});break;}
          await sleep(500*4**attempt);
        }
      }
    }
  };
  link.onEvent((event:TransportEvent)=>{capture=capture.then(()=>handle(event)).catch(()=>{});return capture;});

  // The owner's own number: always written as its phone id, even when WhatsApp gives only its private id.
  const pinOwner=async()=>{
    try {
      const owner=(await served.get(null,60)).ownerUser('whatsapp');
      if(isPersonId(owner)&&owner.startsWith('pn:'))people.pin(owner);
    } catch(error) {log('whatsapp_owner_unpinned',{error_type:errorType(error)});}
  };
  const daily=()=>{
    try {log('whatsapp_messages_pruned',{count:store.prune()});} catch(error) {log('whatsapp_prune_failed',{error_type:errorType(error)});}
    try {const count=spool.receipts.prune(days);if(count)log('whatsapp_receipts_pruned',{count});} catch(error) {log('whatsapp_prune_failed',{error_type:errorType(error)});}
  };
  // Finished receipts expire before the door reads them again.
  daily();
  await pinOwner();
  const timers=[setInterval(()=>void pinOwner(),60000),setInterval(daily,DAY)];

  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(port,'0.0.0.0',()=>resolve());});
  gateway.start();
  log('ready',{enabled,port});
  try {await link.start();}
  catch(error) {fatal('whatsapp_adapter_failed',error);}

  const stop=async(signal:string)=>{
    if(stopping)return;
    stopping=true;
    log('stopping',{signal});
    for(const timer of timers)clearInterval(timer);
    server.close();
    // Sends under way finish first, so each leaves a result rather than an ambiguous intent.
    await Promise.race([(async()=>{
      await gateway.stop().catch(()=>{});
      await link.stop().catch(()=>{});
      await capture;
    })(),sleep(50000)]);
    process.exit(failed?1:0);
  };
  process.on('SIGTERM',()=>void stop('SIGTERM'));
  process.on('SIGINT',()=>void stop('SIGINT'));
}

main().catch(error=>{
  log('whatsapp_start_failed',{code:error instanceof Error&&/^[a-z_]{1,64}$/.test(error.message)?error.message:null,error_type:errorType(error)});
  process.exit(1);
});
