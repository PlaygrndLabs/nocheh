import {canonical,digest} from '../archive.js';
import {HttpError} from '../http.js';
import {archiveScopes,parentSpace} from '../spaces.js';
import {chatUpdateSql} from '../chats.js';
import type {Reader} from '../access.js';
import {applicableInterpretations,type Interpretation,type InterpretationVersion,type LearningEvidence} from '../interpretations.js';
import type {SourceReference} from './archive.js';
import {SourceAccessRepository} from './access.js';
import {GuardRepository,type GuardBinding} from './guards.js';
import {LearnedMemoryRepository,type PreparedDependency} from './learned.js';
import {ProjectRepository} from './projects.js';
import {SelectionRepository,selectionId} from './selections.js';
import {ARCHIVED,RECORDINGS} from './reprocessing.js';
import {EntityRepository,type EntityContext,type KnownPeople,type SavedClaim,type SavedClaims,type WaitingCards} from './entities.js';
import {cutHeld,embeddedMessages,heldBy,heldKey,heldWithin,type Held} from '../source-facts.js';
import {albumMembers,albumSettleMs} from './albums.js';
import {telegramTopicId} from '../chats-telegram.js';
import {sentLabel,sourceMoment} from '../source-tags.js';
import {ownerTimeZone} from './task-settings.js';

/** Facts learning already saved here that are not rules (guesses), read when a learning question is asked, so it leaves
 *  out what one already says (ADR-0366); only present when there are any. */
export interface SavedFact {kind:string;subject:string;text:string}
export interface SavedFacts {facts?:SavedFact[]}
export type LearningRuleInput={kind:'source';dependency:PreparedDependency}|{kind:'owner'|'owner_guard';id:string;revision:number;text:string};
export interface PreparedLearningContext {
  source:SourceReference;source_object:string;space:string;binding:GuardBinding;
  evidence:LearningEvidence[];dependencies:PreparedDependency[];
  observations:{source:SourceReference;value:unknown;derivatives:{kind:string;id:string;value:unknown}[]}[];
  // Older persisted contexts predate rule_inputs; fresh preparation always supplies it.
  rules:ReturnType<typeof applicableInterpretations>;rule_ids:string[];rule_inputs?:LearningRuleInput[];projects:{id:string;name:string}[];
  entities:EntityContext&KnownPeople&WaitingCards&SavedClaims&SavedFacts;
  /** A topic's assignment names the group whose project it always follows (`follows_group`); only that group moves (ADR-0247). */
  organization_context?:{assignment:{space_id:string;project_id:string|null;revision:number;inherited:boolean;follows_group?:string};projects:{id:string;name:string;revision:number}[]};
  /** The messages just before the source in its own conversation, oldest first, shown only to read it (ADR-0372); present
   *  only when Facts learning asked for them and there are any. */
  earlier?:string[];
  /** The other parts of the source's photo album, read with it as one message (ADR-0377); present only when Facts learning
   *  asked for them and there are any. */
  album?:string[];
  /** The messages the source replies to, among its observations, so a short reply is read as an answer to them; present
   *  only when Facts learning asked for earlier messages and the source is a reply. */
  replied_to?:string[];
  /** When each shown message was sent, in the owner's time zone (ADR-0389), so learning states no order, day or time the
   *  messages do not show; present only when Facts learning asked for earlier messages. */
  sent?:{time_zone:string;at:Record<string,string>};
  limitations:string[];
}
/** At most this many earlier messages, sent in this many minutes before the source, each cut to this many characters. */
export const earlierLimit=6,earlierMinutes=60,earlierCharacters=300;
const messageKinds=['message','edited_message','channel_post','edited_channel_post'];
const cut=(text:unknown):string|undefined=>{
  if(typeof text!=='string'||!text.trim())return undefined;
  const chars=Array.from(text.replace(/\s+/g,' ').trim());return chars.length<=earlierCharacters?chars.join(''):chars.slice(0,earlierCharacters-1).join('').trimEnd()+'…';
};
/** An earlier message as learning reads it: who sent it and its words, cut short; nothing else of its payload. */
function briefEarlier(value:any,derivatives:{value:unknown}[]):any {
  const brief:any={},text=cut(value?.text);if(text)brief.text=text;
  for(const kind of messageKinds) {
    const message=value?.payload?.[kind];if(!message||typeof message!=='object')continue;
    const from=message.from&&typeof message.from==='object'?Object.fromEntries(['id','first_name','last_name','username'].filter(key=>message.from[key]!==undefined).map(key=>[key,message.from[key]])):undefined;
    const words=cut(message.text),caption=cut(message.caption);
    brief.payload={[kind]:{...from?{from}:{},...words?{text:words}:{},...caption?{caption}:{}}};break;
  }
  for(const derivative of derivatives){const words=cut((derivative.value as any)?.text);if(words)derivative.value={...(derivative.value as object),text:words};}
  return brief;
}
/**
 * What the owner's notes review asks of prepare (ADR-0257). `admit` says whether a related message, or the evidence of a
 * rule, may go into the owner's notes; one it refuses is left out, and so are the rules resting on it and any quote of
 * it. `admitPinned` asks the same of the message a pin carries, by its own author; one it refuses is taken out of the
 * pin, which stays. `not_learned` takes it out too, but not as left out for its sender: Nocheh's own card, notice or
 * reminder is not learned. `admitQuoted` asks the same of the message a quote repeats part of, even one never archived
 * (another bot's, or one in a chat this review does not read); one it refuses is taken out of the message quoting it,
 * which stays. `admitPinnedQuote` asks the same of the message a quote inside a pinned message repeats part of; one it
 * refuses is taken out of the pinned message, which stays. Either says `not_traced` for a quote the archive holds nothing
 * to judge by: it is taken out the same way, and counted as not traced (`quote_not_traced`), not as left out for a
 * sender. `collect` gets the ids left out (a pin's or a quote's own id
 * when only what it carried was), the rules kept, the ids of the rules left out with them, `bare_reaction` when the
 * source is a reaction to a message that was left out, `empty_pin` when the source is a pin of Nocheh's card, notice or
 * reminder, or of Nocheh's message not archived yet, with nothing else in it, and each kept rule's recorded inputs
 * (`inputs`: the source ids of its stored dependencies, by rule id). Honcho passes none and interpretations only
 * `collect`, so they learn from everyone's messages, as before, other bots' included. `admitHeld` names the places
 * (heldKey) of what a message holds that may go in (heldBy: a message it embeds, by its own author, a poll option, by who
 * added it), and apart from them the places of the quotes inside embedded messages the archive holds nothing to judge
 * by (`untraced`); everything else it holds is taken out of it, which stays. For every caller a pin loses Nocheh's card,
 * notice or reminder, and Nocheh's own account's message the archive does not hold as Nocheh's learned one (not archived
 * yet, or a forward of one); a quote of Nocheh's own words is left out of the message quoting it, and out of a message a
 * pin carries (NoteSourceRepository.carried, ADR-0256, ADR-0257); and a message embeds is kept, labelled by the class
 * of the message holding it, except Nocheh's own words (nochehHeld), which go, and a quote inside one that can't be
 * traced through the archive (carried: `untraced`), which goes too and is counted (`quote_not_traced`; `collect` gets
 * its message's id in `untraced`, once, as for every quote counted as not traced).
 */
