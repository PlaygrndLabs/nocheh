import {MemoryWalls} from './memory-walls.js';
import type pg from 'pg';
import {canonical,digest} from '../archive.js';
import {HttpError,string} from '../http.js';
import {learningCheckPrompt,learningInstruction,ownerPrompts} from '../prompts.js';
import type {MemoryEngine} from '../memory/engine.js';
import {learningResult,learningResultSchema,parseInterpretations,triggeredInterpretations,type LearningRejection} from '../interpretations.js';
import {enterFamily,leaveFamily,releaseOperation,requestWorkflow,type ExecutionAuthority} from '../workflows/store.js';
import type {SourceReference} from './archive.js';
import {DerivedRepository,emptied,type DerivativeReference} from './derived.js';
import {GuardRepository,type GuardBinding} from './guards.js';
import {MemoryProvenanceRepository} from './memory-provenance.js';
import {LearnedMemoryRepository,type LearnedPublication} from './learned.js';
import {LearningContextRepository,type LearningContextOptions,type PreparedLearningContext} from './learning-context.js';
import {evidencePeerId,memoryPeerId} from './entities.js';
import {ownerChat} from '../assistant-policy.js';
import {factsLearningOn} from './facts-learning.js';

const protocol='honcho-contextual-learning-v1';
/** A saved reasoning result is never rerun, so a result that fails these checks fails identically on every retry. */
export const terminalLearningCodes=new Set(['invalid_interpretation_result','learning_query_limit','invalid_learning_batch']);
/** A saved result that was unusable stays closed; a query that was too large is prepared again, as trimming can change. */
const terminalRenewalCodes=new Set(['invalid_interpretation_result','invalid_learning_batch']);
const queued=`EXISTS(SELECT 1 FROM workflow_registry w WHERE w.family='memory_review' AND w.job_id='interpret:'||j.id
  AND w.state IN ('queued','waiting','running','retryable_failed'))`;
/** The learning query within the memory engine's question limits (see HonchoEngine). Saved Facts, then saved claims, leave
 * from the end (the oldest) first, then waiting cards give up their other names and then leave from the end, as both only help leave
 * out or join repeats. Then other evidence keeps only its text, then rules
 * are left out from the end, then the trigger keeps only its text, then other evidence is left out from
 * the end; anything longer cannot be asked. The instruction lists the evidence the query still shows. */
/** The lists of a learning answer whose items the second look checks, in the order it names them. */
const checkedLists=['interpretations','entity_claims','entity_suggestions'] as const;
export type LearningCheck={items:number;dropped:{item:string;why:string;value:unknown}[]}|{error:'check_unavailable'|'check_invalid'};

/**
 * The second look at a learning answer (ADR-0418): the memory model reads the message's evidence and each item, named by
 * its list and place, and keeps or drops it. Answers the answer without the dropped items, and what was dropped and why. An
 * answer with nothing to check, or one that is not JSON, is left as it is for the checks after it; a second look that
 * cannot be asked or answers no verdict for exactly these items leaves every item in, as learning was before it.
 */
export async function checkLearned(engine:Pick<MemoryEngine,'check'>,space:string,instruction:string,evidence:string,text:string):
  Promise<{text:string;check:LearningCheck}|null> {
  if(!engine.check)return null;
  let answer:any;try{answer=JSON.parse(text);}catch{return null;}
  if(!answer||typeof answer!=='object'||Array.isArray(answer))return null;
  const items=checkedLists.flatMap(list=>Array.isArray(answer[list])?answer[list].map((value:unknown,index:number)=>({list,index,item:`${list}[${index}]`,value})):[]);
  if(!items.length)return null;
  const listing=items.map(entry=>entry.item+': '+JSON.stringify(entry.value)).join('\n');
  let found:string|null,verdicts:any;
  try {found=await engine.check(space,{instruction,evidence:'EVIDENCE\n'+evidence+'\n\nITEMS\n'+listing});}
  catch(error) {
    console.warn(JSON.stringify({event:'memory_learning_check_failed',code:error instanceof HttpError?error.code:'unknown'}));
    return {text,check:{error:'check_unavailable'}};
  }
  if(found===null)return {text,check:{error:'check_unavailable'}};
  try {verdicts=JSON.parse(found)?.verdicts;} catch {verdicts=null;}
  if(!Array.isArray(verdicts)||verdicts.length!==items.length||verdicts.some((verdict,index)=>verdict?.item!==items[index]!.item||typeof verdict?.keep!=='boolean'))
    return {text,check:{error:'check_invalid'}};
  const dropped=items.filter((_,index)=>verdicts[index].keep===false);
  for(const list of checkedLists)if(Array.isArray(answer[list]))answer[list]=answer[list].filter((_:unknown,index:number)=>!dropped.some(entry=>entry.list===list&&entry.index===index));
  return {text:JSON.stringify(answer),check:{items:items.length,dropped:dropped.map((entry,index)=>({item:entry.item,why:Array.from(String(verdicts[items.indexOf(entry)]?.why??'')).slice(0,200).join(''),value:entry.value}))}};
}

