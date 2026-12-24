import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import type pg from 'pg';
import {agentLogin,boundReader,currentReader,assertAudience,type AgentLogin,type Reader} from '../access.js';
import {digest} from '../archive.js';
import {HttpError,json,readJson,object,writePart} from '../http.js';
import {manifest,fingerprint,type Effect,type Decision} from './contract.js';
import {evaluate,recordEffect} from './store.js';
import {ownerSecurityRoute} from './owner-api.js';
import {anthropicPayload,providerPayload} from './provider-request.js';
import {NO_CREDIT,refusedForCredit} from './out-of-credit.js';
import type {SourceReference} from '../stores/archive.js';
import type {OperationReference} from '../stores/operations.js';
import {JobBoxRepository,boxTokenSet,boxTokenValid} from '../stores/job-box.js';
import {MACHINE_BODY,MachineRepository,machineErrors} from '../stores/machines.js';
import {RuntimeTurnRepository} from '../stores/turns.js';
import {assertKeyRoute} from '../stores/key-routes.js';
import {assertMachineRunRoute} from '../stores/machine-reads.js';
import {afterPending,jobRun} from '../stores/guards.js';
import {elapsed,timedBody,type ModelTimings} from './timing.js';
import {actionErrors,askErrors,jobErrors,taskErrors} from '../mcp/tools.js';
import {loopback,selfBase,serveMcp} from '../mcp/server.js';
import {longFetch} from '../long-fetch.js';
import {relayRoutes} from './relay-routes.js';

export interface TurnBinding {
  event_id:string;scope:string;profile:string;logical_profile:string;owner:boolean;
  guard_epoch:number;revision?:number|undefined;generation?:string;job?:string;reference?:SourceReference|OperationReference;
}
export interface BrokerStorage {
  binding(principal:Reader):Promise<TurnBinding>;
  assertAudience(principal:Reader):Promise<unknown>;
  turnFile(principal:Reader,hash:string):Promise<string>;
  /** An answer reader's read set from its record (ADR-0249); a reader without an answer comes back as it is. */
  bindReads?(principal:Reader):Promise<Reader>;
  /** A pass's one-time key is open (ADR-0305). A broker without storage (unit tests only) checks no key. */
  assertKey?(principal:Reader):Promise<void>;
  /** What a run of a job on the owner's machine may read, from its job's row (machine jobs' reads, ADR-0306); any other
   * reader comes back as it is. */
  bindMachine?(principal:Reader):Promise<Reader>;
}
/** `agentKey` is the agent login (ADR-0295): the broker calls Hermes with it and takes it on POST /v1/guard alone; without it
 * no agent login is accepted and no transport call is sent. */
export interface BrokerOptions {pool:pg.Pool; token:string; agentKey?:string; archive:string; prepare:(principal:Reader|AgentLogin,input:unknown)=>Promise<any>; hermes:string; model:string; backupModel?:string; fetch?:typeof fetch;storage?:BrokerStorage;assertActive?:()=>void;assertReady?:()=>Promise<void>;health?:()=>Promise<unknown>;}
/** Why Nocheh did not save a schedule a turn set (ADR-0290), or saves it only paused (ADR-0294); any other refusal stays opaque. */
export const scheduleErrors=new Set(['schedule_turn_required','schedule_turn_not_allowed','schedule_limit_reached','schedule_cron_unsupported',
  'invalid_schedule_definition','invalid_schedule_prompt','invalid_schedule_preference','profile_scope_denied','schedule_sequence_conflict',
  'schedule_execution_version_conflict','schedule_start_needed']);
/** A fixed label for preparation-only guard requests; nothing is sent there. */
const PREPARATION_DESTINATION='https://preparation.nocheh.invalid';
export function scopedRoute(method:string,path:string):boolean {return relayRoutes.some(([m,re])=>method===m&&re.test(path));}
/** The installation rehearsal's fixture provider; accepted only when the fixture flag is set. */
export const FIXTURE_PROVIDER_URL='http://model-fixture:8317/v1';
/** The reply provider chosen in Settings › Models. Only HTTPS, except the rehearsal fixture. */
export function configuredReplyUrl(value=process.env.NOCHEH_REPLY_ROUTE_URL,fixture=process.env.NOCHEH_INSTALLATION_FIXTURE==='1'):string|undefined {
  if(!value)return undefined;
  if(fixture&&value.replace(/\/+$/,'')===FIXTURE_PROVIDER_URL)return FIXTURE_PROVIDER_URL;
  try{const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)return undefined;}catch{return undefined;}
  return value.replace(/\/+$/,'');
}
/** Anthropic in Settings › Models. Its OpenAI-compatible API has no prompt caching, so
 * Hermes reaches its Messages API through this route instead. */