export interface LearningContextOptions {
  /** Facts learning reads the source with the few messages before it in its own conversation (ADR-0372). Honcho's records
   *  never ask: what they hold stays the message's own, and Honcho reads the earlier ones itself. */
  earlier?:boolean;
  /** Facts learning reads a photo album as one message: the album's other parts go with the source (ADR-0377). */
  album?:boolean;
  admit?:(reference:SourceReference)=>Promise<boolean>;
  admitPinned?:(reference:SourceReference)=>Promise<boolean|'not_learned'>;
  admitQuoted?:(reference:SourceReference)=>Promise<boolean|'not_traced'>;
  admitPinnedQuote?:(reference:SourceReference)=>Promise<boolean|'not_traced'>;
  admitHeld?:(reference:SourceReference)=>Promise<{admitted:ReadonlySet<string>;untraced:ReadonlySet<string>}>;
  collect?:{dropped:string[];versions:InterpretationVersion[];refused:string[];bare_reaction:boolean;empty_pin?:boolean;inputs:Map<string,string[]>;untraced?:string[]};
}
export class LearningContextRepository {
  constructor(readonly access:SourceAccessRepository,readonly guards:GuardRepository,readonly learned:LearnedMemoryRepository,
    readonly selections:SelectionRepository,readonly projects:ProjectRepository,readonly entities:EntityRepository){}

  /** Whether a message's recordings without a transcript may still get one: a recording not read yet, or one archived
   *  until a voice provider has a key. One whose reading says why it has none (no speech, no sound, too large) is learned
   *  without it (ADR-0350). */
  private async awaitsTranscript(event:string,artifacts:string[]):Promise<boolean> {
    const settled=(await this.access.stores.derived.query(`SELECT s.artifact_id,d.content FROM derivative_selections s
      JOIN derivative_selection_revisions r ON r.selection_id=s.id AND r.revision=s.active_revision
      JOIN derived_artifacts d ON d.id=r.derived_id
      WHERE s.event_id=$1 AND s.kind='extraction_status' AND s.artifact_id=ANY($2::text[])`,[event,artifacts])).rows;
    return artifacts.some(id=>!settled.some(row=>row.artifact_id===id&&!ARCHIVED.includes((row.content as Buffer).toString())));
  }

