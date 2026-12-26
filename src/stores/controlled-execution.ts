import type pg from 'pg';
import {canonical,digest} from '../archive.js';
import {HttpError,object,string} from '../http.js';
import {activeAgent} from '../agent/agents.js';
import {evaluate,recordEffect} from '../security/store.js';
import type {Decision} from '../security/contract.js';
import {enterFamily,leaveFamily,releaseOperation} from '../workflows/store.js';
import {hostActionAuthority} from '../workflows/host-tools.js';
import {covers,type ControlledActionRepository} from './controlled-actions.js';
import {notionRunRefusal} from './notion.js';
import {githubRunRefusal} from './github-lookups.js';
import {gmailRunRefusal} from './gmail-lookups.js';
import {sheetsRunRefusal} from './sheets.js';
import {chatToolAllowed} from './chat-tools.js';
import {ownerChat,ownerIds} from '../assistant-policy.js';
import {freshMembers} from '../members.js';
import {actionPlace,vaultValues} from '../vault.js';
import {currentChats} from './chats.js';

const protocol='controlled-execution-v2';
const operation=(id:string)=>'controlled-result:'+id;
// A page read that ends unclear closes itself: a read changes nothing, so it never waits for the owner (ADR-0218).
const readCloses="resolution=CASE WHEN kind='browser' THEN coalesce(resolution,'read_closed') ELSE resolution END,resolved_at=CASE WHEN kind='browser' THEN coalesce(resolved_at,now()) ELSE resolved_at END";
const input=(value:unknown):Record<string,unknown>&{id:string;actor:string}=>{
  const body=object(value),id=string(body.id,64),actor=string(body.actor,128);
  if(!/^[a-f0-9]{64}$/.test(id)||!/^wf-[a-f0-9]{64}$/.test(actor))throw new HttpError(400,'invalid_action_identity');
  return {...body,id,actor};
};