export function learningQuery(instruction:string|((citable:string[])=>string),context:Pick<PreparedLearningContext,'source'|'space'|'projects'|'organization_context'|'entities'|'observations'|'rules'|'limitations'|'earlier'|'album'|'replied_to'>,
  limits:MemoryEngine['questionLimits']):string {
  const textOnly=(item:PreparedLearningContext['observations'][number])=>({...item,value:{text:(item.value as {text?:unknown})?.text??null}});
  let observations=context.observations,rules=context.rules,waiting=context.entities.waiting,claims=context.entities.claims,facts=context.entities.facts;const limitations=[...context.limitations];
  // Contexts saved before waiting cards or saved claims carry none and keep their exact query.
  const entities=()=>{
    const {waiting:_waiting,claims:_claims,facts:_facts,...rest}=context.entities;
    return {...rest,...waiting===undefined?{}:{waiting},...claims===undefined?{}:{claims},...facts===undefined?{}:{facts}};
  };
  // The earlier messages still shown, as their ids (ADR-0372); a query trimmed of them names none of them.
  const earlier=()=>(context.earlier??[]).filter(id=>observations.some(item=>item.source.id===id));
  // So are the album's other parts (ADR-0377).
  const album=()=>(context.album??[]).filter(id=>observations.some(item=>item.source.id===id));
  // And the messages it replies to.
  const replied=()=>(context.replied_to??[]).filter(id=>observations.some(item=>item.source.id===id));
  const query=()=>(typeof instruction==='string'?instruction:instruction(observations.map(item=>item.source.id)))+
    `\n${canonical({space:context.space,projects:context.projects,organization_context:context.organization_context,entities:entities(),observations,rules,
      ...earlier().length?{earlier:earlier()}:{},...album().length?{album:album()}:{},...replied().length?{replied_to:replied()}:{},limitations})}`;
  const fits=()=>{const text=query();return Buffer.byteLength(text)<=limits.bytes&&Array.from(text).length<=limits.characters;};
  if(fits())return query();
  if(facts?.length) {
    limitations.push('facts_omitted');
    while(facts.length&&!fits())facts=facts.slice(0,-1);
    if(fits())return query();
  }
  if(claims?.length) {
    limitations.push('claims_omitted');
    while(claims.length&&!fits())claims=claims.slice(0,-1);
    if(fits())return query();
  }
  if(waiting?.length) {
    limitations.push('waiting_omitted');waiting=waiting.map(card=>({...card,also_called:[]}));
    while(waiting.length&&!fits())waiting=waiting.slice(0,-1);
    if(fits())return query();
  }
  observations=observations.map(item=>item.source.id===context.source.id?item:textOnly(item));limitations.push('other_evidence_text_only');
  if(!fits()&&rules.length){limitations.push('rules_omitted');while(rules.length&&!fits())rules=rules.slice(0,-1);}
  if(!fits()){observations=observations.map(item=>item.source.id===context.source.id?textOnly(item):item);limitations.push('trigger_text_only');}
  if(!fits()&&observations.length>1) {
    limitations.push('other_evidence_omitted');
    const others=observations.filter(item=>item.source.id!==context.source.id);
    while(!fits()&&others.length){const dropped=others.pop();observations=observations.filter(item=>item!==dropped);}
  }
  if(!fits())throw new HttpError(413,'learning_query_limit');
  return query();
}
/** A finished learning is reused for the same inputs only when it finished after the owner's last start-over, which asks
 *  every saved message to be learned again (ADR-0386). */