  /** Whether a learned fact rests on any revision of the message `object`: a message's own facts are never its rules. */
  async restsOn(version:Pick<InterpretationVersion,'evidence'>,object:string):Promise<boolean> {
    return !!(await this.access.stores.archive.query(`SELECT 1 FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id
      WHERE o.event_id=ANY($1::text[]) AND r.object_id=$2 LIMIT 1`,[version.evidence.map(e=>e.id),object])).rowCount;
  }
  /** A fact from another message that already holds what a new explicit fact or convention says (ADR-0358): an active one
   *  in the same scope and kind group under the same subject, which this chat reads as it reads its rules, unless the new
   *  one names it among its conflicts. */
  async restated(entry:string,value:Interpretation,context:Pick<PreparedLearningContext,'space'|'source_object'>,binding:GuardBinding):Promise<string|null> {
    const same=await this.learned.sameSubject(entry,value);
    if(same.some(id=>value.conflicts.includes(id)))return null;
    const principal=this.access.principal(context.space);
    for(const id of same)try {
      const version=await this.learned.read(principal,id,binding,async reference=>await this.access.canLearn(reference,binding)&&await this.access.canRead(principal,reference,binding));
      if(version.author==='owner'||!await this.restsOn(version,context.source_object))return id;
    } catch(error){if(!(error instanceof HttpError&&['learned_memory_not_found','memory_refresh_required'].includes(error.code)))throw error;}
    return null;
  }

  /** The Facts an earlier text of this edited message gave (ADR-0363): active automatic Facts of every kind whose current
   *  wording came from learning an earlier revision of the message, neither written by the owner nor imported. A Fact
   *  that learning of another message has revised since rests on that message and stays. An edit replaces the others,
   *  as it replaces the message's earlier text in Honcho (ADR-0357). */
  async editedAway(source:SourceReference):Promise<{id:string;revision:number;value:Interpretation}[]> {
    const revisions=await this.access.retirements?.revisions(source.id)??[],at=revisions.indexOf(source.id);
    if(at<1)return [];
    const jobs=(await this.access.stores.control.query("SELECT id FROM interpretation_jobs WHERE source_reference->>'id'=ANY($1::text[])",
      [revisions.slice(0,at)])).rows.map(row=>row.id as string);
    if(!jobs.length)return [];
    const rows=(await this.access.stores.derived.query(`SELECT e.id,e.active_revision,d.content,d.provenance
      FROM learned_entries e JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision JOIN derived_artifacts d ON d.id=v.derived_id
      WHERE NOT v.retired AND v.author<>'owner' AND NOT e.imported AND split_part(v.operation_id,':',1)=ANY($1::text[]) ORDER BY e.id LIMIT 30`,[jobs])).rows;
    return rows.map(row=>{
      const {quote:_,...learning}=row.provenance.learning;
      return {id:row.id as string,revision:Number(row.active_revision),value:{...learning,text:(row.content as Buffer).toString(),conflicts:[],evidence:[source]}};
    });
  }

  /** The saved claims a learning question lists (ADR-0358): about the speaker, the participants, the owner and the
   *  people and projects here, those resting on these messages (any revision of them) first (ADR-0372). */
  async claimsAbout(entities:Omit<PreparedLearningContext['entities'],'waiting'|'claims'|'facts'>,events:string[],principal:ReturnType<SourceAccessRepository['principal']>,
    binding:GuardBinding):Promise<SavedClaim[]> {
    const about=[entities.speaker,entities.project,...entities.mentioned_projects,...entities.mentioned_people,entities.owner,...(entities.participants??[]),
      ...(entities.usernames??[])].filter(item=>!!item).map(item=>item!.id);
    const revisions=(await Promise.all(events.map(async id=>await this.access.retirements?.revisions(id)??[]))).flat();
    return this.entities.savedClaims(principal,about,binding,30,[...events,...revisions]);
  }
  /** The claims a learning question lists, as they are when it is asked: one chat learns one message at a time, so
   *  this lists what the one before it saved (ADR-0372). */
  async claimsNow(context:Pick<PreparedLearningContext,'space'|'entities'|'observations'>,binding:GuardBinding):Promise<SavedClaim[]> {
    return this.claimsAbout(context.entities,context.observations.map(item=>item.source.id),this.access.principal(context.space),binding);
  }
  /** The newest active Facts of this chat and its project that are not rules, as this chat reads them, at most `limit`
   *  (ADR-0366): automatic guesses (not explicit, not conventions), which are never given as rules. Facts resting on
   *  this very message are listed too, first, so a message learned again, alone or in another batch, revises them however
   *  many newer guesses the chat holds (ADR-0379). */
  async savedFacts(context:Pick<PreparedLearningContext,'space'|'organization_context'|'rule_ids'|'observations'>,binding:GuardBinding,limit=30):Promise<SavedFact[]> {
    const project=context.organization_context?.assignment?.project_id??null,principal=this.access.principal(context.space);
    // The messages being learned, any revision of them, as savedClaims puts its claims first (ADR-0372).
    const events=context.observations.map(item=>item.source.id),revisions=(await Promise.all(events.map(async id=>await this.access.retirements?.revisions(id)??[]))).flat();
    const rows=(await this.access.stores.derived.query(`SELECT e.id FROM learned_entries e JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision
      JOIN derived_artifacts d ON d.id=v.derived_id WHERE NOT v.retired AND v.author='honcho' AND e.kind<>'convention' AND NOT e.imported
      AND coalesce(d.provenance->'learning'->>'uncertainty','')<>'explicit' AND NOT (e.id=ANY($3::text[]))
      AND ((e.scope_kind='conversation' AND e.scope_id=$1) OR (e.scope_kind='project' AND e.scope_id=$2))
      ORDER BY EXISTS(SELECT 1 FROM jsonb_array_elements(v.evidence) x WHERE x->>'id'=ANY($4::text[])) DESC,v.created_at DESC,e.id LIMIT 60`,
      [context.space,project,context.rule_ids,[...new Set([...events,...revisions])]])).rows,facts:SavedFact[]=[];
    for(const row of rows) {
      if(facts.length>=limit)break;
      try {
        const version=await this.learned.read(principal,row.id,binding,async reference=>await this.access.canLearn(reference,binding)&&await this.access.canRead(principal,reference,binding));
        facts.push({kind:version.kind,subject:version.subject,text:version.text});
      } catch(error){if(!(error instanceof HttpError&&['learned_memory_not_found','memory_refresh_required'].includes(error.code)))throw error;}
    }
    return facts;
  }

