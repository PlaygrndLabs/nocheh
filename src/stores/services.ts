import {boundReader,type Reader} from '../access.js';
import {OwnerAutonomyRepository} from './owner-autonomy.js';
import {NotionRepository} from './notion.js';
import {SheetsRepository} from './sheets.js';
import {ChatToolSettingsRepository} from './chat-tools.js';
import {TaskRepository,type TaskActor,type TaskView} from './tasks.js';
import {TaskReadRepository,type Sender} from './task-reads.js';
import {TaskMessageRepository} from './task-messages.js';
import {TaskRewordRepository} from './task-rewords.js';
import {TaskUpdateCards} from './task-update-cards.js';
import {TaskStatusRepository} from './task-status.js';
import {TaskCommands} from './task-commands.js';
import {TaskCodeRepository} from './task-code.js';
import {GithubPullRepository} from './github-pulls.js';
import {readSetGroups,readSetOf,recallScope,servedGroups} from '../spaces.js';
import {memberTaskViews as memberTaskViewsOf} from './member-task-views.js';
import {PromptRepository} from '../prompts.js';
import {TelegramChatRepository} from './telegram-chats.js';
import {TelegramTopicRepository} from './telegram-topics.js';
import {appAccount,isOwnerIn,ownerChat,settleChat,type AssistantPolicy} from '../assistant-policy.js';
import type {RuntimeCall} from '../runtime.js';
import {groupReplies,type GroupReplies} from '../telegram-addressing.js';
import type {Agent} from '../agent/agent.js';
import type {MemoryEngine} from '../memory/engine.js';
import {namedParticipants} from '../memory/named-participants.js';
import {modelSourceWords} from '../source-labels.js';
import type {StorePools} from './connections.js';
import {ArchiveRepository} from './archive.js';
import {OperationRepository} from './operations.js';
import {DerivedRepository} from './derived.js';
import {GeneratedCaptureRepository} from './generated-capture.js';
import {CaptureCoordinator} from './capture.js';
import {GuardRepository} from './guards.js';
import {AttachmentRepository} from './attachments.js';
import {SelectionRepository} from './selections.js';
import {ReprocessingRepository,archivedVoice,documentExtraction,voiceTranscription,type DerivationEngine} from './reprocessing.js';
import {PreparationRepository} from './preparation.js';
import {SourceAccessRepository} from './access.js';
import {KeyRepository} from './keys.js';
import {SourceRepository} from './retrieval.js';
import {ProjectRepository,SharingPolicyRepository} from './projects.js';
import {LearnedMemoryRepository} from './learned.js';
import {LearningContextRepository} from './learning-context.js';
import {ContextualLearningRepository} from './learning-engine.js';
import {MemoryProvenanceRepository} from './memory-provenance.js';
import {PreparedContextRepository} from './prepared-context.js';
import {HttpError} from '../http.js';
import {RuntimeTurnRepository} from './turns.js';
import {assistantPeer,NativeMemoryRepository} from './native-memory.js';
import {OwnerOriginals} from './owner-originals.js';
import {MemoryDashboard} from './memory-dashboard.js';
import {NativeReviewRepository} from './native-review.js';
import {SharingContentRepository} from './sharing.js';
import {ImportRepository} from './imports.js';
import {LegacyImportRepository} from './legacy-import.js';
import {SourcePortabilityRepository} from './source-portability.js';
import {DerivativePortabilityRepository} from './derivative-portability.js';
import {OwnerPortabilityRepository} from './owner-portability.js';
import {RuntimeConfigurationRepository} from './runtime-configuration.js';
import {ImportedNames} from './imported-names.js';
import {TelegramActionRepository} from './telegram-actions.js';
import {TelegramDispatchRepository} from './telegram-dispatch.js';
import {ActionContinuationRepository} from './action-continuations.js';
import {ControlledActionRepository} from './controlled-actions.js';
import {ControlledExecutionRepository} from './controlled-execution.js';
import {ActionCommandRepository} from './action-commands.js';
import {BrowserCaptureRepository} from './browser-capture.js';
import {BrowserRunRepository} from './browser-runs.js';
import {BrowserDeliveryRepository} from './browser-delivery.js';
import {ScheduledRunRepository} from './scheduled-runs.js';
import {ScheduleRepository,scheduleKey} from './schedules.js';
import {ActionBecause} from './action-because.js';
import {RuntimeProfileRepository} from './runtime-profiles.js';
import {EntityRepository,memoryPeopleNames} from './entities.js';
import {MemoryAccessRepository} from './memory-access.js';
import {MemoryMapRepository} from './memory-map.js';
import {SourceRetirementRepository} from './source-retirement.js';
import {ReactionStateRepository} from './reaction-state.js';
import {KnowledgeManagementRepository} from './knowledge-management.js';
import {OwnerSupervisionRepository} from './owner-supervision.js';
import {NoteSourceRepository} from './note-sources.js';
import {SourceTagRepository} from './source-tags.js';
import {BackgroundJobRepository} from './background-jobs.js';
import {MachineRepository} from './machines.js';
import {ChatSendRepository} from './chat-sends.js';
import {PrivateAnswerRepository} from './private-answers.js';
import {OwnerMemberAskRepository} from './owner-member-asks.js';
import {OwnerMemberAskTurns} from './owner-member-ask-turns.js';
import {ChatRepository} from './chats.js';
import {ChatAdds} from './chat-adds.js';
import {ScheduleNotices} from './schedule-notices.js';
import {chats as chatDirectory,type ChatApp} from '../chats.js';
import {freshMembers} from '../members.js';
import type {MemberRepository} from './member-api.js';
import {Members} from './members.js';