const sinceStartOver=`created_at>=coalesce((SELECT relearn_from FROM memory_engine_connection WHERE singleton),'-infinity')`;
export class ContextualLearningRepository {
  constructor(readonly contexts:LearningContextRepository,readonly derived:DerivedRepository,readonly guards:GuardRepository,
    readonly learned:LearnedMemoryRepository,readonly provenance:MemoryProvenanceRepository,readonly engine:MemoryEngine){}

  /** The source's learning inputs under the binding; the hash leaves out the binding and rule wording. `empty_pin` says
   *  the source is a pin of Nocheh's card, notice or reminder with nothing else in it, as the owner's notes review reads it. */
  private async prepare(source:SourceReference,workspace:string,audience:string,binding:GuardBinding) {
    await this.provenance.current(workspace,audience,binding);
    const collect:NonNullable<LearningContextOptions['collect']>={dropped:[],versions:[],refused:[],bare_reaction:false,empty_pin:false,inputs:new Map()};
    const context=await this.contexts.prepare(source,binding,{collect,earlier:true,album:true});
    const owner=ownerChat(this.contexts.access.policy());
    if(audience!==(context.space===owner?'owner':context.space))throw new HttpError(403,'learning_workspace_scope_mismatch');
    // Waiting cards and saved claims change as learning and the owner work through them; like rules, they never make a
    // finished message learn again.
    const {binding:_,rules:_rules,rule_ids:_ruleIds,entities:{waiting:_waiting,claims:_claims,...entities},limitations,...rest}=context;
    const inputs={...rest,entities,limitations:limitations.filter(code=>code!=='waiting_suggestion_limit')};
    return {context,contextHash:digest(canonical([protocol,audience,inputs])),id:digest(canonical([protocol,workspace,context])),empty_pin:collect.empty_pin};
  }
  private async record(source:SourceReference,id:string,context:PreparedLearningContext,binding:GuardBinding) {
    return this.derived.record({operation_id:await this.unemptied('learning-input:'+id),source,kind:'runtime_context',content:Buffer.from(canonical(context)),
      producer:'nocheh',producer_version:protocol,configuration:{},provenance:{purpose:'contextual_learning',binding}});
  }
  /** The name a record is saved and read under. One emptied with a message removed for good is saved anew beside it, as each
   *  removal starts fresh copies (ADR-0456). */
  private async unemptied(operation:string):Promise<string> {
    if(!(await this.derived.pool.query('SELECT 1 FROM derived_artifacts WHERE operation_id=$1 AND length(content)=0',[operation])).rowCount)return operation;
    return operation+':'+(await this.contexts.access.stores.control.query('SELECT max(purged_at)::text AS at FROM off_record_purges')).rows[0].at;
  }
  /** Asks for a source's learning, or says null when nothing is left to learn from: a pin of Nocheh's card, notice or
   *  reminder alone, cut out as the owner's notes review cuts it, so no model run is spent on it, or a part of a photo
   *  album that its lead learns. */
  async request(source:SourceReference,workspace:string,audience:string):Promise<string|null> {
    const binding=await this.guards.state();
    // A photo album is learned once, by its lead, with every part (ADR-0377); the other parts ask nothing.
    if(await this.albumFollower(source,binding))return null;
    const {context,contextHash,id,empty_pin}=await this.prepare(source,workspace,audience,binding);
    if(empty_pin)return null;
    // Unrelated epochs and regenerated rule wording cannot cause a reasoning loop.
    // Every source, selected result and applicable convention is still revalidated above.
    const completed=(await this.contexts.access.stores.control.query(`SELECT id FROM interpretation_jobs WHERE context_hash=$1 AND state='done' AND ${sinceStartOver}
      ORDER BY created_at DESC LIMIT 1`,[contextHash])).rows[0];
    if(completed)return completed.id;
    const input=await this.record(source,id,context,binding);
    const client=await this.contexts.access.stores.control.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO interpretation_jobs(id,source_reference,workspace,audience,input_reference,binding,context_hash)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[id,JSON.stringify(source),workspace,audience,JSON.stringify(input),JSON.stringify(binding),contextHash]);
      await requestWorkflow(client,'memory_review','interpret:'+id);
      await client.query('COMMIT');return id;
    } catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }

  /** The parts of the source's photo album that may be learned, the first its lead (ADR-0377). */
  albumParts(source:SourceReference,binding:GuardBinding) {return this.contexts.albumParts(source,binding);}
  /** Whether the source is a part of a photo album that another part, its lead, learns for it (ADR-0377). */
  async albumFollower(source:SourceReference,binding:GuardBinding):Promise<boolean> {
    const {parts}=await this.albumParts(source,binding);
    return parts.length>1&&parts[0]!.id!==source.id;
  }

  /** A source's learning that an authorization epoch stopped before it finished is asked again under the current one.
   * Only the newest job of each memory audience counts; a finished one, an unusable saved result or current work is left alone.
   * With Facts learning off (ADR-0422) none is asked again. */
  async renew(source:SourceReference):Promise<string[]> {
    const binding=await this.guards.state(),on=await factsLearningOn(this.contexts.access.stores.control);
    const stale=!on?[]:(await this.contexts.access.stores.control.query(`SELECT DISTINCT ON (j.workspace,j.audience) j.workspace,j.audience,j.state,j.error_code,j.binding=$2::jsonb AS current,
      ${queued} AS queued
      FROM interpretation_jobs j JOIN memory_generations g ON g.id=j.workspace AND g.installation_generation=$3 AND g.state<>'retired'
      WHERE j.source_reference->>'id'=$1 ORDER BY j.workspace,j.audience,j.created_at DESC,j.id DESC`,[source.id,JSON.stringify(binding),binding.generation])).rows
      // A never-started job still in the queue rebinds itself when its turn comes. A job a restart cut off mid-run stays
      // `running` with no open workflow, so it is asked again too (ADR-0325).
      .filter(job=>!job.current&&((job.state==='pending'||job.state==='running')&&!job.queued||job.state==='failed'&&!terminalRenewalCodes.has(job.error_code)));
    const ids:string[]=[];
    for(const job of stale)try{const asked=await this.request(source,job.workspace,job.audience);if(asked)ids.push(asked);}
    catch(error){if(!(error instanceof HttpError&&['learning_consent_required','learning_workspace_scope_mismatch','memory_context_retired'].includes(error.code)))throw error;}
    // A never-started job of an earlier epoch can never run, so it is not kept as a second copy.
    await this.contexts.access.stores.control.query(`DELETE FROM interpretation_jobs WHERE source_reference->>'id'=$1 AND state='pending' AND attempts=0
      AND binding<>$2::jsonb AND NOT id=ANY($3::text[]) AND NOT ${queued.replaceAll('j.','interpretation_jobs.')}`,[source.id,JSON.stringify(binding),ids]);
    return ids;
  }

  /** A job an epoch stopped mid-run is asked again under the current epoch at once. An automatic learning revision asks
   *  for no archive pass that would renew it later (ADR-0361). */
  async renewJob(id:string):Promise<string[]> {
    const job=(await this.contexts.access.stores.control.query('SELECT source_reference FROM interpretation_jobs WHERE id=$1',[id])).rows[0];
    return job?await this.renew(job.source_reference):[];
  }

  /** Job completion and its follow-up request are one control-store commit. */
  private async complete(client:pg.PoolClient,id:string):Promise<void> {
    await client.query('BEGIN');
    try {
      await client.query("UPDATE interpretation_jobs SET state='done',error_code=NULL WHERE id=$1",[id]);
      await requestWorkflow(client,'organization','learning:'+id);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}
  }

  /** Whether a removal for good since a waiting job was asked changed something it was prepared from. */
  private async moved(job:{input_reference:DerivativeReference;binding:GuardBinding;created_at:Date}):Promise<boolean> {
    if(!(await this.contexts.access.stores.control.query('SELECT 1 FROM off_record_purges WHERE purged_at>$1 LIMIT 1',[job.created_at])).rowCount)return false;
    try{await this.learned.validateDependencies((await this.context(job.input_reference)).dependencies,job.binding);return false;}
    catch(error){if(error instanceof HttpError&&error.code==='memory_refresh_required')return true;throw error;}
  }
  private async context(reference:DerivativeReference):Promise<PreparedLearningContext> {
    const row=(await this.derived.pool.query("SELECT content,content_hash FROM derived_artifacts WHERE id=$1 AND kind='runtime_context'",[reference.id])).rows[0];
    if(!row||row.content_hash!==reference.input_hash)throw new HttpError(409,'learning_input_conflict');
    return JSON.parse(row.content.toString());
  }
  async run(id:string,detect:(text:string)=>Promise<unknown>,authority:ExecutionAuthority) {
    const control=this.contexts.access.stores.control,client=await control.connect();let fenced=false,locked=false,chat=false,chatKey='';
    try {
      fenced=await enterFamily(client,'memory_review',authority.owner,authority.epoch);if(!fenced)throw new HttpError(409,'workflow_owner_changed');
      locked=(await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,803355)) AS held',[id])).rows[0].held;
      if(!locked)throw new HttpError(409,'learning_job_busy');
      const job=(await client.query('SELECT * FROM interpretation_jobs WHERE id=$1',[id])).rows[0];
      if(!job)throw new HttpError(404,'learning_job_missing');
      if(job.state==='done')return job.result_ids as string[];
      if(job.state==='publishing') {
        for(const operation of job.publication_ids)await this.learned.finish(operation);
        await this.complete(client,id);
        return job.result_ids as string[];
      }
      // One chat learns one message at a time, so each question lists the Facts the one before it saved (ADR-0366).
      chatKey='learning-chat:'+job.workspace+':'+job.audience;
      chat=(await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,803356)) AS held',[chatKey])).rows[0].held;
      if(!chat)throw new HttpError(409,'learning_job_busy');
      // A job that never started keeps its place across epochs: it runs on its inputs as prepared now,
      // unless learning on exactly those inputs already finished.
      const binding=await this.guards.state();
      // So does one whose input a removal for good emptied, or changed a message of (ADR-0456).
      const waiting=job.state==='pending'&&job.attempts===0,lost=(await emptied(this.derived.pool,[job.input_reference.id])).size>0;
      if(waiting&&canonical(job.binding)!==canonical(binding)||lost||waiting&&!lost&&await this.moved(job)) {
        const prepared=await this.prepare(job.source_reference,job.workspace,job.audience,binding);
        const completed=(await client.query(`SELECT result_ids FROM interpretation_jobs WHERE context_hash=$1 AND state='done' AND ${sinceStartOver}
          ORDER BY created_at DESC LIMIT 1`,[prepared.contextHash])).rows[0];
        if(completed){await client.query("DELETE FROM interpretation_jobs WHERE id=$1 AND state='pending' AND attempts=0",[id]);return completed.result_ids as string[];}
        job.input_reference=await this.record(job.source_reference,prepared.id,prepared.context,binding);job.binding=binding;
        await client.query("UPDATE interpretation_jobs SET binding=$2,input_reference=$3,context_hash=$4 WHERE id=$1 AND state<>'done'",
          [id,JSON.stringify(binding),JSON.stringify(job.input_reference),prepared.contextHash]);
      }
      // A revoked context never reaches the reasoning endpoint, even on retry.
      await this.provenance.current(job.workspace,job.audience,job.binding);
      const context=await this.context(job.input_reference);
      await this.learned.validateDependencies(context.dependencies,job.binding);
      for(const evidence of context.evidence)if(!await this.contexts.access.canLearn(evidence.reference,job.binding)||
        !await this.contexts.access.canRead(this.contexts.access.principal(context.space),evidence.reference,job.binding))throw new HttpError(403,'learning_consent_required');
      await client.query("UPDATE interpretation_jobs SET state='running',attempts=attempts+1,error_code=NULL WHERE id=$1",[id]);
      try {
        const operation=await this.unemptied('learning-result:'+id);
        let result=await this.derived.checkpoint(operation);
        if(!result) {
          const prompts=await ownerPrompts(this.contexts.access.stores.control),prompt=prompts['learning.interpret'];
          // The chat's saved guesses as they are now, after any learning that finished since this input was prepared.
          const facts=await this.contexts.savedFacts(context,job.binding);if(facts.length)context.entities.facts=facts;
          // And the saved claims as they are now, those resting on these messages first (ADR-0372).
          const claims=await this.contexts.claimsNow(context,job.binding);
          if(claims.length)context.entities.claims=claims;else delete context.entities.claims;
          await this.provenance.current(job.workspace,job.audience,job.binding);
          const peer=context.entities.speaker?memoryPeerId(context.entities.speaker):evidencePeerId(context.source);
          // A group or topic interpretation reasons only over that audience's own sessions, inside their wall (ADR-0286).
          const sessions=await this.provenance.chatScope(job.workspace,job.audience);
          const walled=sessions?await new MemoryWalls(this.contexts.access.stores.control,this.engine).open(job.workspace,[job.audience]):null;
          const scope={sessions,...walled?{wall:walled.wall}:{}};
          // One model call, its fixed instruction cached, with the engine's few notes closest to the message (ADR-0380). The
          // instruction names the trigger and the citable ids as given with the evidence, so it stays the same for every message.
          let response:{text:string}|null=null,configuration:Record<string,unknown>={reasoning_level:'low',peer};
          if(this.engine.learn) {
            const fixed=learningInstruction(prompt,{trigger_id:'given as trigger_id with the evidence',citable_ids:'the citable_ids list given with the evidence'});
            const query=learningQuery(citable=>fixed+'\n'+canonical({trigger_id:context.source.id,citable_ids:citable}),context,this.engine.questionLimits);
            const about=context.evidence.find(item=>item.reference.id===context.source.id)?.text??'';
            const learned=await this.engine.learn(job.workspace,peer,{instruction:fixed,evidence:query.slice(fixed.length+1),about,format:learningResultSchema,...scope});
            if(learned) {
              // A second look keeps only what the message itself is about (ADR-0418); what it drops is kept with the result.
              const checked=await checkLearned(this.engine,job.workspace,prompts['learning.check']??learningCheckPrompt,
                query.slice(fixed.length+1),learned.text);
              response={text:checked?.text??learned.text};
              configuration={method:'single_call',notes_characters:learned.notes,peer,...checked?{check:checked.check}:{}};
            }
          }
          // An engine or memory model that cannot learn so asks the engine's own chat, as before ADR-0380.
          response??=await this.engine.ask(job.workspace,peer,
            learningQuery(citable=>learningInstruction(prompt,{trigger_id:context.source.id,citable_ids:canonical(citable)}),context,this.engine.questionLimits),
            {...scope,evidence:false,format:learningResultSchema});
          // Preserve the completed reasoning result before validation, publication or job completion.
          const output=await this.derived.record({operation_id:operation,source:job.source_reference,parents:[job.input_reference],kind:'learning_result',
            content:Buffer.from(string(response.text,200000)),producer:this.engine.id,producer_version:protocol,configuration,
            provenance:{workspace:job.workspace,input:job.input_reference,limitations:['reasoning_response_has_no_exact_conclusion_citations']}});
          result={id:output.id,content:Buffer.from(response.text)};
        }
        await this.provenance.current(job.workspace,job.audience,job.binding);
        const parsed=learningResult(result.content.toString());
        const parsedValues=parseInterpretations(triggeredInterpretations(parsed,job.source_reference.id,context.rule_ids),context.evidence,
          context.space,context.projects,context.entities.session_id),ids:string[]=[],versions:LearnedPublication[]=[];
        const rejected:LearningRejection[]=[...parsedValues.rejected,...(await this.contexts.entities.publishDiscoveries(context,parsed,id)).rejected];
        const entry=(value:typeof parsedValues.values[number])=>digest(canonical([value.scope,value.kind,value.subject,
          value.kind==='convention'||value.uncertainty==='explicit'?context.source_object:'inferred']));
        // One result holds at most one Fact per subject, kind and scope: a second one would be the same Fact twice in one
        // batch, so the first is kept and the rest are left out, instead of the batch failing the same way on every retry.
        const entries=new Set<string>();
        const values=parsedValues.values.filter(v=>{
          const code=!v.evidence.some(e=>e.id===job.source_reference.id)?'interpretation_trigger_required':
            v.conflicts.some(ref=>!context.rule_ids.includes(ref))?'unknown_interpretation_conflict':
            entries.has(entry(v))?'duplicate_interpretation':null;
          if(code)rejected.push({section:'interpretations',code});else entries.add(entry(v));return !code;
        });
        await client.query('UPDATE interpretation_jobs SET rejected=$2 WHERE id=$1',[id,JSON.stringify(rejected)]);
        for(let index=0;index<values.length;index++) {
          const value=values[index]!;
          // A guess under a saved guess's subject, case aside, revises it (ADR-0366).
          const guess=value.kind!=='convention'&&value.uncertainty!=='explicit'?await this.learned.sameGuess(value):null;
          if(guess)value.subject=guess.subject;
          const entryId=entry(value);
          const prior=(await this.derived.pool.query('SELECT active_revision FROM learned_entries WHERE id=$1',[entryId])).rows[0];
          // Existing owner corrections remain authoritative, including after new evidence.
          if(prior&&(await this.derived.pool.query("SELECT 1 FROM learned_versions WHERE entry_id=$1 AND revision=$2 AND author='owner'",[entryId,prior.active_revision])).rowCount){ids.push(entryId);continue;}
          // An identical active interpretation cannot justify another global guard epoch and memory rebuild.
          if(prior&&await this.learned.matchesActiveAutomatic(entryId,value,context.dependencies,id+':'+index)){ids.push(entryId);continue;}
          // A message saying again what a fact from another message holds, under its subject, adds no fact (ADR-0358).
          const restated=!prior&&(value.kind==='convention'||value.uncertainty==='explicit')?await this.contexts.restated(entryId,value,context,job.binding):null;
          if(restated){ids.push(restated);continue;}
          const version=await this.learned.stageAutomatic(entryId,value,prior?.active_revision??null,id+':'+index,context.dependencies,
            job.binding,protocol,detect,{workspace:job.workspace,result_id:result.id,limitations:['reasoning_response_has_no_exact_conclusion_citations']});
          ids.push(version.entry_id);versions.push(version);
        }
        // An edit replaces its message's own Facts: one its earlier text gave and this text does not give again is retired
        // in the same batch, so an edit never leaves the old Fact beside the new one (ADR-0363).
        const replaced=(await this.contexts.editedAway(job.source_reference)).filter(row=>!ids.includes(row.id));
        for(const row of replaced.slice(0,Math.max(0,12-versions.length)))
          versions.push(await this.learned.stageRetirement(row.id,row.value,row.revision,id+':edited:'+row.id,context.dependencies,job.binding,protocol,detect));
        await this.learned.activateBatch(versions,job.binding,id,result.id,ids);
        for(const version of versions)await this.learned.finish(version.operation_id);
        await this.complete(client,id);
        return ids;
      } catch(error) {
        const code=error instanceof HttpError?error.code:'learning_unavailable';
        await client.query("UPDATE interpretation_jobs SET state=CASE WHEN state='publishing' THEN state WHEN $2='learning_publication_pending' THEN 'pending' ELSE 'failed' END,error_code=$2 WHERE id=$1",[id,code]);throw error;
      }
    } finally {await releaseOperation(client,async()=>{if(locked)await client.query('SELECT pg_advisory_unlock(hashtextextended($1,803355))',[id]);if(chat)await client.query('SELECT pg_advisory_unlock(hashtextextended($1,803356))',[chatKey]);if(fenced)await leaveFamily(client,'memory_review');});}
  }
}