  /**
   * Up to earlierLimit people's messages sent in the earlierMinutes before the source, in its own chat or topic, oldest
   * first, that this learning may read and learn from (hidden ones, and those someone not allowed there sent in the
   * owner's notes review, are left out). Each message once, at its newest version from before the source; none for a
   * source without Telegram's own time (ADR-0372).
   */
  private async earlier(source:SourceReference,space:string,principal:Reader,binding:GuardBinding,options:LearningContextOptions,taken:ReadonlySet<string>):Promise<SourceReference[]> {
    const rows=(await this.access.stores.archive.query(`WITH own AS (SELECT to_timestamp(e.occurred_at::bigint) AS at,e.received_at,r.object_id FROM events e
        JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id WHERE e.id=$1 AND e.occurred_at ~ '^[0-9]{1,12}$' LIMIT 1)
      SELECT id,revision,payload_hash FROM (SELECT DISTINCT ON (r.object_id) e.id,e.revision,e.payload_hash,e.payload,e.received_at,to_timestamp(e.occurred_at::bigint) AS at
        FROM own,events e JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
        WHERE e.scope=ANY($2::text[]) AND ${chatUpdateSql('e')} AND e.origin<>'generated' AND e.occurred_at ~ '^[0-9]{1,12}$' AND r.object_id<>own.object_id
          AND to_timestamp(e.occurred_at::bigint)>own.at-make_interval(mins=>$3)
          AND (to_timestamp(e.occurred_at::bigint)<own.at OR to_timestamp(e.occurred_at::bigint)=own.at AND e.received_at<own.received_at)
        ORDER BY r.object_id,e.received_at DESC,e.id DESC) latest
      WHERE convert_from(payload,'UTF8')::jsonb ?| $4::text[] ORDER BY at DESC,received_at DESC,id DESC LIMIT $5`,
      [source.id,archiveScopes([space]),earlierMinutes,messageKinds,earlierLimit*4])).rows;
    const kept:SourceReference[]=[];
    for(const row of rows) {
      if(kept.length>=earlierLimit)break;
      const reference:SourceReference={store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash};
      if(taken.has(reference.id)||await this.access.space(reference)!==space)continue;
      if(!(await this.access.canLearn(reference,binding)&&await this.access.canRead(principal,reference,binding)))continue;
      if(options.admit&&!await options.admit(reference))continue;
      kept.push(reference);
    }
    return kept.reverse();
  }