/** The same explicit repository composition is used by HTTP, workers and fixtures. */
export function storageServices(stores:StorePools,options:{dataDir:string;detectorVersion:string;policy:()=>AssistantPolicy;
  runtime:RuntimeCall;agent:Agent;memoryEngine:MemoryEngine;transcription?:DerivationEngine;serviceToken?:string;
  /** When groups get replies; the owner's setting from the environment unless given. */
  groupReplies?:GroupReplies}) {
  const archive=new ArchiveRepository(stores.archive),operations=new OperationRepository(stores.control),derived=new DerivedRepository(stores.derived,archive,operations);
  const guards=new GuardRepository(stores,archive),selections=new SelectionRepository(stores,guards),attachments=new AttachmentRepository(stores,archive,options.dataDir);
  const transcription=options.transcription??voiceTranscription(options.runtime),extraction=documentExtraction(options.runtime);
  // Voice notes archived before transcription was set up keep their readings; an earlier request still completes.
  const reprocessing=new ReprocessingRepository(stores,archive,derived,guards,options.dataDir,[transcription,extraction,...(options.transcription?[]:[archivedVoice()])]);
  const preparation=new PreparationRepository(attachments,reprocessing,guards,selections,transcription,extraction);
  const retirements=new SourceRetirementRepository(stores,archive,()=>{const owner=options.policy().owner_id;return owner==null?null:String(owner);});
  const reactions=new ReactionStateRepository(archive,stores.control);
  const access=new SourceAccessRepository(stores,archive,guards,options.policy,retirements,reactions);
  retirements.notLearned=reference=>access.notLearned(reference);
  const prepared=new PreparedContextRepository(derived,guards,async(principal,binding)=>{
    try {
      const captured=await archive.captured(principal.turnEvent!),source=captured.reference;
      // The turn's chat as another process recorded it a moment ago (a served group's new Telegram id after an upgrade):
      // this process, the security service included, reads it once its chat directory has looked again (ADR-0252).
      await settleChat(captured);
      if(!await access.canRead(principal,source,binding))throw new HttpError(403,'turn_source_denied');return source;
    } catch(error) {if(!(error instanceof HttpError)||error.code!=='source_not_found')throw error;}
    const operation=(await stores.control.query("SELECT * FROM content_operations WHERE id=$1 AND kind IN ('scheduled_trigger','background_run')",[principal.turnEvent])).rows[0];
    if(!operation||operation.scope!==principal.space)throw new HttpError(403,'turn_source_denied');
    const reference={store:'control' as const,kind:'operation' as const,id:operation.id,generation:operation.generation,input_hash:operation.input_hash};
    await operations.verify(reference);return reference;
  },options.detectorVersion);
  // One reader of where messages and notes came from, for reviews, Hermes's lookups, the Notes page, recall and Honcho.
  const noteSources=new NoteSourceRepository(stores,options.policy,access);
  const projects=new ProjectRepository(stores.control,servedGroups),entities=new EntityRepository(stores,access,projects,noteSources),sharing=new SharingPolicyRepository(stores.control),learned=new LearnedMemoryRepository(stores,archive,derived,guards);
  const contexts=new LearningContextRepository(access,guards,learned,selections,projects,entities),provenance=new MemoryProvenanceRepository(stores,archive,guards,options.memoryEngine);
  // Background learning marks its checks so reply checks get detector slots first.
  const detect=async(text:string,background=false)=>(await options.runtime('guard.detect',background?{text,priority:'background'}:{text})).literals;
  // Who · where · when for a search hit or an opened original, built by code and secret-checked together (ADR-0261).
  const tags=new SourceTagRepository(stores,access,noteSources,(principal,value,check)=>prepared.prepare(principal,value,check),detect,options.policy);
  const sources=new SourceRepository(access,attachments,selections,(principal,value)=>prepared.allow(principal,value),tags,learned);
  const turns=new RuntimeTurnRepository(access,prepared);
  // Nocheh's chat records (ADR-0252): what each captured Telegram original says of its chat, its topic and its people.
  const chats=new ChatRepository(stores,options.policy);
  const capture=new CaptureCoordinator(archive,stores.control,new GeneratedCaptureRepository(operations,derived),chats);
  // What is left to do once someone adds Nocheh to a group or removes it: leave, the card and the owner's notes (ADR-0253).
  const chatAdds=new ChatAdds(stores.control,options.policy,options.runtime,chats);
  // The owner's message when a reply set a schedule in their private chat, with Pause and Delete (ADR-0266).
  const scheduleNotices=new ScheduleNotices(stores.control,options.policy,options.runtime,options.agent,async(profile,job)=>{
    const version=(await stores.control.query<{version_id:string}>('SELECT version_id FROM workflow_schedules WHERE id=$1',[scheduleKey(profile,job)])).rows[0]?.version_id;
    const saved=version?await derived.checkpoint('schedule-prompt:'+version):undefined;
    return saved?saved.content.toString():null;
  });
  // Why each action ran, for its card and Inbox › History (ADR-0294).
  const actionBecause=new ActionBecause(stores.control,stores.archive,async version=>{
    const saved=await derived.checkpoint('schedule-definition:'+version);if(!saved)return null;
    const name=JSON.parse(saved.content.toString()).name;return {name:typeof name==='string'&&name.trim()?name:null};
  },async event=>jobs.runJob(event));
  const telegramActions=new TelegramActionRepository(stores,access,derived,guards,prepared,turns,options.runtime,detect);
  const memoryAccess=new MemoryAccessRepository(stores,access,derived,guards,prepared,entities,projects,telegramActions,detect);
  const memoryMap=new MemoryMapRepository(stores,memoryAccess);
  const ownerAutonomy=new OwnerAutonomyRepository(stores.control),notion=new NotionRepository(stores.control),sheets=new SheetsRepository(stores.control),prompts=new PromptRepository(stores.control,options.agent);
  const chatTools=new ChatToolSettingsRepository(stores.control,()=>ownerChat(options.policy()));
  const telegramTopics=new TelegramTopicRepository(stores.control);
  const telegramChats=new TelegramChatRepository(stores.control,options.runtime,chats);
  // Answer privately records: who asked, where, and the groups frozen at the tap (ADR-0249).
  const privateAnswers=new PrivateAnswerRepository(stores.control,options.policy);
  const controlledActions=new ControlledActionRepository(access,derived,guards,prepared,turns,detect);

  const schedules=new ScheduleRepository(access,derived,options.detectorVersion,detect);
  const sourcePortability=new SourcePortabilityRepository(capture,attachments),derivativePortability=new DerivativePortabilityRepository(stores,archive);
  const browserDelivery=new BrowserDeliveryRepository(options.dataDir,options.serviceToken??'');
  // Someone known only from an imported export is named by Telegram's own name for them (ADR-0351).
  // What memory reads back names people, never by their participant ids (ADR-0355).
  const namedEngine=namedParticipants(options.memoryEngine,ids=>memoryPeopleNames(stores,options.policy().owner_id??null,ids,
    {owner:modelSourceWords.by.owner,unnamed:modelSourceWords.origins.person}),{id:assistantPeer,name:'Nocheh'});
  const memory=new NativeMemoryRepository(contexts,derived,prepared,provenance,namedEngine,detect,noteSources,tags,
    new ImportedNames(stores,options.runtime,contexts.entities));
  // The owner's dashboard names original messages in the owner's words, a retired one only as retired (ADR-0261 step 4).
  const originals=new OwnerOriginals(stores.control,noteSources,retirements),memoryDashboard=new MemoryDashboard(stores,memory,originals,options.policy);
  const shared=new SharingContentRepository(access,derived,prepared,selections,learned,sharing,options.runtime,detect,options.serviceToken??'');
  const knowledge=new KnowledgeManagementRepository({stores,access,derived,guards,prepared,turns,learned,projects,entities,sharing,shared,memoryAccess,selections,detect});
  // The owner's asks about a member (step 4b): recorded only from a live owner-private turn, answered by their own worker.
  const memberAsks=new OwnerMemberAskRepository(stores.control,stores.archive,options.policy,principal=>knowledge.ownerTurn(principal));
  // The owner's private chat reaches every list; a group or topic in a project that project's whole list (ADR-0276).
  // Who wrote the message a group turn answers: the owner, or a member, by their Telegram name, with their account (a
  // chat_accounts id; null for the owner), which a reminder they set keeps (ADR-0255). A member is checked again here, at
  // each task call, against the member directory as of now (step 3): one paused, removed or switched off in this group
  // since the turn began gets 403 member_access_changed, so their turn in flight writes no task or reminder; a member
  // whose tasks are read only gets a read-only turn, which lists and reads but adds, changes, comments on and sets
  // reminders on nothing.
  // `reads` is auto update's own question (ADR-0403): a project's tasks follow what its group says, so an active
  // member's message counts whether or not they may talk to Nocheh there; nobody is answered by a read.
  const person=async(app:ChatApp,from:any,chat:string,reads:boolean):Promise<Sender>=>{
    if(from&&isOwnerIn(options.policy(),app,String(from.id)))return {actor:{kind:'owner'},account:null};
    const name=[from?.first_name,from?.last_name].filter(part=>typeof part==='string').join(' ').replace(/\s+/g,' ').trim().slice(0,100);
    const account=from?.id===undefined||from?.id===null?null:appAccount(app,String(from.id));
    const directory=await freshMembers();
    const group=chatDirectory().groupOf(chat);
    const allowed=reads?directory.memberOf(account)?.state==='active'&&group!==null&&chatDirectory().served(group):directory.talks(account,chat,chatDirectory());
    if(!account||!allowed)throw new HttpError(403,'member_access_changed');
    return {actor:name?{kind:'member',name}:{kind:'member'},account,...(directory.tasks(account)==='read'?{readOnly:true as const}:{})};
  };
  const sender=async(event:string,chat:string,reads=false):Promise<Sender>=>{
    const row=(await stores.archive.query('SELECT payload,channel FROM events WHERE id=$1',[event])).rows[0];
    // Who reacted, for a reaction: auto update reads those too (ADR-0395).
    let from:any=null;try{const payload=JSON.parse(row.payload.toString());from=(payload.message??payload.edited_message)?.from??payload.message_reaction?.user;}catch{}
    return person(row.channel as ChatApp,from,chat,reads);
  };
  // A member's private chat (D14): one view per active project assigned one of the groups bindReads resolved for this
  // request, each holding that project's whole list (ADR-0276). Those reads add a sharing project's other groups to the
  // joined ones, which brings no other project, so the boards are those of the joined groups. Groups in no project have
  // no tasks; a reader without its binding has no view.
  const memberTaskViews=async(principal:Reader):Promise<TaskView[]>=>{
    if(!principal.reads||!principal.memberChat)throw new HttpError(409,'member_chat_closed');
    return memberTaskViewsOf(stores.control,readSetGroups(principal.reads));
  };
  // Who wrote in a member's private chat: that member, by their Telegram name, with their account (read only anyway).
  const privateSender=async(event:string):Promise<{actor:TaskActor;account:string|null}>=>{
    const row=(await stores.archive.query('SELECT payload,channel FROM events WHERE id=$1',[event])).rows[0];
    let from:any=null;try{const payload=JSON.parse(row.payload.toString());from=(payload.message??payload.edited_message)?.from;}catch{}
    const name=[from?.first_name,from?.last_name].filter(part=>typeof part==='string').join(' ').replace(/\s+/g,' ').trim().slice(0,100);
    const account=from?.id===undefined||from?.id===null?null:appAccount(row.channel,String(from.id));
    return {actor:name?{kind:'member',name}:{kind:'member'},account};
  };
  // Send records for Health; a reminder Telegram refused or never confirmed is recorded here too (ADR-0255).
  const chatSends=new ChatSendRepository(stores.control,chats);
  const tasks=new TaskRepository(stores.control,async principal=>{
    if(principal.scope===null) {
      try{return {...await knowledge.ownerTurn(principal),project:null,group:null,actor:{kind:'owner'}};}
      catch(error) {
        // A schedule's run in the owner's private chat, such as a morning brief, reads every list and changes none (ADR-0266).
        const run=await knowledge.ownerScheduledRun(principal).catch(()=>null);
        if(!run)throw error;
        return {source:{reference:{id:run.event_id}},project:null,group:null,actor:{kind:'owner'},readOnly:true};
      }
    }
    const kind=boundReader(principal);
    // The owner's ask about a member reads only that member's chat: no task list (step 4b).
    if(kind==='memberRead')throw new HttpError(403,'task_project_required');
    // A schedule's run in a member's own chat reads as their private chat does (members' schedules).
    const {source}=kind==='member'?await knowledge.liveGroupTurn(principal).catch(async error=>{
      const run=await knowledge.memberScheduledRun(principal).catch(()=>null);if(!run)throw error;
      return {source:{reference:{id:run.event_id}} as Awaited<ReturnType<typeof knowledge.liveGroupTurn>>['source']};
    }):await knowledge.liveGroupTurn(principal);
    // A member's private chat reads, and only reads, the whole list of each active project that holds one of their
    // joined groups, one view per project; never every list (D14, ADR-0276).
    // Each task in the shape the members' app shows it (ADR-0265 D6): "mine" and the member's own reminders by any of
    // their accounts, never people, assignees or the owner's time zone.
    if(kind==='member'){
      const views=await memberTaskViews(principal),from=await privateSender(source.reference.id);
      const accounts=(await stores.control.query(`SELECT a.id FROM chats c JOIN chat_accounts o ON o.id=c.account_id AND o.member_id IS NOT NULL
        JOIN chat_accounts a ON a.member_id=o.member_id WHERE c.id=$1 ORDER BY a.id`,[principal.memberChat])).rows.map(row=>row.id as string);
      return {source,project:null,group:null,views,accounts,...from,readOnly:true};
    }
    // An "Answer privately" answer reads the whole list of the project the server bound for this request, and changes
    // nothing (ADR-0249, ADR-0276).
    if(kind==='answer'){
      const reads=principal.reads,project=reads?.project?(await stores.control.query('SELECT state FROM projects WHERE id=$1',[reads.project])).rows[0]:null;
      if(!reads?.project||project?.state!=='active')throw new HttpError(403,'task_project_required');
      return {source,project:reads.project,group:null,...await sender(source.reference.id,principal.space!),readOnly:true};
    }
    // A group or topic reads and changes its project's whole list, whatever "Share group chats" says; a task added
    // there is labelled with that group or topic (ADR-0276).
    const space=principal.space!,project=(await projects.effective(space)).project;
    if(!project||project.state!=='active')throw new HttpError(403,'task_project_required');
    // Its reach, the conversations it shares what it knows with, only marks a read that shows another group's tasks.
    const reach=principal.reads??readSetOf(recallScope(space,options.policy().topic_memory??'group'),project.id);
    return {source,project:project.id,group:space,reach,...await sender(source.reference.id,space)};
  },{call:options.runtime,owner:()=>ownerChat(options.policy()),policy:options.policy,record:send=>chatSends.recordLocal(send)});
  // Auto update (ADR-0395): each message of a project's group is read once for what it says about that project's tasks.
  // The pull requests of the repositories linked to a project, which management reads from GitHub (ADR-0450).
  const githubPulls=new GithubPullRepository(stores.control,stores.archive);
  const taskReads=new TaskReadRepository({control:stores.control,archive,access,guards,contexts,prepared,preparation,projects,tasks,call:options.runtime,detect,
    serviceToken:options.serviceToken??'',sender:(event,chat)=>sender(event,chat,true),reactor:(id,first_name,chat)=>person('telegram',{id,first_name},chat,true),pulls:githubPulls});
  // What an opened task shows of the chat it comes from (ADR-0524).
  const taskMessages=new TaskMessageRepository({control:stores.control,archive:archive.pool,access,guards,selections,attachments,reads:taskReads,policy:options.policy});
  // The words and the titles of tasks from before a task kept the words it comes from (ADR-0530).
  const taskRewords=new TaskRewordRepository({control:stores.control,tasks,reads:taskReads,messages:taskMessages});
  // A change auto update was not sure of goes to the owner's private chat with Apply and Dismiss (ADR-0416).
  const taskUpdateCards=new TaskUpdateCards(stores.control,options.policy,options.runtime,taskReads,tasks,retirements);
  // A group's status message (ADR-0396): one pinned message of its open tasks, only where the owner turned it on.
  const taskStatus=new TaskStatusRepository(stores.control,tasks,options.runtime);
  const taskCode=new TaskCodeRepository(stores.control,projects,options.runtime);
  const jobs=new BackgroundJobRepository(access,derived,prepared,turns,sources,telegramActions,options.runtime,options.agent,detect,options.serviceToken??'');
  const actionCommands=new ActionCommandRepository(access,telegramActions,controlledActions,options.runtime,jobs,tasks,privateAnswers,chatAdds,scheduleNotices,actionBecause,taskUpdateCards),machines=new MachineRepository(access,jobs);
  const controlledExecution=new ControlledExecutionRepository(controlledActions);
  // A card edit is best effort: a job or an operation never fails because its card could not be updated.
  jobs.settled=id=>actionCommands.settle('background',id).then(()=>{},()=>{});
  jobs.stopped=async id=>{await controlledActions.stopJob(id);};
  controlledExecution.settled=id=>actionCommands.settle('controlled',id).then(()=>{},()=>{});
  const supervision=new OwnerSupervisionRepository({stores,projects,controlledActions,telegramActions,memory,knowledge,shared,chats,memoryAccess});
  // Voice notes saved before a transcription provider was chosen are transcribed once one is.
  const voices={transcribe:()=>preparation.transcribeArchived(async()=>(await options.runtime('voice.transcribe',{check:true},10000)).configured===true)};
  // The owner's Members routes (step 3, src/stores/member-api.ts).
  const members:MemberRepository=new Members(stores.control,options.policy);
  const keys=new KeyRepository(stores.control,options.policy,jobs);
  return {agent:options.agent,actionBecause,chats,chatAdds,scheduleNotices,members,keys,jobs,machines,ownerAutonomy,notion,sheets,chatTools,tasks,taskReads,taskMessages,taskRewords,taskUpdateCards,taskStatus,taskCode,githubPulls,prompts,telegramChats,telegramTopics,stores,archive,operations,derived,guards,selections,attachments,reprocessing,preparation,voices,prepared,turns,access,retirements,reactions,sources,projects,entities,sharing,learned,contexts,provenance,
    configuration:new RuntimeConfigurationRepository(stores.control),
    browserCapture:new BrowserCaptureRepository(options.dataDir,options.policy),
    browserDelivery,
    schedules,scheduled:new ScheduledRunRepository(access,derived,turns,options.serviceToken??'',options.agent,schedules,telegramActions,result=>actionCommands.offer('telegram',result)),
    runtimeProfiles:new RuntimeProfileRepository(access),
    browser:new BrowserRunRepository(access,sources,derived,preparation,turns,options.serviceToken??'',options.agent,browserDelivery),
    controlledActions,controlledExecution,memoryAccess,memoryMap,
    chatSends,
    privateAnswers,
    telegramActions,actionCommands,telegram:new TelegramDispatchRepository(archive,access,sources,derived,guards,preparation,prepared,turns,actionCommands,memoryAccess,options.runtime,options.agent,options.serviceToken??'',detect,options.groupReplies??groupReplies(process.env),privateAnswers,
      new TaskCommands(stores.control,projects,tasks,sender)),
    continuations:new ActionContinuationRepository(archive,access,derived,guards,prepared,turns,options.agent,options.serviceToken??'',options.runtime),
    memberAsks,memberAskTurns:new OwnerMemberAskTurns(memberAsks,archive,access,derived,guards,prepared,turns,options.agent,options.serviceToken??'',options.runtime),
    capture,sourcePortability,imports:new ImportRepository(sourcePortability,access,{call:options.runtime,owner:()=>ownerChat(options.policy())}),derivativePortability,ownerPortability:new OwnerPortabilityRepository(stores),legacyImports:new LegacyImportRepository(sourcePortability,derivativePortability),
    learning:new ContextualLearningRepository(contexts,derived,guards,learned,provenance,options.memoryEngine),
    memory,knowledge,supervision,originals,memoryDashboard,
    reviews:new NativeReviewRepository(contexts,derived,prepared,turns,options.agent,options.serviceToken??'',noteSources),noteSources,tags,
    shared,
    detectorVersion:options.detectorVersion,detect};
}
export type StorageServices=ReturnType<typeof storageServices>;