export const ANTHROPIC_URL='https://api.anthropic.com/v1';
export const ANTHROPIC_MESSAGES='/anthropic/v1/messages';
const ANTHROPIC_VERSION='2023-06-01';
/** Hermes's beta headers. Others are dropped; the payload policy refuses what they would enable. */
const ANTHROPIC_BETAS=new Set(['interleaved-thinking-2025-05-14','fine-grained-tool-streaming-2025-05-14']);
export function providerTarget(transport:Record<string,unknown>,path:string,configured=configuredReplyUrl()):string {
  if(!configured)throw new HttpError(503,'provider_not_configured');
  // Only the one provider the owner configured for replies, never an address Hermes invents.
  if(transport.base_url===configured&&transport.api_mode==='chat_completions'&&path==='/v1/chat/completions')return configured+'/chat/completions';
  if(transport.base_url===configured&&configured===ANTHROPIC_URL&&path===ANTHROPIC_MESSAGES)return configured+'/messages';
  throw new HttpError(403,'provider_route_denied');
}
/** Hermes sends Anthropic's key header; on this route it carries the turn's scoped credential. */
export function anthropicCredential(req:IncomingMessage,path:string):void {
  const key=req.headers['x-api-key'];
  if(path!==ANTHROPIC_MESSAGES||key===undefined)return;
  if(typeof key!=='string'||req.headers.authorization!==undefined)throw new HttpError(401,'unauthorized');
  req.headers.authorization='Bearer '+key;delete req.headers['x-api-key'];
}
export function anthropicHeaders(key:string,betas:string|string[]|undefined):Record<string,string> {
  const kept=String(betas??'').split(',').map(beta=>beta.trim()).filter(beta=>ANTHROPIC_BETAS.has(beta));
  return {'content-type':'application/json','x-api-key':key,'anthropic-version':ANTHROPIC_VERSION,'user-agent':'Nocheh',
    ...(kept.length?{'anthropic-beta':[...new Set(kept)].join(',')}:{})};
}
export async function turnBinding(pool:pg.Pool,principal:Reader):Promise<TurnBinding> {
  if(principal.admin||!principal.turnEvent||!principal.space||principal.guard_epoch===undefined)throw new HttpError(403,'scoped_turn_required');
  await assertAudience(pool,principal);
  const event=(await pool.query<{scope:string;payload:Buffer;channel:string;managed:boolean}>('SELECT scope,payload,channel,EXISTS(SELECT 1 FROM managed_runs WHERE event_id=events.id) AS managed FROM events WHERE id=$1',[principal.turnEvent])).rows[0];
  if(!event||(principal.scope!==null&&principal.scope!==event.scope))throw new HttpError(403,'turn_source_denied');
  const profile='nocheh-'+digest(principal.space+':policy:'+(principal.scope===null?0:principal.revision)+':guard:'+principal.guard_epoch).slice(0,24);
  const payload=object(JSON.parse(event.payload.toString()));
  const logicalProfile=event.managed&&typeof payload.profile==='string'?payload.profile:
    'nocheh-'+digest(principal.scope===null?event.scope:principal.space+':policy:'+principal.revision).slice(0,24);
  return {event_id:principal.turnEvent,scope:event.scope,profile,logical_profile:logicalProfile,owner:principal.scope===null,
    guard_epoch:principal.guard_epoch,revision:principal.revision,
    ...(event.managed&&event.channel==='scheduler'&&typeof payload.job_id==='string'?{job:payload.job_id}:{})};
}
/** A provider refused a model call. The broker answers with its own status, and passes on only the provider's HTTP status,
 * never its message, so the owner's notice can say what went wrong, such as overloaded (529). An account out of credit has
 * a code of its own, since a provider may say it with any status (ADR-0485). */