  async prepare(source:SourceReference,binding:GuardBinding,options:LearningContextOptions={}):Promise<PreparedLearningContext> {
    const space=await this.access.space(source);
    if(!space)throw new HttpError(409,'learning_context_pending');
    if(!await this.access.canLearn(source,binding))throw new HttpError(403,'learning_consent_required');
    const observed=await this.access.relationships.describe(source),principal=this.access.principal(space);
    const audience=observed.audience;
    // Relations within this very conversation only (its Nocheh chat or topic, ADR-0252), never its group's others.
    const relations=await this.access.relationships.context(source,audience?{kind:'recall',scope:{space,group:null}}:{kind:'owner'},30);
    const references=new Map([[source.id,source]]),limitations:string[]=[],dropped=new Set<string>(),targets=new Set<string>(),reacted=new Set<string>(),repliedTo=new Map<string,string>();
    for(const target of relations.targets) {
      if(target.unresolved)limitations.push('target_not_observed');
      if(target.next)limitations.push('target_history_truncated');
      for(const reference of target.references){targets.add(reference.id);if(target.kind==='reaction_to')reacted.add(reference.id);if(target.kind==='reply_to')repliedTo.set(reference.id,target.identity.external_id);}
      const activity=await this.access.relationships.activity(target.identity,'',30);
      if(activity.next)limitations.push('activity_history_truncated');
      for(const reference of [...target.references,...activity.references]) {
        if(references.size>=30){limitations.push('evidence_limit');break;}
        if(!(await this.access.canLearn(reference,binding)&&await this.access.canRead(principal,reference,binding)))limitations.push('target_context_not_permitted');
        // What someone not allowed there sent is left out of the owner's notes review, without taking one of the 30 places.
        else if(options.admit&&!references.has(reference.id)&&!await options.admit(reference)){limitations.push('sender_not_allowed');dropped.add(reference.id);}
        else references.set(reference.id,reference);
      }
    }
    // A photo album is one message to learn: its other parts are read with it, each as its own evidence, so a caption shared
    // by every photo is learned once (ADR-0377). They come before the earlier messages, which then leave them out.
    const album:string[]=[];
    if(options.album)for(const part of (await this.albumParts(source,binding)).parts) {
      if(references.has(part.id))continue;
      if(references.size>=30){limitations.push('evidence_limit');break;}
      if(!await this.access.canRead(principal,part,binding)){limitations.push('target_context_not_permitted');continue;}
      references.set(part.id,part);album.push(part.id);
    }
    // The messages just before it, to read it by (ADR-0372); within the same 30 places as everything else.
    const earlier=options.earlier?(await this.earlier(source,space,principal,binding,options,new Set(references.keys()))).slice(0,Math.max(0,30-references.size)):[];
    for(const reference of earlier)references.set(reference.id,reference);
    const earlierIds=new Set(earlier.map(reference=>reference.id));
    // A quote repeats part of the message replied to, so it goes when that message was left out.
    const unquote=[...dropped].some(id=>targets.has(id));
    const dependencies:PreparedDependency[]=[],evidence:LearningEvidence[]=[],observations:PreparedLearningContext['observations']=[],unpinned:string[]=[],unquoted:string[]=[],unheld:string[]=[],
      untraced:string[]=[];
    let emptyPin=false,topicRoot:string|null=null;
    for(const reference of references.values()) {
      const id='events:'+reference.id,guarded=await this.guards.read(id,binding),value=guarded.value as any;
      dependencies.push({source_id:id,revision:guarded.revision,value_hash:digest(canonical(value))});
      const derivatives:PreparedLearningContext['observations'][number]['derivatives']=[],texts=[String(value.text??'')];
      const selected=(await this.access.stores.derived.query(`SELECT artifact_id,kind FROM derivative_selections WHERE event_id=$1
        AND kind IN ('transcript','extracted_text') AND active_revision IS NOT NULL ORDER BY id LIMIT 31`,[reference.id])).rows;
      if(selected.length>30)throw new HttpError(409,'learning_derivative_limit');
      const media=(await this.access.stores.archive.query('SELECT id FROM artifacts WHERE event_id=$1 AND kind=ANY($2::text[])',[reference.id,RECORDINGS])).rows;
      const unheard=media.map(m=>m.id as string).filter(id=>!selected.some(s=>s.artifact_id===id&&s.kind==='transcript'));
      if(unheard.length&&await this.awaitsTranscript(reference.id,unheard))throw new HttpError(409,'derivative_selection_pending');
      for(const selection of selected) {
        const current=await this.selections.current(reference.id,selection.artifact_id,selection.kind,binding);
        dependencies.push({source_id:'derived_artifacts:'+current.id,revision:current.guard_revision,value_hash:digest(canonical(current.value)),
          selection:{id:selectionId(reference.id,selection.artifact_id,selection.kind),revision:current.revision}});
        derivatives.push({kind:selection.kind,id:current.id,value:current.value});texts.push(String((current.value as any).text??''));
      }
      // Nested replies can contain another topic's text. Resolve their independent
      // source references instead of smuggling embedded target content into this scope.
      const scoped=structuredClone(value);
      for(const kind of ['message','edited_message','channel_post','edited_channel_post'])if(scoped.payload?.[kind]) {
        const message=scoped.payload[kind];
        const carried=message.quote||message.pinned_message||embeddedMessages(message).length?(await this.entities.sources.carried([reference.id])).get(reference.id):undefined;
        // Every message in a forum topic replies to the topic's first message, so that one is not what the source answers.
        if(reference.id===source.id){const root=telegramTopicId(message);if(root!==undefined&&root!==null)topicRoot=String(root);}
        delete message.reply_to_message;delete message.external_reply;
        // A pinned message carries its own reply too, with the words of the message it answers (a poll, a contact), and so
        // would a message it embeds, though Telegram leaves that reply out.
        if(message.pinned_message&&typeof message.pinned_message==='object'){delete message.pinned_message.reply_to_message;delete message.pinned_message.external_reply;}
        for(const item of embeddedMessages(message,true)){delete item.message.reply_to_message;delete item.message.external_reply;}
        // A quote of Nocheh's own words, learned or not, is never the sender's: it goes, and the sender's own words stay. A
        // learned message is evidence of its own; a card, notice or reminder is not learned, and Nocheh's own account's
        // message the archive does not hold as Nocheh's (not archived yet, or a forward of one) is cut as a card is.
        // Another bot's message is someone else's, and its quote stays, as anyone else's does, except in the owner's notes
        // review, where a quote of what someone not allowed there wrote goes, another bot's included, archived or not.
        // A quote cut there is counted by why: the sender of the message it is from is not allowed there (false), or
        // nothing in the archive tells whose words it repeats (`not_traced`).
        const leftOut=(verdict:boolean|'not_traced')=>{
          if(verdict===false){limitations.push('sender_not_allowed');unquoted.push(reference.id);}
          else if(verdict==='not_traced'){limitations.push('quote_not_traced');untraced.push(reference.id);}
        };
        const quoted=!message.quote||unquote||carried?.quote||!options.admit||!options.admitQuoted?true:await options.admitQuoted(reference);
        if(unquote||carried?.quote||quoted!==true)delete message.quote;
        leftOut(quoted);
        // A pin carries the message it pinned whole. Nocheh's own card, notice or reminder stays out of everything learned
        // from it, whoever pinned it, and so does Nocheh's own account's message the archive does not hold as Nocheh's
        // (carried: `bot`); what someone not allowed there wrote, another bot's message included, stays out of the owner's
        // notes review only. A quote inside the pinned message goes as a quote does: Nocheh's words for everyone, and in
        // the owner's notes review a quote of what someone not allowed there wrote (admitPinnedQuote).
        const pinned:boolean|'not_learned'=!message.pinned_message?true:carried?.pinned==='unlearned'||carried?.pinned==='bot'?'not_learned':
          options.admit&&options.admitPinned?await options.admitPinned(reference):true;
        if(pinned!==true)delete message.pinned_message;
        else if(carried?.pinned_quote&&message.pinned_message&&typeof message.pinned_message==='object')delete message.pinned_message.quote;
        // In the owner's notes review, a quote inside the pinned message goes when what it quotes is by someone not
        // allowed there, or can't be told; the pin and the pinned message's own words stay.
        else if(options.admit&&options.admitPinnedQuote&&message.pinned_message?.quote) {
          const kept=await options.admitPinnedQuote(reference);
          if(kept!==true)delete message.pinned_message.quote;
          leftOut(kept);
        }
        if(pinned===false){limitations.push('sender_not_allowed');unpinned.push(reference.id);}
        // A message it embeds stays, as a pin's does, and the message is labelled as holding someone else's words unless it
        // is the sender's own (SourceFacts.held): the checklist a service message reports on, a giveaway's or suggested
        // post's message, a poll's, or one in a field Telegram adds later. Nocheh's own words in one go for everyone
        // (carried: `held`), and so does a quote inside one that can't be traced through the archive, counted as such
        // (carried: `untraced`). In the owner's notes review, what someone not allowed there wrote, or what can't be told,
        // goes too and is counted: a message it embeds by its own author, the quote inside one by the message it is from,
        // a poll option by who added it, and a deleted option's text, whose adder Telegram does not name (admitHeld). A
        // quote there that the archive holds nothing to judge by is counted as not traced (admitHeld: `untraced`), not as
        // left out for a sender.
        const held=heldBy(message);
        if(held.length) {
          const nocheh=new Set(carried?.held??[]),unknown=new Set(carried?.untraced??[]),judged=options.admit&&options.admitHeld?await options.admitHeld(reference):null;
          const cut:Held[]=[];let refused=false,untold=false;
          for(const item of held) {
            // What is inside something already cut goes with it; a deleted option loses only its text.
            if(cut.some(outer=>outer.kind!=='deleted_option'&&heldWithin(item.path,outer.path)))continue;
            const place=heldKey(item.path);
            if(nocheh.has(place))cut.push(item);
            else if(unknown.has(place)||judged?.untraced.has(place)){cut.push(item);untold=true;}
            else if(judged&&!judged.admitted.has(place)){cut.push(item);refused=true;}
          }
          cutHeld(message,cut);
          if(refused){limitations.push('sender_not_allowed');unheld.push(reference.id);}
          if(untold){limitations.push('quote_not_traced');untraced.push(reference.id);}
        }
        // The source itself, a pin of only Nocheh's card or of Nocheh's message not archived yet, leaves nothing to review.
        if(pinned==='not_learned'&&reference.id===source.id&&!texts.some(text=>text.trim())&&!derivatives.length)emptyPin=true;
      }
      if(earlierIds.has(reference.id)) {
        const brief=briefEarlier(scoped,derivatives);
        observations.push({source:reference,value:brief,derivatives});
        evidence.push({reference,text:[cut(value.text)??'',...derivatives.map(item=>String((item.value as any)?.text??''))].join('\n'),space});
        continue;
      }
      observations.push({source:reference,value:scoped,derivatives});evidence.push({reference,text:texts.join('\n'),space});
    }
    const effective=await this.projects.effective(space),project=effective.project,projects=[];
    if(project?.state==='active') {
      projects.push({id:project.id,name:project.name,revision:project.revision});
      const duplicate=(await this.access.stores.control.query("SELECT id,revision FROM projects WHERE id<>$1 AND name=$2 AND state='active' LIMIT 1",[project.id,project.name])).rows[0];
      if(duplicate)projects.push({id:duplicate.id,name:project.name,revision:duplicate.revision});
    }
    const all=(await this.access.stores.control.query("SELECT id,name,description,state,revision FROM projects WHERE state='active' ORDER BY id LIMIT 101")).rows;
    if(all.length>100)limitations.push('project_catalog_limit');
    const corpus=(evidence.find(item=>item.reference.id===source.id)?.text??'').toLocaleLowerCase(),mentioned=[];
    // A project is found by its name or by any other name the owner confirmed for it. A name
    // that more than one project uses names none of them.
    const catalog=all.slice(0,100),aliases=await this.entities.projectAliases(catalog.map(candidate=>candidate.id)),owners=new Map<string,Set<string>>();
    const names=(candidate:{id:string;name:string})=>[...new Set([...(candidate.name.trim()?[candidate.name.toLocaleLowerCase()]:[]),
      ...(aliases.get(candidate.id)??[]).map(alias=>alias.toLocaleLowerCase()).filter(alias=>alias.trim())])];
    for(const candidate of catalog)for(const name of names(candidate))owners.set(name,(owners.get(name)??new Set()).add(candidate.id));
    for(const candidate of catalog)if(candidate.id!==project?.id) {
      const used=names(candidate).filter(name=>corpus.includes(name));if(!used.length)continue;
      if(used.some(name=>owners.get(name)!.size===1)){projects.push({id:candidate.id,name:candidate.name,revision:candidate.revision});mentioned.push(candidate);}
      else limitations.push('ambiguous_project_reference');
    }
    const local=await this.entities.context(source,mentioned,corpus),waiting=await this.entities.waiting(principal,binding);
    if(waiting.partial)limitations.push('waiting_suggestion_limit');
    const people=await this.entities.knownPeople(evidence.map(item=>item.reference),local.speaker,corpus);
    // What is already saved about the people and projects here, so learning leaves out what one already says (ADR-0358).
    const claims=await this.claimsAbout({...local,...people},[...references.keys()],principal,binding);
    const entities={...local,...people,waiting:waiting.waiting,...claims.length?{claims}:{}};
    const candidates=(await this.access.stores.derived.query(`SELECT e.id,v.dependencies,g.active_revision AS rule_guard_revision,r.author AS rule_guard_author
      FROM learned_entries e JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision
      LEFT JOIN guard_sources g ON g.id='derived_artifacts:'||v.derived_id
      LEFT JOIN guard_revisions r ON r.source_id=g.id AND r.revision=g.active_revision WHERE e.active_revision IS NOT NULL AND
      ((scope_kind='conversation' AND scope_id=$1) OR (scope_kind='project' AND scope_id=$2))
      ORDER BY v.author='owner' DESC,e.kind='convention' DESC,v.created_at DESC,e.id LIMIT 101`,[space,project?.state==='active'?project.id:null])).rows;
    // A busy chat keeps learning past 100 rules: the owner's own rules, then conventions, then the newest are kept.
    if(candidates.length>100){candidates.pop();limitations.push('rule_catalog_limit');}
    const versions:InterpretationVersion[]=[],ruleInputs=new Map<string,LearningRuleInput>(),refused=new Set<string>(),unread:string[]=[];
    const recorded=new Map<string,string[]>();
    for(const candidate of candidates)try {
      const version=await this.learned.read(principal,candidate.id,binding,async reference=>{
        if(!(await this.access.canLearn(reference,binding)&&await this.access.canRead(principal,reference,binding)))return false;
        // A rule resting on what someone not allowed there sent stays out of the owner's notes review with it.
        if(options.admit&&!await options.admit(reference)){refused.add(candidate.id);return false;}
        return true;
      });
      if(version.author!=='owner'&&version.kind!=='convention'&&version.uncertainty!=='explicit')continue;
      if(version.author!=='owner'&&await this.restsOn(version,observed.object_id))continue;
      versions.push(version);
      // What code recorded the rule was learned from, whatever the model cited of it.
      recorded.set(version.id,Array.isArray(candidate.dependencies)?candidate.dependencies.map((dependency:any)=>String(dependency?.source_id??'')):[]);
      // Generated wording and model-chosen rule identities are not new evidence.
      // Automatic guidance changes only when its authorized source inputs change.
      const inputs:LearningRuleInput[]=version.author==='owner'?
        [{kind:'owner',id:version.id,revision:version.revision,text:version.text}]:
        (candidate.dependencies as PreparedDependency[]).map(dependency=>({kind:'source',dependency}));
      if(version.author!=='owner'&&binding.mode==='on'&&candidate.rule_guard_author==='owner')
        inputs.push({kind:'owner_guard',id:version.id,revision:candidate.rule_guard_revision,text:canonical(version)});
      for(const input of inputs)ruleInputs.set(canonical(input),input);
    } catch(error) {
      if(error instanceof HttpError&&['learned_memory_not_found','memory_refresh_required'].includes(error.code)){if(refused.has(candidate.id)){limitations.push('rule_sender_not_allowed');unread.push(candidate.id);}continue;}
      throw error;
    }
    if(options.collect) {
      options.collect.dropped.push(...new Set([...dropped,...unpinned,...unquoted,...unheld]));options.collect.versions.push(...versions);options.collect.refused.push(...unread);
      options.collect.untraced?.push(...new Set(untraced));
      for(const [id,inputs] of recorded)options.collect.inputs.set(id,inputs);
      // A reaction left with nothing it reacts to says nothing the owner's notes could use, nor does a pin of a card alone.
      options.collect.bare_reaction=[...reacted].some(id=>dropped.has(id))&&![...reacted].some(id=>references.has(id));
      options.collect.empty_pin=emptyPin&&references.size===1;
    }
    // The payload loses its reply link above, so Facts learning is told which messages the source answers.
    const replied=options.earlier?[...repliedTo].filter(([id,message])=>id!==source.id&&message!==topicRoot&&references.has(id)).map(([id])=>id):[];
    const sent=options.earlier?await this.sent([...references.keys()]):undefined;
    await this.guards.assertCurrent(binding);
    return {source,source_object:observed.object_id,space,binding,evidence,dependencies,observations,
      organization_context:{assignment:{space_id:space,project_id:project?.id??null,revision:effective.own_assignment?.revision??0,inherited:effective.inherited,
        ...(parentSpace(space)?{follows_group:parentSpace(space)!}:{})},projects:projects.map(p=>({id:p.id,name:p.name,revision:p.revision}))},
      rules:applicableInterpretations(versions),rule_ids:versions.map(v=>v.id),rule_inputs:[...ruleInputs.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,v])=>v),projects,entities,
      ...earlier.length?{earlier:earlier.map(reference=>reference.id)}:{},...album.length?{album}:{},...replied.length?{replied_to:replied}:{},...sent?{sent}:{},limitations:[...new Set(limitations)]};
  }

  /** When each of these messages was sent, as Telegram dated it (else when Nocheh saved it), in the owner's time zone;
   *  none when no message has a time. */
  private async sent(ids:string[]):Promise<{time_zone:string;at:Record<string,string>}|undefined> {
    const [zone,rows]=await Promise.all([ownerTimeZone(this.access.stores.control),
      this.access.stores.archive.query('SELECT id,kind,occurred_at,received_at FROM events WHERE id=ANY($1::text[])',[ids])]);
    const at:Record<string,string>={};
    for(const row of rows.rows as {id:string;kind:string;occurred_at:string|null;received_at:Date|null}[]) {
      const label=sentLabel(sourceMoment(row).moment,zone);if(label)at[row.id]=label;
    }
    return Object.keys(at).length?{time_zone:zone,at}:undefined;
  }

  /** The parts of the source's Telegram photo album that may be learned, in Telegram's order, the source among them; none
   *  when it is not part of an album. The first is the album's lead: only it asks for learning, for the whole album
   *  (ADR-0377). `settling` says a part is so new that more may still be on the way. */
  async albumParts(source:SourceReference,binding:GuardBinding):Promise<{parts:SourceReference[];settling:boolean}> {
    const members=await albumMembers(this.access.stores.archive,source.id);
    if(members.length<2)return {parts:[],settling:false};
    const rows=new Map((await this.access.stores.archive.query('SELECT id,revision,payload_hash FROM events WHERE id=ANY($1::text[])',
      [members.map(member=>member.id)])).rows.map(row=>[String(row.id),row]));
    const parts:SourceReference[]=[];
    for(const member of members) {
      const row=rows.get(member.id);if(!row)continue;
      const reference:SourceReference={store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash};
      if(await this.access.canLearn(reference,binding))parts.push(reference);
    }
    return {parts,settling:members.some(member=>member.age_ms<albumSettleMs)};
  }
}