/** One durable claim, one start, immutable derived receipt, then control completion. */
export class ControlledExecutionRepository {
  /** Called once an action reaches an end state; best effort and never awaited, so it cannot delay or fail a receipt. */
  settled:(id:string)=>Promise<void>=async()=>{};
  constructor(readonly actions:ControlledActionRepository){}
  get pool(){return this.actions.control;}
  private closed(id:string){void this.settled(id).catch(()=>{});}
  private async lease(db:pg.PoolClient,b:any) {
    // Hold the orchestration lease and owner revision until domain admission commits.
    const row=(await db.query(`SELECT w.owner_epoch FROM workflow_registry w JOIN workflow_owners o USING(family)
      WHERE w.id=$1 AND w.family='tools' AND w.job_id=$2 AND w.lease_token=$3 AND w.lease_until>now()
      AND w.state='running' AND o.owner='inngest' AND o.epoch=w.owner_epoch FOR SHARE OF w,o`,[b.workflow_id,b.id,b.workflow_token])).rows[0];
    if(!row||b.actor!=='wf-'+b.workflow_id)throw new HttpError(409,'workflow_lease_closed');
    return row.owner_epoch as number;
  }
  private async blocked(db:pg.PoolClient,row:any,reason:string,policyDecision?:Decision) {
    const decision=policyDecision??{...await evaluate(db,this.actions.effect(row)),outcome:'deny' as const,origin:'mandatory' as const,rule:reason};
    await recordEffect(db,this.actions.effect(row),'blocked',decision,row.source_reference);
    await db.query("UPDATE controlled_actions SET state='rejected',security_decision=$2,error_code=$3,revision=revision+1,updated_at=now() WHERE id=$1",[row.id,decision,reason]);
    return {claimed:false,blocked:row.id,reason};
  }
  /** Recover only an exact immutable receipt; no external operation occurs here. */
  async recover(db:pg.PoolClient,row:any) {
    const saved=await this.actions.derived.checkpoint(operation(row.id));
    if(!saved)return null;
    const content=JSON.parse(saved.content.toString());
    if(digest(saved.content)!==saved.content_hash||saved.kind!=='controlled_action_result'||saved.producer_version!==protocol||
      canonical(saved.provenance.source)!==canonical(row.source_reference)||canonical(saved.provenance.parents)!==canonical([row.proposal_reference])||
      saved.provenance.actor!==row.actor||saved.provenance.fingerprint!==row.fingerprint||!['done','failed','ambiguous'].includes(content.state))
      throw new HttpError(409,'action_result_changed');
    const reference={store:'derived',kind:'artifact',id:saved.id,input_hash:saved.content_hash};
    if(row.result_reference) {
      if(canonical(row.result_reference)!==canonical(reference)||row.state!==content.state)throw new HttpError(409,'action_result_changed');
      return {id:row.id,state:row.state};
    }
    if(!['running','ambiguous'].includes(row.state))throw new HttpError(409,'action_not_running');
    await this.complete(db,row,content.state,reference,content.result?.error);
    return {id:row.id,state:content.state};
  }
  async complete(db:pg.PoolClient,row:any,state:'done'|'failed'|'ambiguous',reference:unknown,failure?:unknown) {
    // A failure keeps the executor's fixed code, such as a refused page or a tool's own error, never remote text.
    const code=state==='ambiguous'?'executor_outcome_unconfirmed':state==='failed'&&typeof failure==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(failure)?failure:null;
    await db.query(`UPDATE controlled_actions SET state=$2,result_id=$3,result_reference=$4,lease_until=NULL,
      error_code=$5,${state==='ambiguous'?readCloses+',':''}revision=revision+1,updated_at=now() WHERE id=$1`,[row.id,state,(reference as any).id,reference,code]);
    await recordEffect(db,this.actions.effect(row),state==='done'?'completed':state,
      row.security_decision??await evaluate(db,this.actions.effect(row)),row.source_reference,row.permission_id??undefined);
    // A late retained receipt can settle an already closed uncertain workflow.
    // Preserve its earlier host observation as history; never create new work.
    await db.query(`UPDATE workflow_receipts r SET state=$2,receipt_id=$3,updated_at=now() FROM workflow_registry w
      WHERE r.workflow_id=w.id AND w.family='tools' AND w.job_id=$1 AND r.step='tool' AND r.attempt=1 AND r.state IN ('started','ambiguous')`,[row.id,state,(reference as any).id]);
    if(state!=='ambiguous')await db.query(`UPDATE workflow_registry SET state=$2,waiting_reason=NULL,next_attempt=NULL,lease_token=NULL,
      lease_until=NULL,revision=revision+1,updated_at=now() WHERE family='tools' AND job_id=$1 AND state='ambiguous'`,[row.id,state==='done'?'completed':'failed']);
  }
  async claim(value:unknown) {
    const b=input(value),authority=await hostActionAuthority(this.pool,b),db=await this.pool.connect();let held=false;
    try {
      held=await enterFamily(db,'tools',authority.owner,authority.epoch);if(!held)return {claimed:false};
      // The member directory and the chats as of now, read before any lock is held: a member's request is checked against
      // them below (step 3).
      const people=await freshMembers(),directory=await currentChats();
      await db.query('BEGIN');await this.lease(db,b);
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended(current_schema()||':controlled-operation',803322))");
      const row=(await db.query('SELECT * FROM controlled_actions WHERE id=$1 FOR UPDATE',[b.id])).rows[0];
      if(!row){await db.query('COMMIT');return {claimed:false};}
      // Only a receipt not yet recorded changes the action; a recorded one is already settled.
      const repairs=!row.result_reference;
      if(await this.recover(db,row)){await db.query('COMMIT');if(repairs)this.closed(row.id);return {claimed:false};}
      if(row.state==='running'&&row.lease_until<=new Date()) {
        await db.query(`UPDATE controlled_actions SET state='ambiguous',error_code='executor_receipt_missing',${readCloses},revision=revision+1,updated_at=now() WHERE id=$1`,[row.id]);
        await recordEffect(db,this.actions.effect(row),'ambiguous',row.security_decision??await evaluate(db,this.actions.effect(row)),row.source_reference,row.permission_id??undefined);
        await db.query('COMMIT');this.closed(row.id);return {claimed:false};
      }
      if(!['proposed','approved'].includes(row.state)){await db.query('COMMIT');return {claimed:false};}
      let args:unknown;
      try {await this.actions.fence(db,row.binding);args=await this.actions.arguments(row);}
      catch(error) {
        if(!(error instanceof HttpError)||![403,409].includes(error.status))throw error;
        // A pending publication ends soon; the next claim checks everything again.
        if(error.code==='guard_transition_pending'){await db.query('COMMIT');return {claimed:false};}
        const result=await this.blocked(db,row,error.code);await db.query('COMMIT');this.closed(row.id);return result;
      }
      // An operation asked through another agent than the one plugged in now never runs (ADR-0305).
      if(row.agent&&row.agent!==activeAgent){const result=await this.blocked(db,row,'one_time_key_agent_changed');await db.query('COMMIT');this.closed(row.id);return result;}
      // Turning a tool off for a chat or topic stops what was asked there and has not run yet, approved or not. It is
      // the chat's switch, also for a job's or a scheduled task's operation; a Notion call is an outside tool call.
      if(!await chatToolAllowed(db,row.kind,row.space_id,ownerChat(this.actions.access.policy()),true))
        {const result=await this.blocked(db,row,'tool_disabled_by_owner');await db.query('COMMIT');this.closed(row.id);return result;}
      // Turning its Notion off stops a Notion call that was approved but has not run yet. It must still come from where its
      // connection may be used: the owner's own from the owner's private chat or a job the owner asked for and approved
      // there (ADR-0225), a project's from the owner's private chat or a group still in that project (ADR-0268).
      // A GitHub lookup still from where its repository may be looked up (ADR-0270). A Google Sheets call still from where
      // its connection may be used, on a sheet its connection still opens (ADR-0332).
      const refused=!('connection' in (args as object))?null:(args as {connection?:string}).connection==='github'?
        await githubRunRefusal(db,row,ownerIds(this.actions.access.policy()),args as {input?:unknown}):
        (args as {connection?:string}).connection==='gmail'?await gmailRunRefusal(db,row,ownerIds(this.actions.access.policy())):
        (args as {connection?:string}).connection==='sheets'?await sheetsRunRefusal(db,row,ownerIds(this.actions.access.policy()),args as {project?:unknown;tool?:unknown;input?:unknown}):await notionRunRefusal(db,row,ownerIds(this.actions.access.policy()),args as {project?:unknown});
      if(refused){const result=await this.blocked(db,row,refused);await db.query('COMMIT');this.closed(row.id);return result;}
      // Stop also stops what a job's Notion setting let run without a card but has not run yet (ADR-0203).
      // A call the owner approved on its own card stays approved.
      if(row.job_id&&row.state==='approved'&&canonical(row.decision_reference)===canonical(row.source_reference)&&
        (await db.query("SELECT 1 FROM background_jobs WHERE id=$1 AND (cancel_requested OR state='stopped')",[row.job_id])).rowCount)
        {const result=await this.blocked(db,row,'job_stopped');await db.query('COMMIT');this.closed(row.id);return result;}
      if((await db.query("SELECT 1 FROM controlled_actions WHERE state='running' LIMIT 1")).rowCount){await db.query('COMMIT');return {claimed:false};}
      // A relaunched job run's operations use no standing permission (ADR-0207).
      const grant=row.state==='proposed'?(await this.actions.grants(row,db,true))[0]:null;
      if(row.state==='proposed'&&!grant) {
        // One a permission let in got no card. If that permission ended before it ran, it is closed, so its chat hears
        // that it did not run, rather than left waiting where nobody sees it.
        if((await db.query("SELECT 1 FROM security_events WHERE effect_id=$1 AND state='allowed' AND permission_id IS NOT NULL",[this.actions.effect(row).id])).rowCount)
          {const result=await this.blocked(db,row,'permission_no_longer_valid');await db.query('COMMIT');this.closed(row.id);return result;}
        await db.query('COMMIT');return {claimed:false};
      }
      // What a member asked for runs only while they still talk where they asked and, under the group's tools permission,
      // still have it: a pause, a removal or a switch turned off since stops it, approved or not (step 3).
      if(row.asker_account&&(!people.talks(row.asker_account,row.space_id,directory)||
        row.authority==='group_tools'&&!people.may(row.asker_account,row.space_id,'tools',directory)))
        {const result=await this.blocked(db,row,'member_changed');await db.query('COMMIT');this.closed(row.id);return result;}
      // Why it runs: the group's tools permission (its row's authority), a standing permission, or the owner's approval.
      const decision=await evaluate(db,this.actions.effect(row),row.authority??grant?.id??'exact_owner_approval',true);
      if(decision.outcome!=='allow'){const result=await this.blocked(db,row,decision.rule,decision);await db.query('COMMIT');this.closed(row.id);return result;}
      // A use is counted, not a change to what it allows, so a Revoke sent with the shown revision still applies.
      if(grant)await db.query('UPDATE action_permissions SET remaining=remaining-1 WHERE id=$1',[grant.id]);
      await recordEffect(db,this.actions.effect(row),'claimed',decision,row.source_reference,grant?.id);
      await db.query(`UPDATE controlled_actions SET state='running',actor=$2,permission_id=$3,security_decision=$4,lease_until=now()+interval '120 seconds',
        execution_owner='inngest',owner_epoch=$5,revision=revision+1,updated_at=now() WHERE id=$1`,[row.id,b.actor,grant?.id??null,decision,authority.epoch]);
      await db.query('COMMIT');return {claimed:true,id:row.id,profile:row.profile,kind:row.kind,arguments:args,fingerprint:row.fingerprint};
    }catch(error){await db.query('ROLLBACK');throw error;}finally{await releaseOperation(db,async()=>{if(held)await leaveFamily(db,'tools');});}
  }
  async start(value:unknown) {
    const b=input(value),authority=await hostActionAuthority(this.pool,b),db=await this.pool.connect();let held=false;
    try {
      held=await enterFamily(db,'tools',authority.owner,authority.epoch,true);if(!held)throw new HttpError(409,'workflow_owner_changed');
      await db.query('BEGIN');await this.lease(db,b);
      const row=(await db.query('SELECT * FROM controlled_actions WHERE id=$1 FOR UPDATE',[b.id])).rows[0];
      if(!row||row.actor!==b.actor||row.state!=='running')throw new HttpError(403,'action_actor_denied');
      if(row.execution_owner!==authority.owner||row.owner_epoch!==authority.epoch)throw new HttpError(409,'workflow_owner_changed');
      if(row.started_at){await db.query('COMMIT');return {started:false,reason:'execution_already_started'};}
      let blocked:string|undefined,args:unknown;
      try {await this.actions.fence(db,row.binding);args=await this.actions.arguments(row);}
      catch(error){if(!(error instanceof HttpError)||![403,409].includes(error.status))throw error;blocked=error.code;}
      if(row.lease_until<=new Date())blocked='execution_lease_expired';
      if(row.permission_id) {
        const grant=(await db.query('SELECT * FROM action_permissions WHERE id=$1 FOR SHARE',[row.permission_id])).rows[0];
        if(!grant||grant.revoked_at||grant.expires_at<=new Date()||!covers(grant,row))blocked='permission_no_longer_valid';
      }
      const decision=await evaluate(db,this.actions.effect(row),row.permission_id??row.authority??'exact_owner_approval',true);
      // A saved secret it names is let in only by the owner: their press on its card, or a rule they set from one, and
      // only one the vault holds (ADR-0519). The executor puts the values in as it runs and hides them in what comes back.
      // One saved from a chat by #credential is given only to that chat's actions and the owner's own (ADR-0520), and one
      // with a list of sites and tools only to an action on it (ADR-0526).
      const secrets=blocked||decision.outcome!=='allow'?{values:{}}:await vaultValues(this.actions.access.stores.derived,args,
        {chat:String(row.scope),owner:ownerChat(this.actions.access.policy()),where:actionPlace(row.kind,args)});
      if('unknown' in secrets)blocked='unknown_secret';
      else if('elsewhere' in secrets)blocked='secret_other_chat';
      else if('notHere' in secrets)blocked='secret_not_allowed_here';
      else if(Object.keys(secrets.values).length&&!row.owner_decided&&!row.permission_id)blocked='secret_needs_owner_approval';
      if(blocked||decision.outcome!=='allow') {
        await recordEffect(db,this.actions.effect(row),'blocked',blocked?{...decision,outcome:'deny',origin:'mandatory',rule:blocked}:decision,row.source_reference,row.permission_id??undefined);
        await db.query('COMMIT');return {started:false,reason:blocked??decision.rule};
      }
      await db.query('UPDATE controlled_actions SET started_at=now(),security_decision=$2,revision=revision+1,updated_at=now() WHERE id=$1',[row.id,decision]);
      await recordEffect(db,this.actions.effect(row),'started',decision,row.source_reference,row.permission_id??undefined);
      await db.query('COMMIT');
      const values='values' in secrets?secrets.values:{};
      return Object.keys(values).length?{started:true,secrets:values}:{started:true};
    }catch(error){await db.query('ROLLBACK');throw error;}finally{await releaseOperation(db,async()=>{if(held)await leaveFamily(db,'tools');});}
  }
  async finish(value:unknown) {
    const b=input(value),state=String(b.state),result=object(b.result),content=Buffer.from(canonical({state,result}));
    if(!['done','failed','ambiguous'].includes(state)||content.length>1024*1024)throw new HttpError(400,'invalid_action_result');
    const db=await this.pool.connect();
    try {
      await db.query('BEGIN');const row=(await db.query('SELECT * FROM controlled_actions WHERE id=$1 FOR UPDATE',[b.id])).rows[0];
      if(!row||row.actor!==b.actor)throw new HttpError(403,'action_actor_denied');
      if(!['running','ambiguous','done','failed'].includes(row.state))throw new HttpError(409,'action_not_running');
      // A retained host receipt remains publishable after lease expiry or guard
      // revocation. It cannot grant execution and must match the immutable result.
      await this.actions.derived.record({operation_id:operation(row.id),source:row.source_reference,parents:[row.proposal_reference],
        kind:'controlled_action_result',content,producer:'nocheh',producer_version:protocol,configuration:{binding:row.binding,kind:row.kind},
        provenance:{actor:row.actor,fingerprint:row.fingerprint,permission_id:row.permission_id}});
      const repairs=!row.result_reference,completed=await this.recover(db,row);await db.query('COMMIT');if(repairs)this.closed(row.id);return completed;
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
}