export class ProviderFailure extends HttpError {
  constructor(readonly providerStatus:number,noCredit=false){
    super([401,403,429].includes(providerStatus)?providerStatus:503,noCredit?NO_CREDIT:'provider_request_failed');}
}
export {jobErrors};
/** What a proposal may be told: the owner turned this tool off for the chat, the member who asked may not use web pages
 * and outside tools (ADR-0260), or a machine job's card named no such Notion page (machine jobs' reads). */
/** What an effect's log rows name of the key that asked (ADR-0306): its agent, person and key id, never the pass itself. */
const keyOf=(principal:Reader):Pick<Effect,'agent'|'person'|'key'>=>({...(principal.agent?{agent:principal.agent}:{}),
  ...(principal.person?{person:principal.person}:{}),...(principal.jti?{key:principal.jti}:{})});
const proposeErrors=new Set(['tool_disabled_by_owner','tool_not_permitted','notion_page_not_on_card','machine_job_reads_card_only']);
/** What a machine command may be told, as services/hermes/machine_box.py names it: a refusal or a failure on the machine's side. */
export {machineErrors};
/** The error code in a refused archive answer, read within a small bound; null when there is none. */
async function refusalCode(response:Response,max=4096):Promise<string|null> {return (await refusalBody(response,max))?.code??null;}
/** A refusal's code and, for task_project_required (D14), the lists it names: each a project id and a name, nothing else,
 * and whether there are more. */
async function refusalBody(response:Response,max=4096):Promise<{code:string|null;projects?:{id:string;name:string}[];more?:true}|null> {
  const chunks=[];let size=0;
  try {
    if(response.body)for await(const part of response.body){size+=part.length;if(size>max)return null;chunks.push(Buffer.from(part));}
    const body=object(JSON.parse(Buffer.concat(chunks).toString())),code=typeof body.error==='string'?body.error:null;
    const projects=code==='task_project_required'&&Array.isArray(body.projects)&&body.projects.length<=50&&body.projects.every(item=>item&&typeof item==='object'&&
      typeof item.id==='string'&&/^[a-f0-9]{64}$/.test(item.id)&&typeof item.name==='string'&&item.name.length<=200)?
      (body.projects as {id:string;name:string}[]).map(item=>({id:item.id,name:item.name})):undefined;
    return {code,...(projects?{projects,...(body.more===true?{more:true as const}:{})}:{})};
  }catch{return null;}
}
/** How much of a task refusal is read: 50 project entries with names of 200 UTF-16 units, each escaped as \uXXXX. */
const TASK_REFUSAL_BYTES=128*1024;
/** A refusal that names what to ask instead (TaskProjectRequired's lists, D14). */
class DetailedRefusal extends HttpError {constructor(status:number,code:string,readonly details:Record<string,unknown>){super(status,code);}}
async function boundedJson(response:Response,max=2*1024*1024):Promise<unknown> {
  if(!response.ok){await response.body?.cancel();throw new HttpError(response.status>=400&&response.status<500?response.status:503,'security_upstream_unavailable');}
  const chunks=[];let size=0;
  if(response.body)for await(const part of response.body){size+=part.length;if(size>max)throw new HttpError(413,'security_response_limit');chunks.push(Buffer.from(part));}
  try{return JSON.parse(Buffer.concat(chunks).toString());}catch{throw new HttpError(503,'invalid_security_upstream');}
}
/** The month the monthly spending limit was reached (ADR-0298), read at most every 15 seconds; null when nothing is paused. */
export function spendingPause(pool:pg.Pool,now=()=>Date.now()):()=>Promise<boolean> {
  let read=0,month:string|null=null;
  return async()=>{
    if(now()-read>15_000){
      try{month=(await pool.query<{month:string}>('SELECT month FROM spending_pause WHERE singleton')).rows[0]?.month??null;read=now();}
      // A store that cannot answer keeps the last answer; the next call asks again.
      catch{}
    }
    return month!==null&&month===new Date(now()).toISOString().slice(0,7);
  };
}
export function brokerServer(options:BrokerOptions) {
  const call=options.fetch??fetch;
  // A long-term recall may wait on the archive for up to ten minutes, longer than Node's own fetch waits.
  const relayCall=options.fetch??longFetch;
  // Sealed job boxes follow Nocheh's own rows, so without storage no turn gets one.
  const box=options.storage instanceof RuntimeTurnRepository?new JobBoxRepository(options.storage.access):null;
  // So do machine jobs (ADR-0231). This service holds no machine token: storage refuses each command without one.
  const machines=options.storage instanceof RuntimeTurnRepository?new MachineRepository(options.storage.access):null;
  // Hermes takes the agent login, never the master key (ADR-0295); without one nothing is sent.
  const hermesLogin=()=>{if(!options.agentKey)throw new HttpError(503,'agent_key_unconfigured');return 'Bearer '+options.agentKey;};
  // A job's run goes on across reaction and learning epochs; each of its checks waits out a publication still pending (ADR-0208).
  // So do a notes review's, which a publication of its own epoch would otherwise stop after it wrote a note (ADR-0387).
  const waits=(principal:Reader)=>jobRun(principal)||principal.purpose==='memory-review';
  const paused=spendingPause(options.pool);
  const assertCurrent=(principal:Reader)=>afterPending(waits(principal),async()=>options.storage?options.storage.assertAudience(principal):assertAudience(options.pool,principal));
  return createServer((req,res)=>{void handle(req,res).catch(error=>{
    if(res.headersSent){res.destroy();return;}
    // An account out of credit, met by the call itself or by its secret check, is always a 402: Hermes then stops at once or
    // takes the backup model, where after a 503 it asks for minutes, longer than a notes review may run (ADR-0485).
    json(res,error instanceof HttpError?error.code===NO_CREDIT?402:error.status:503,{error:error instanceof HttpError?error.code:'security_service_unavailable',
      ...(error instanceof DetailedRefusal?error.details:{}),
      ...(error instanceof ProviderFailure&&Number.isInteger(error.providerStatus)&&error.providerStatus>=100&&error.providerStatus<=599?{provider_status:error.providerStatus}:{})});
  });});
  async function handle(req:IncomingMessage,res:ServerResponse) {
    const url=new URL(req.url??'/','http://security'),path=url.pathname;
    if(req.method==='GET'&&path==='/health'){if(options.health)await options.health();else await options.pool.query('SELECT 1');return json(res,200,{ok:true,service:'security',plugin:manifest.id,api_version:1});}
    options.assertActive?.();
    anthropicCredential(req,path);
    // The launcher's sweep: the boxes that may exist now. Only the box token reaches it.
    if(req.method==='GET'&&path==='/v1/box/live') {
      const authorization=req.headers.authorization??'';
      if(!box||!authorization.startsWith('Bearer ')||!boxTokenValid(authorization.slice(7)))throw new HttpError(403,'box_token_required');
      await options.assertReady?.();return json(res,200,await box.live());
    }
    // The agent's own model calls without a pass get the system guard, and nothing else here (ADR-0295).
    const login=agentLogin(req,options.agentKey);
    if(login){
      if(req.method!=='POST'||path!=='/v1/guard'||url.search)throw new HttpError(403,'agent_route_not_allowed');
      await options.assertReady?.();return json(res,200,await options.prepare(login,await readJson(req,1024*1024)));
    }
    // A bound reader (an answer, a member's private chat, the owner's ask about a member) is bound to its record on every
    // call, or refused without one, and reaches its read routes only (ADR-0249, ADR-0262). A pass for a topic the app
    // recorded a moment ago is read once this service's chat directory has looked again (ADR-0252).
    const parsed=await currentReader(req,options.token),bound=boundReader(parsed);
    // Every pass is a one-time key, open until its reply is delivered or its run ends (ADR-0305): checked before anything
    // else is done for it, and again with every audience check below.
    if(!parsed.admin)await options.storage?.assertKey?.(parsed);
    if(bound!==null&&!options.storage?.bindReads)throw new HttpError(409,bound==='answer'?'private_answer_closed':'member_chat_closed');
    const principal=bound!==null?await options.storage!.bindReads!(parsed):parsed,job=waits(principal);
    // Each key reaches only its kind's routes; a bound reader keeps its read-only codes (ADR-0249, ADR-0305).
    assertKeyRoute(principal,req.method,path);
    await afterPending(job,async()=>options.assertReady?.());
    // Nocheh's data tools: each call comes back to this broker's own routes with the turn's pass, so it meets every check below (ADR-0233).
    // A machine job's run is offered and runs only its card's tools, as storage would (ADR-0306).
    if(path==='/mcp')return serveMcp(req,res,{principal:!principal.admin&&options.storage?.bindMachine?await options.storage.bindMachine(principal):principal,
      call:loopback(selfBase(req),req.headers.authorization!),isolated:true});
    // The box's chat copy also needs the launcher's box token, and is never read with an owner credential.
    const copy=path==='/v1/box/chat'&&req.method==='GET';
    if(copy&&(principal.admin||!box||!boxTokenValid(req.headers['x-nocheh-box-token'])))throw new HttpError(403,'job_box_not_allowed');
    // Only the job's own chat and period, from its row: the page cursor is the one key it takes.
    if(copy&&[...url.searchParams.keys()].some(key=>key!=='cursor'))throw new HttpError(400,'invalid_box_request');
    // The system guard is the agent login's alone; the master key has no caller here.
    if(principal.admin&&path==='/v1/guard')throw new HttpError(403,'agent_login_required');
    if(path!=='/v1/security/binding'&&await ownerSecurityRoute(options.pool,principal,req,res,url,{separated:!!options.storage}))return;
    const binding=await afterPending(job,()=>options.storage?options.storage.binding(principal):turnBinding(options.pool,principal));
    const credential=req.headers.authorization!;
    // A cold Honcho recall includes multiple guarded provider calls. Keep other
    // broker operations on their shorter deadline; cancellation still aborts both.
    // A machine command runs for up to 15 minutes; its own time limit ends it on the machine before that.
    const exec=req.method==='POST'&&path==='/v1/machines/exec';
    const timeout=req.method==='POST'&&path==='/v1/memory/longterm/recall'?600000:exec?900000:120000;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
    const closed=()=>{if(!res.writableEnded)controller.abort();};res.on('close',closed);
    let trace:{effect:Effect;decision:Decision;started:boolean;closed:boolean}|undefined;
    const timings:ModelTimings={};
    const authorizeEffect=async(kind:Effect['kind'],value:unknown)=>{
      const effect:Effect={id:randomUUID(),kind,scope:binding.scope,profile:binding.logical_profile,fingerprint:fingerprint(value),...(binding.job?{job:binding.job}:{}),...keyOf(principal)};
      const decision=await evaluate(options.pool,effect);
      trace={effect,decision,started:false,closed:false};
      await recordEffect(options.pool,effect,'proposed',decision,binding.reference??binding.event_id);
      await recordEffect(options.pool,effect,decision.outcome==='allow'?'allowed':'blocked',decision,binding.reference??binding.event_id);
      if(decision.outcome!=='allow'){trace.closed=true;throw new HttpError(403,'security_policy_denied');}
      return trace;
    };
    try {
      const rpc=async(base:string,route:string,body:unknown,authorization=credential)=>boundedJson(await call(base+route,{method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:controller.signal}));
      if(path==='/v1/security/binding'&&req.method==='GET') {
        const transport=object(await rpc(options.hermes,'/internal/security/transport',{metadata:true},hermesLogin()));
        if(!Number.isSafeInteger(transport.model_context_length)||Number(transport.model_context_length)<1)throw new HttpError(503,'model_context_metadata_required');
        // Without the box token the launcher can fill no box, so no step gets one.
        // A member's own live turn in their private chat, with Personal assistant on: the launcher mounts that chat's
        // schedule store, as for the owner's own reply (members' schedules). Storage still checks each turn's tool.
        const memberSchedules=boundReader(principal)==='member'&&!binding.job&&!binding.owner&&principal.scope!==null&&principal.memberChat===principal.scope&&
          !!(await options.pool.query(`SELECT 1 FROM chats c JOIN chat_accounts a ON a.id=c.account_id JOIN members m ON m.id=a.member_id
            WHERE c.id=$1 AND c.kind='private' AND m.id=$2 AND m.state='active' AND m.private_chat AND m.assistant`,[principal.scope,principal.member])).rowCount;
        return json(res,200,{...binding,box:box&&boxTokenSet()?await box.binding(binding):null,machine:machines?await machines.binding(binding):null,
          model:options.model,...(options.backupModel?{backup_model:options.backupModel}:{}),model_context_length:transport.model_context_length,plugin:manifest,...(memberSchedules?{member_schedules:true}:{})});
      }
      if(path==='/v1/guard'&&req.method==='POST') {
        const body=object(await readJson(req,1024*1024));
        // Preparation is separate from permission to transmit. Destination is not forwarded.
        return json(res,200,await afterPending(job,()=>options.prepare(principal,{destination:PREPARATION_DESTINATION,payload:body.payload})));
      }
      let relay=path;
      const file=path.match(/^\/v1\/turn-files\/([a-f0-9]{64})$/);
      if(file&&req.method==='GET') {
        const artifact=options.storage?await options.storage.turnFile(principal,file[1]!):
          (await options.pool.query<{id:string}>('SELECT id FROM artifacts WHERE event_id=$1 AND file_hash=$2 AND state=\'ready\' LIMIT 1',[principal.turnEvent,file[1]])).rows[0]?.id;
        if(!artifact)throw new HttpError(404,'turn_file_not_found');
        relay='/v1/artifacts/'+artifact+'/bytes';
      }
      if(copy&&!await box!.binding(binding))throw new HttpError(403,'job_box_not_allowed');
      if(copy||scopedRoute(req.method??'',relay)) {
        // A machine job's run reaches only its card's routes here too, so a route storage would refuse is neither relayed
        // nor logged (ADR-0306).
        if(!principal.admin&&options.storage?.bindMachine)assertMachineRunRoute(await options.storage.bindMachine(principal),req.method,relay);
        // Only the box route reads whole texts; no other read can ask for them.
        if(!copy&&url.searchParams.has('full'))url.searchParams.delete('full');
        // The owner's ask about a member (step 4b) is the owner's live private turn's too, read as the owner's memory.
        const tasks=/^\/v1\/owner\/tasks(?:\/|$)/.test(relay),ask=relay==='/v1/member-asks';
        const knowledge=relay.startsWith('/v1/knowledge/')||relay.startsWith('/v1/owner/')||ask;
        const scheduling=relay==='/v1/schedules/turn/definition';
        // Fixed scoped routes keep runtime tools away from owner credentials.
        // Storage independently verifies a current live owner-private turn.
        // A job's run reads the owner's views and task lists only in the owner's private chat; storage lets only a schedule's
        // running run there through, such as a morning brief, and refuses every other job (ADR-0266).
        const ownerRead=req.method==='GET'&&binding.owner&&principal.scope===null&&relay.startsWith('/v1/owner/');
        if(knowledge&&!tasks&&(!binding.owner||(binding.job&&!ownerRead)||principal.scope!==null||(principal.purpose??'assistant')!=='assistant'))throw new HttpError(403,'owner_private_turn_required');
        // A task list is also a project's, in that project's chat (ADR-0164, ADR-0243): a live turn, the owner's private one or a
        // group's, never a review. Storage checks which list and shows a project's chat only its board view.
        // A schedule's run in a member's own chat reads that member's task lists the same way, which storage checks.
        const memberRead=req.method==='GET'&&tasks&&!binding.owner&&principal.scope!==null&&boundReader(principal)==='member';
        if(tasks&&((binding.job&&!ownerRead&&!memberRead)||binding.owner!==(principal.scope===null)||(principal.purpose??'assistant')!=='assistant'))throw new HttpError(403,'task_turn_required');
        const input=req.method==='POST'?await readJson(req,exec?MACHINE_BODY:1024*1024):undefined,body=input===undefined?undefined:JSON.stringify(input);
        // A job asks for the box only where one can be filled: refused now, not failed at every step.
        if(relay==='/v1/jobs/start'&&(input as {box?:unknown}|null)?.box===true&&!boxTokenSet())throw new HttpError(409,'job_box_not_allowed');
        // Context preparation and proposals have their own enforcement. Read policies
        // apply to retrieval; native memory remains writable within the owned profile.
        // A machine command is approved by its job's card and logged by storage in machine_commands.
        if(relay!=='/v1/context/prepare'&&!['/v1/tools/propose','/v1/action-requests','/v1/knowledge/proposals','/v1/jobs/start','/v1/jobs/stop','/v1/machines/exec'].includes(relay))await authorizeEffect(req.method==='POST'&&relay.startsWith('/v1/owner/tasks')?'memory.write':relay.includes('/memory/')||knowledge?'memory.read':'archive.read',{relay,query:url.search});
        const response=await relayCall(options.archive+relay+url.search,{method:req.method!,headers:{authorization:credential,'content-type':'application/json'},...(body===undefined?{}:{body}),redirect:'error',signal:controller.signal});
        if(!response.ok) {
          // A job request is told what to correct, such as a member's daily limit or a box it may not have; a machine command
          // why it did not run, also when the machine could not be reached; a proposal, that the owner turned its tool off here;
          // a message request, that its chat is not one Nocheh serves; a task change, why a reminder time was not saved; a
          // schedule set by asking, why Nocheh did not save it.
          const codes=relay.startsWith('/v1/jobs/')&&response.status<500?jobErrors:exec?machineErrors:relay==='/v1/tools/propose'&&response.status<500?proposeErrors:
            relay==='/v1/action-requests'&&response.status<500?actionErrors:tasks&&response.status<500?taskErrors:ask&&response.status<500?askErrors:
            scheduling&&response.status<500?scheduleErrors:null;
          // A task refusal may name up to 50 projects (D14): read within a bound that fits 50 names of 200 characters, each
          // escaped in JSON at worst.
          const refused=codes&&response.status>=400?await refusalBody(response,tasks?TASK_REFUSAL_BYTES:4096):(await response.body?.cancel(),null),code=refused?.code??null;
          // A member's private chat that did not name a project hears which lists it may choose (D14).
          if(tasks&&code==='task_project_required'&&refused?.projects)
            throw new DetailedRefusal(response.status,code,{projects:refused.projects,...(refused.more?{more:true}:{})});
          throw new HttpError(response.status,code&&codes!.has(code)?code:'scoped_archive_unavailable');
        }
        // A box page holds at most 600,000 characters of message texts, which stays well within 8 MiB.
        // A machine command's frames, headers included, are capped at 8 MiB by nocheh-machines; its notes, storage's keepalives
        // and its exit code add a few hundred bytes.
        await stream(response,principal,res,file?26*1024*1024:exec?8*1024*1024+64*1024:8*1024*1024);
        if(trace){await recordEffect(options.pool,trace.effect,'completed',trace.decision,binding.reference??binding.event_id);trace.closed=true;}return;
      }
      const anthropic=path===ANTHROPIC_MESSAGES;
      if(req.method!=='POST'||(path!=='/v1/chat/completions'&&!anthropic)||url.search)throw new HttpError(403,'security_route_denied');
      // Nothing is guarded or recorded for a model call that has no provider to go to.
      if(!configuredReplyUrl())throw new HttpError(503,'provider_not_configured');
      const input=await readJson(req,1024*1024);let payload:Record<string,unknown>;
      try {
        payload=anthropic?anthropicPayload(input):providerPayload(input);
        // The backup reply model is admitted too: Hermes switches to it only when the reply model cannot answer.
        if(payload.model!==options.model&&!(options.backupModel&&payload.model===options.backupModel))throw new HttpError(403,'model_configuration_mismatch');
      }catch(error){
        if(error instanceof HttpError){
          const effect:Effect={id:randomUUID(),kind:'model.request',scope:binding.scope,profile:binding.logical_profile,fingerprint:fingerprint(input),...(binding.job?{job:binding.job}:{}),...keyOf(principal)};
          const current=await evaluate(options.pool,effect);
          const decision:Decision={outcome:'deny',origin:'mandatory',revision:current.revision,rule:error.code};
          await recordEffect(options.pool,effect,'proposed',decision,binding.reference??binding.event_id);
          await recordEffect(options.pool,effect,'blocked',decision,binding.reference??binding.event_id);
        }
        throw error;
      }
      // At the monthly spending limit only the owner's own private chat reaches a model; schedules, background work,
      // members and groups wait for next month or a higher limit (ADR-0298). 402 reads as out of credit, so Hermes stops at once.
      if((!binding.owner||binding.job)&&await paused())throw new HttpError(402,'monthly_spend_limit');
      const attempt=await authorizeEffect('model.request',payload);
      const prepareStarted=performance.now();
      const transport=object(await rpc(options.hermes,'/internal/security/transport',{},hermesLogin()));
      const destination=providerTarget(transport,path);
      const prepared=object(await afterPending(job,()=>options.prepare(principal,{destination,payload})));
      if(prepared.guarded!==true||!prepared.payload)throw new HttpError(503,'required_guard_unavailable');
      // Every attempt, including SDK retries, repeats current audience enforcement.
      await assertCurrent(principal);
      const current=await evaluate(options.pool,attempt.effect);
      if(current.outcome!=='allow'||current.revision!==attempt.decision.revision)throw new HttpError(409,'security_policy_changed');
      // A background job's requests count against its byte backstop, which holds without the step's own report: the
      // bytes add up in one statement, and once they pass the budget no further call goes out (ADR-0206). The refusal is
      // a 409, which Hermes takes as final and never as a rejected key or a limit to retry or rotate past.
      const sent=JSON.stringify(prepared.payload);
      if(options.storage&&binding.job) {
        const job=(await options.pool.query<{model_bytes:string;byte_budget:string|null}>('UPDATE background_jobs SET model_bytes=model_bytes+$2 WHERE id=$1 RETURNING model_bytes,byte_budget',
          [binding.job,Buffer.byteLength(sent)])).rows[0];
        if(job&&job.byte_budget!==null&&Number(job.model_bytes)>Number(job.byte_budget))throw new HttpError(409,'job_cost_limit');
      }
      timings.broker_prepare_ms=elapsed(prepareStarted);
      // A gateway's bot check can refuse a client without a name, as it refused Honcho's model calls.
      const headers:Record<string,string>=anthropic?anthropicHeaders(String(transport.api_key),req.headers['anthropic-beta']):
        {'content-type':'application/json',authorization:'Bearer '+String(transport.api_key),'user-agent':'Nocheh'};
      for(const [key,value] of Object.entries(object(transport.headers??{})))if(key.toLowerCase()==='user-agent'&&typeof value==='string')headers['user-agent']=value;
      await recordEffect(options.pool,attempt.effect,'started',attempt.decision,binding.reference??binding.event_id);attempt.started=true;
      const providerStarted=performance.now();let response:Response;
      try{response=await call(destination,{method:'POST',headers,body:sent,redirect:'error',signal:controller.signal});}
      finally{timings.provider_headers_ms=elapsed(providerStarted);}
      if(!response.ok){const noCredit=await refusedForCredit(response);await recordEffect(options.pool,attempt.effect,'failed',attempt.decision,binding.reference??binding.event_id,undefined,timings);attempt.closed=true;throw new ProviderFailure(response.status,noCredit);}
      await stream(response,principal,res,8*1024*1024,timings);
      await recordEffect(options.pool,attempt.effect,'completed',attempt.decision,binding.reference??binding.event_id,undefined,timings);attempt.closed=true;
    }catch(error){if(trace&&!trace.closed)await recordEffect(options.pool,trace.effect,trace.started?'ambiguous':'failed',trace.decision,binding.reference??binding.event_id,undefined,timings);throw error;}
    finally{clearTimeout(timer);res.off('close',closed);controller.abort();}
  }
  async function stream(response:Response,principal:Reader,res:ServerResponse,max:number,timings?:ModelTimings) {
    await assertCurrent(principal);
    res.writeHead(200,{'content-type':response.headers.get('content-type')??'application/octet-stream','cache-control':'no-store'});
    let size=0;
    if(timings)timings.downstream_ms=0;
    if(response.body)for await(const part of timings?timedBody(response.body,timings):response.body) {
      const localStarted=performance.now();
      try {
        size+=part.length;if(size>max)throw new HttpError(413,'security_response_limit');
        await assertCurrent(principal);
        if(!await writePart(res,part))throw new Error('closed');
      }finally{if(timings)timings.downstream_ms!+=elapsed(localStarted);}
    }
    res.end();
  }
}
