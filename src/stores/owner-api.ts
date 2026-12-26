import type {IncomingMessage,ServerResponse} from 'node:http';
import {admin,type Reader} from '../access.js';
import {HttpError,json,object,readJson,string} from '../http.js';
import {limit} from '../retrieval.js';
import {requestWorkflow} from '../workflows/store.js';
import type {StorageServices} from './services.js';
import {portableDerivativeTypes} from './derivative-portability.js';
import {portableOwnerTables} from './owner-portability.js';
import {taskQuery} from './tasks.js';
import {countRemask,countUndo,remask,undoRemask} from './placeholder-remask.js';
import {listSecrets,setSecretPlaces} from './secrets.js';
import {notionTarget} from './notion.js';
import {sheetsTarget} from './sheets.js';
import {keyStopRequest} from './keys.js';
import {memberAddRequest,memberChangeRequest,memberRemoveRequest,memberSettingsRequest} from './member-api.js';

const identity=(value:unknown):string=>{const id=string(value,64);if(!/^[a-f0-9]{64}$/.test(id))throw new HttpError(400,'invalid_identity');return id;};
const exact=(body:unknown,keys:string[])=>{const value=object(body);if(Object.keys(value).some(key=>!keys.includes(key)))throw new HttpError(400,'unknown_operation_field');return value;};
export const ownerStoragePath=(path:string):boolean=>/^\/v1\/(?:private-answers|owner-autonomy|notion|sheets(?:\/(?:all|links))?|github-projects|chat-tools|background-jobs(?:\/settings|\/member-pause|\/[a-f0-9]{64}\/stop)?|machines(?:\/(?:settings|commands)|\/[a-f0-9]{32}(?:\/(?:test|forget-host-key|remove))?)?|tasks(?:\/(?:settings|time-zone|archive-finished|close-old(?:\/undo)?|updates(?:\/[a-f0-9]{64})?|update-cards\/remove|rebuild|look-again|words(?:\/undo)?|reads\/trial|status-messages|workflows|scans(?:\/[a-f0-9]{64}\/stop)?|code)|\/[a-f0-9]{64}(?:\/(?:comments|delete|audience|revert|messages(?:\/around)?))?)?|prompts|chat-sends|chats\/state|members(?:\/settings|\/[a-f0-9]{64}(?:\/remove)?)?|keys(?:\/stop)?|secrets(?:\/(?:pass|key|phrase)_[a-km-np-z2-9]{6})?|telegram\/chats\/refresh|telegram\/topics|conversations(?:\/context)?|decisions(?:\/(?:controlled_action|telegram_action|memory_access|entity|knowledge)\/[a-f0-9]{64})?|organization\/delegations|knowledge\/proposals(?:\/[a-f0-9]{64}(?:\/(?:decide|undo))?)?|memory-map|memory-access\/(?:settings|requests(?:\/[a-f0-9]{64}\/decide)?|grants(?:\/[a-f0-9]{64}\/revoke)?)|entities(?:\/suggestions|\/claims\/[a-f0-9]{64}\/(?:correct|history|audience)|\/[a-f0-9]{64}(?:\/(?:decide|fold|split|merge|unmerge|rename|note|correct))?)?|projects(?:\/assignments|\/effective|\/[a-f0-9]{64}\/context)?|sharing\/(?:rules|preview|previews(?:\/[a-f0-9]{64}(?:\/approve)?)?|releases(?:\/[a-f0-9]{64}\/revoke)?)|learned(?:\/[a-f0-9]{64}(?:\/history|\/correct)?)?|sources\/[a-f0-9]{64}\/(?:derivatives|reprocess|prepare|learning-consent|retirement)|derivatives\/[a-f0-9]{64}(?:\/activate)?|derivation-engines|reprocessing\/[a-f0-9]{64}|guards\/(?:events|artifacts|derived_artifacts)\/[a-f0-9]{64}(?:\/history|\/revisions\/\d+)?|memory\/provenance)$/.test(path);

export class OwnerStorageApi {
  constructor(readonly services:StorageServices){}
  owns(path:string):boolean {
    // The GitHub copies and the pull requests read from GitHub (ADR-0450) are management's alone, and the removal of marked
    // messages (ADR-0457) and the placeholders rebuild (ADR-0527) the host's: never an ownerStoragePath, which a browser
    // reaches through the dashboard.
    return /^\/v1\/imports\/legacy(?:\/[a-f0-9]{64}|\/files\/[a-f0-9]{64}\/bytes)?$/.test(path)||ownerStoragePath(path)||/^\/v1\/(?:exports\/(?:sources|derivatives(?:\/types)?|derivative-history|owner-data(?:\/tables)?)|imports\/(?:sources|derivatives(?:\/verify)?|owner-data)|original-files\/[a-f0-9]{64}\/bytes)$/.test(path)||path==='/v1/background-jobs/copies'||path==='/v1/github/pulls'||path==='/v1/off-record/remove'||path==='/v1/guards/placeholders';
  }
  async request(principal:Reader,method:string,url:URL,input?:unknown):Promise<unknown> {
    admin(principal);const path=url.pathname,s=this.services,q=url.searchParams;
    if(!this.owns(path))throw new HttpError(404,'not_found');
    if(!['GET','POST'].includes(method))throw new HttpError(405,'method_not_allowed');
    if(path==='/v1/telegram/topics')return method==='GET'?s.telegramTopics.list(principal):s.telegramTopics.change(principal,input);
    if(path==='/v1/telegram/chats/refresh'){if(method!=='POST')throw new HttpError(405,'method_not_allowed');return s.telegramChats.refresh(principal);}
    // The owner's switch for a group (ADR-0253): on or off at once, with its project when turned on.
    if(path==='/v1/chats/state'){if(method!=='POST')throw new HttpError(405,'method_not_allowed');return s.chats.setState(principal,input);}
    // Members (step 3): the list, add, change, remove and the daily cap, each saved at once with no new guard epoch.
    if(path==='/v1/members')return method==='GET'?s.members.list(principal):s.members.add(principal,memberAddRequest(input));
    if(path==='/v1/members/settings'){if(method!=='POST')throw new HttpError(405,'method_not_allowed');return s.members.settings(principal,memberSettingsRequest(input));}
    const member=path.match(/^\/v1\/members\/([a-f0-9]{64})(?:\/(remove))?$/);
    if(member){
      if(method!=='POST')throw new HttpError(405,'method_not_allowed');
      return member[2]?s.members.remove(principal,member[1]!,memberRemoveRequest(input)):s.members.change(principal,member[1]!,memberChangeRequest(input));
    }
    // The Keys list and "Stop everything now" (ADR-0307).
    if(path==='/v1/keys'){if(method!=='GET')throw new HttpError(405,'method_not_allowed');return s.keys.list(principal);}
    // Saved secrets, never their values, and the sites and tools each may be used on (ADR-0526).
    if(path==='/v1/secrets'){if(method!=='GET')throw new HttpError(405,'method_not_allowed');return listSecrets(s.stores.derived,q);}
    const secret=path.match(/^\/v1\/secrets\/((?:pass|key|phrase)_[a-km-np-z2-9]{6})$/);
    if(secret){if(method!=='POST')throw new HttpError(405,'method_not_allowed');return setSecretPlaces(s.stores.derived,secret[1]!,input);}
    if(path==='/v1/keys/stop'){if(method!=='POST')throw new HttpError(405,'method_not_allowed');return s.keys.stop(principal,keyStopRequest(input));}
    if(path==='/v1/owner-autonomy')return method==='GET'?s.ownerAutonomy.get(principal):s.ownerAutonomy.save(principal,input);
    // A Notion connection's settings: the owner's own, or a project's named by ?project= (ADR-0268).
    // Each linked repository comes with how the reads of its pull requests stand (ADR-0450).
    if(path==='/v1/github-projects') {
      const linked=method==='GET'?await s.jobs.repoProjects(principal):await s.jobs.setRepoProject(principal,input),reads=await s.githubPulls.status();
      return {repos:linked.repos.map(row=>({...row,pulls:reads.get(row.repo as string)??null}))};
    }
    if(path==='/v1/github/pulls')return method==='GET'?s.githubPulls.plan(principal):s.githubPulls.save(principal,input);
    if(path==='/v1/off-record/remove') {
      if(method!=='POST')throw new HttpError(405,'method_not_allowed');
      const {events,...answer}=await s.retirements.removeMarked(principal,input);
      if(answer.applied){await s.telegram.cancelRetired(events);await s.continuations.cancelRetired(events);}
      return answer;
    }
    if(path==='/v1/notion')return method==='GET'?s.notion.get(principal,notionTarget(q.get('project')??undefined)):s.notion.save(principal,input);
    // A Google Sheets connection's list and its Picked sheets or All sheets switch: the owner's own, or a project's named by
    // ?project= (ADR-0332). Its Google sign-in is the management service's.
    if(path==='/v1/sheets')return method==='GET'?s.sheets.get(principal,sheetsTarget(q.get('project')??undefined)):s.sheets.save(principal,input);
    if(path==='/v1/sheets/all'){if(method!=='GET')throw new HttpError(405,'method_not_allowed');return s.sheets.all(principal);}
    if(path==='/v1/sheets/links'){if(method!=='POST')throw new HttpError(405,'method_not_allowed');return s.sheets.link(principal,input);}
    if(path==='/v1/chat-tools')return method==='GET'?s.chatTools.get(principal,q.get('space')??'*'):s.chatTools.save(principal,input);
    if(path==='/v1/background-jobs'&&method==='GET')return s.jobs.list(principal);
    if(path==='/v1/background-jobs/settings')return method==='GET'?s.jobs.settings():s.jobs.saveSettings(principal,input);
    // Pause member jobs until the owner resumes them, or resume them (ADR-0251).
    if(path==='/v1/background-jobs/member-pause'&&method==='POST')return s.jobs.pauseMembers(principal,input);
    const background=path.match(/^\/v1\/background-jobs\/([a-f0-9]{64})\/stop$/);
    if(background&&method==='POST'){const stopped=await s.jobs.stop(principal,{id:background[1]});await s.actionCommands.settle('background',background[1]!);return stopped;}
    if(path==='/v1/background-jobs/copies')return method==='GET'?s.jobs.copies(principal):s.jobs.changeCopies(principal,input);
    if(path==='/v1/machines')return method==='GET'?s.machines.list(principal):s.machines.create(principal,input);
    if(path==='/v1/machines/settings'&&method==='POST')return s.machines.saveSettings(principal,input);
    if(path==='/v1/machines/commands'&&method==='GET')return s.machines.commands(principal,{machine:q.get('machine')??'',job:q.get('job')??'',kind:q.get('kind')??'command',
      before:q.get('before')??'',limit:limit(q.get('limit'),50,100)});
    const machine=path.match(/^\/v1\/machines\/([a-f0-9]{32})(?:\/(test|forget-host-key|remove))?$/);
    if(machine&&method==='POST')return machine[2]==='test'?s.machines.test(principal,machine[1]):machine[2]==='forget-host-key'?s.machines.forgetHostKey(principal,machine[1]):
      machine[2]==='remove'?s.machines.remove(principal,machine[1]):s.machines.update(principal,machine[1],input);
    if(path==='/v1/tasks')return method==='GET'?s.tasks.list(principal,taskQuery(q)):s.tasks.create(principal,input);
    if(path==='/v1/tasks/settings')return method==='GET'?s.tasks.settings(principal):s.tasks.saveSettings(principal,input);
    if(path==='/v1/tasks/time-zone'&&method==='POST')return s.tasks.saveTimeZone(principal,input);
    if(path==='/v1/tasks/archive-finished'&&method==='POST')return s.tasks.archiveFinished(principal,input);
    // Closes the open tasks that nobody mentioned for a long time at once: a count first, then the closing, and its undo (ADR-0497).
    if(path==='/v1/tasks/close-old')return method==='GET'?s.tasks.oldWork(principal,{scope:q.get('scope'),group:q.get('group'),days:q.get('days')}):s.tasks.closeOld(principal,input);
    if(path==='/v1/tasks/close-old/undo'&&method==='POST')return s.tasks.reopenOld(principal,input);
    // What auto update changed from group messages, and the changes it left for the owner (ADR-0395).
    if(path==='/v1/tasks/updates'&&method==='GET')return s.taskReads.list(principal,{show:q.get('show'),scope:q.get('scope')});
    // Removes, for good, the messages auto update once asked the owner with and the changes they asked about (ADR-0434).
    if(path==='/v1/tasks/update-cards/remove'&&method==='POST')return s.taskUpdateCards.remove(principal,input);
    // Rebuilds a project's list from its groups' messages: a count first, then the rebuild (ADR-0437).
    if(path==='/v1/tasks/rebuild'&&method==='POST')return s.taskReads.rebuild(principal,input);
    // Looks once more at each open task of a list that a history scan built before: a count first, then the looks (ADR-0498).
    if(path==='/v1/tasks/look-again'&&method==='POST')return s.taskReads.lookAgain(principal,input);
    // Gives the open tasks from before a task kept the words it comes from these words, and titles made of them, a few at a time: a count
    // first, then each next lot; and takes a whole run back (ADR-0530).
    if(path==='/v1/tasks/words'&&method==='POST')return s.taskRewords.run(principal,input);
    if(path==='/v1/tasks/words/undo'&&method==='POST')return s.tasks.undoReword(principal,input);
    if(path==='/v1/tasks/status-messages'&&method==='GET')return s.taskStatus.list(principal,{scope:q.get('scope'),group:q.get('group')});
    if(path==='/v1/tasks/status-messages'&&method==='POST')return s.taskStatus.set(principal,input);
    // How a team works: a group's note (ADR-0413), or the owner's text on a project (ADR-0459).
    if(path==='/v1/tasks/workflows'&&method==='GET')return q.get('project')===null?s.taskReads.workflow(principal,q.get('group')):s.taskReads.projectWorkflow(principal,q.get('project'));
    if(path==='/v1/tasks/workflows'&&method==='POST')return object(input).project===undefined?s.taskReads.saveWorkflow(principal,input):s.taskReads.saveProjectWorkflow(principal,input);
    if(path==='/v1/tasks/scans'&&method==='GET')return s.taskReads.scans(principal,q.get('scope'));
    // A message read again with another amount of chat, applying nothing, and the messages to try (ADR-0438).
    if(path==='/v1/tasks/reads/trial'&&method==='GET')return s.taskReads.trialEvents(principal,{scope:q.get('scope'),since:q.get('since'),until:q.get('until'),limit:limit(q.get('limit'),100,500)});
    if(path==='/v1/tasks/reads/trial'&&method==='POST')return s.taskReads.trial(principal,input);
    const scanStop=path.match(/^\/v1\/tasks\/scans\/([a-f0-9]{64})\/stop$/);
    if(scanStop&&method==='POST')return s.taskReads.stopScan(principal,scanStop[1]!);
    // A project's repository connection: on with a new secret, or off (ADR-0400).
    if(path==='/v1/tasks/code'&&method==='GET')return s.taskCode.status(principal,{scope:q.get('scope')});
    if(path==='/v1/tasks/code'&&method==='POST')return s.taskCode.set(principal,input);
    const update=path.match(/^\/v1\/tasks\/updates\/([a-f0-9]{64})$/);
    if(update&&method==='POST')return s.taskReads.resolve(principal,update[1]!,input);
    // Who would see a task after a move, named before the dashboard or the mini app saves it (ADR-0276).
    const audience=path.match(/^\/v1\/tasks\/([a-f0-9]{64})\/audience$/);
    if(audience&&method==='GET')return s.tasks.audience(principal,audience[1]!,{scope:q.get('scope'),group:q.get('group')});
    // The messages a task comes from, and with `around` the chat they stand in (ADR-0524).
    const messages=path.match(/^\/v1\/tasks\/([a-f0-9]{64})\/messages(\/around)?$/);
    if(messages&&method==='GET')return s.taskMessages.list(messages[1]!,'owner',!!messages[2]);
    const task=path.match(/^\/v1\/tasks\/([a-f0-9]{64})(?:\/(comments|delete|revert))?$/);
    if(task&&!task[2])return method==='GET'?s.tasks.get(principal,task[1]!):s.tasks.update(principal,task[1]!,input);
    if(task&&method==='POST')return task[2]==='comments'?s.tasks.comment(principal,task[1]!,input):task[2]==='revert'?s.tasks.revert(principal,task[1]!,input):s.tasks.remove(principal,task[1]!);
    if(path==='/v1/prompts')return method==='GET'?s.prompts.get(principal):s.prompts.save(principal,input);
    // The record of Answer privately buttons, newest first, read-only (ADR-0249).
    if(path==='/v1/private-answers'&&method==='GET')return s.privateAnswers.list(principal,{project:q.get('project')??undefined,after:q.get('after')??undefined});
    if(path==='/v1/chat-sends'&&method==='GET')return s.chatSends.list(principal,{filter:q.get('filter')??'all',kind:q.get('kind')??'',
      before:q.get('before')??'',limit:limit(q.get('limit'),50,100)});
    if(path==='/v1/conversations'&&method==='GET')return s.supervision.conversations(principal,{q:q.get('q')??'',after:q.get('after')??'',limit:limit(q.get('limit'),50,100),
      kind:q.get('kind')??'',state:q.get('state')??''});
    if(path==='/v1/conversations/context'&&method==='GET')return s.supervision.context(principal,q.get('space')??'');
    if(path==='/v1/decisions'&&method==='GET')return s.supervision.decisions(principal,{kind:q.get('kind')??'',after:q.get('after')??'',limit:limit(q.get('limit'),50,100)});
    const decision=path.match(/^\/v1\/decisions\/(controlled_action|telegram_action|memory_access|entity|knowledge)\/([a-f0-9]{64})$/);
    if(decision&&method==='GET')return s.supervision.decision(principal,decision[1]!,decision[2]!);
    if(path==='/v1/organization/delegations')return method==='GET'?s.knowledge.delegations(principal,q.get('after')??''):s.knowledge.saveDelegation(principal,input);
    if(path==='/v1/knowledge/proposals'&&method==='GET')return s.knowledge.proposals(principal,q.get('after')??'');
    const knowledge=path.match(/^\/v1\/knowledge\/proposals\/([a-f0-9]{64})(?:\/(decide|undo))?$/);
    if(knowledge){
      if(method==='GET'&&!knowledge[2])return s.knowledge.proposal(principal,knowledge[1]!);
      if(method==='POST'&&knowledge[2]==='decide')return s.knowledge.decide(principal,knowledge[1]!,input);
      if(method==='POST'&&knowledge[2]==='undo')return s.knowledge.undo(principal,knowledge[1]!,input);
    }
    const projectContext=path.match(/^\/v1\/projects\/([a-f0-9]{64})\/context$/);
    if(projectContext&&method==='GET')return s.supervision.projectContext(principal,projectContext[1]!);
    if(path==='/v1/imports/legacy'&&method==='POST')return s.legacyImports.record(principal,input,q.get('restore_guarded')==='true');
    if(path==='/v1/memory-map'&&method==='GET')return s.memoryMap.read(principal,{after:q.get('after')??'',limit:limit(q.get('limit'),100,250),focus:q.get('focus')??'',query:q.get('q')??'',kind:q.get('kind')??'',state:q.get('state')??''});
    if(path==='/v1/memory-access/settings')return method==='GET'?(q.has('destination')?s.memoryAccess.settings(principal,q.get('destination')!):s.memoryAccess.settings(principal)):s.memoryAccess.saveSettings(principal,input);
    if(path==='/v1/memory-access/requests'&&method==='GET')return s.memoryAccess.list(principal,q.get('after')??'',q.get('destination')??'');
    const accessRequest=path.match(/^\/v1\/memory-access\/requests\/([a-f0-9]{64})\/decide$/);
    if(accessRequest&&method==='POST')return s.memoryAccess.decide(principal,accessRequest[1]!,input);
    if(path==='/v1/memory-access/grants')return method==='GET'?s.memoryAccess.grants(principal,q.get('after')??'',q.get('destination')??''):s.memoryAccess.grant(principal,input);
    const factGrant=path.match(/^\/v1\/memory-access\/grants\/([a-f0-9]{64})\/revoke$/);
    if(factGrant&&method==='POST')return s.memoryAccess.revoke(principal,factGrant[1]!,input);
    const legacyFile=path.match(/^\/v1\/imports\/legacy\/files\/([a-f0-9]{64})\/bytes$/);
    if(legacyFile&&method==='POST')return s.legacyImports.upload(principal,legacyFile[1]!,input);
    const legacy=path.match(/^\/v1\/imports\/legacy\/([a-f0-9]{64})$/);
    if(legacy&&method==='GET')return s.legacyImports.inspect(principal,legacy[1]!,q.get('after')??'',limit(q.get('limit'),20,50));
    // How many guarded copies still hide a secret as ***, and how many could get placeholders from their own original
    // (ADR-0522); with the count's code, the rebuild in one batch (ADR-0527). `undo` counts or puts back the copies it made.
    if(path==='/v1/guards/placeholders') {
      if(method==='GET')return q.get('undo')==='1'?countUndo(s.stores.derived):countRemask(s.stores.derived);
      const body=exact(input,['commit','undo']);
      return body.undo===true?undoRemask(s.stores.derived,s.guards,body.commit):remask(s.stores.derived,s.guards,body.commit);
    }
    if(path==='/v1/exports/sources'&&method==='GET')return s.sourcePortability.page(principal,q.get('after')??'',limit(q.get('limit'),20,50));
    if(path==='/v1/imports/sources'&&method==='POST')return s.sourcePortability.import(principal,input);
    if(path==='/v1/exports/derivatives/types'&&method==='GET')return {format:'nocheh-derivatives-v1',types:portableDerivativeTypes};
    if(path==='/v1/exports/derivatives'&&method==='GET')return s.derivativePortability.page(principal,q.get('type')??'',q.get('after')??'',limit(q.get('limit'),50,100));
    if(path==='/v1/exports/derivative-history'&&method==='GET')return s.derivativePortability.history(principal,q.get('after')??'',limit(q.get('limit'),50,100));
    if(path.startsWith('/v1/imports/derivatives')&&method==='POST') {
      const body=exact(input,['records']);
      return path.endsWith('/verify')?s.derivativePortability.verify(principal,body.records as unknown[]):s.derivativePortability.restore(principal,body.records as unknown[]);
    }
    if(path==='/v1/exports/owner-data/tables'&&method==='GET')return {format:'nocheh-owner-data-v1',tables:portableOwnerTables};
    if(path==='/v1/exports/owner-data'&&method==='GET')return s.ownerPortability.page(principal,q.get('table')??'',q.get('after')||null,limit(q.get('limit'),50,100));
    if(path==='/v1/imports/owner-data'&&method==='POST')return s.ownerPortability.restore(principal,exact(input,['records']).records as unknown[]);
    const originalFile=path.match(/^\/v1\/original-files\/([a-f0-9]{64})\/bytes$/);
    if(originalFile)return method==='GET'?s.sourcePortability.bytes(principal,originalFile[1]!):s.sourcePortability.upload(principal,originalFile[1]!,input);
    if(path==='/v1/entities/suggestions'&&method==='GET')return s.entities.suggestions(principal,q.get('after')??'');
    const claimCorrection=path.match(/^\/v1\/entities\/claims\/([a-f0-9]{64})\/correct$/);
    if(claimCorrection&&method==='POST')return s.entities.correct(principal,claimCorrection[1]!,input);
    const claimAudience=path.match(/^\/v1\/entities\/claims\/([a-f0-9]{64})\/audience$/);
    if(claimAudience&&method==='GET')return s.entities.audience(principal,claimAudience[1]!);
    const entity=path.match(/^\/v1\/entities\/([a-f0-9]{64})(?:\/(decide|fold|split|merge|unmerge|rename|note|correct))?$/);
    if(entity&&method==='POST') {
      if(entity[2]==='decide')return s.entities.decide(principal,entity[1]!,input);
      if(entity[2]==='fold')return s.entities.fold(principal,entity[1]!,input);
      if(entity[2]==='split')return s.entities.split(principal,entity[1]!,input);
      if(entity[2]==='merge')return s.entities.merge(principal,entity[1]!,input);
      if(entity[2]==='unmerge')return s.entities.unmerge(principal,entity[1]!,input);
      if(entity[2]==='rename')return s.entities.rename(principal,entity[1]!,input);
      if(entity[2]==='note')return s.entities.note(principal,entity[1]!,input);
      if(entity[2]==='correct')return s.entities.correct(principal,entity[1]!,input);
    }
    if(path==='/v1/projects')return method==='GET'?s.projects.list(principal,q.get('after')??''):s.projects.save(principal,input);
    if(path==='/v1/projects/assignments')return method==='GET'?s.projects.assignments(principal,q.get('after')??''):s.projects.assign(principal,input);
    if(path==='/v1/projects/effective'&&method==='GET')return s.projects.effective(q.get('space')??'');
    if(path==='/v1/sharing/rules')return method==='GET'?s.sharing.list(principal,q.get('after')??''):s.sharing.save(principal,input);
    if(path==='/v1/sharing/preview'&&method==='POST')return s.shared.preview(principal,input);
    if(path==='/v1/sharing/previews'&&method==='GET')return s.shared.previews(principal,q.get('after')??'');
    if(path==='/v1/sharing/releases'&&method==='GET')return s.shared.list(principal,q.get('after')??'');
    const preview=path.match(/^\/v1\/sharing\/previews\/([a-f0-9]{64})(?:\/(approve))?$/);
    if(preview) {
      if(method==='GET'&&!preview[2])return s.shared.inspect(principal,preview[1]!);
      if(method==='POST'&&preview[2])return s.shared.approve(principal,preview[1]!,input);
    }
    const release=path.match(/^\/v1\/sharing\/releases\/([a-f0-9]{64})\/revoke$/);
    if(release&&method==='POST')return s.shared.revoke(principal,release[1]!,input);
    if(path==='/v1/learned'&&method==='GET') {
      const kind=q.get('scope_kind'),id=q.get('scope_id');
      if(!!kind!==!!id||kind&&!['conversation','project'].includes(kind))throw new HttpError(400,'invalid_memory_scope');
      return s.learned.list(principal,kind&&id?{kind,id}:undefined,q.get('after')??'',q.get('q')??'',q.get('show')??'');
    }
    const memory=path.match(/^\/v1\/learned\/([a-f0-9]{64})(?:\/(history|correct))?$/);
    if(memory) {
      if(method==='POST'&&memory[2]==='correct')return s.learned.correct(principal,memory[1]!,input,s.detect);
      if(method==='GET'&&memory[2]==='history')return s.learned.history(principal,memory[1]!,q.has('before')?Number(q.get('before')):undefined);
      if(method==='GET'&&!memory[2]) {
        const result=await s.learned.history(principal,memory[1]!);
        if(!result.versions.length)throw new HttpError(404,'learned_memory_not_found');
        const entry=(await s.stores.derived.query(`SELECT e.*,v.author,v.retired,v.created_at AS revised_at,d.content,d.provenance
          FROM learned_entries e JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision
          JOIN derived_artifacts d ON d.id=v.derived_id WHERE e.id=$1`,[memory[1]])).rows[0];
        return {id:memory[1],active_revision:entry?.active_revision,entry:entry?{...entry,text:entry.content.toString(),content:undefined}:null,...result};
      }
    }
    const source=path.match(/^\/v1\/sources\/([a-f0-9]{64})\/(derivatives|reprocess|prepare|learning-consent|retirement)$/);
    if(source) {
      const captured=await s.archive.captured(source[1]!);
      if(source[2]==='retirement'){
        if(method==='GET')return s.retirements.get(principal,captured.reference.id);
        const result=await s.retirements.set(principal,captured.reference.id,input);
        if(result.retired){const events=await s.retirements.events(captured.reference.id);await s.telegram.cancelRetired(events);await s.continuations.cancelRetired(events);}
        return result;
      }
      if(source[2]==='learning-consent')return method==='GET'?s.access.consent(principal,captured.reference):s.access.setConsent(principal,captured.reference,input);
      if(method==='GET'&&source[2]==='derivatives')return s.selections.versions(source[1]!,q.get('after')??'',limit(q.get('limit'),50,100),q.get('view')??'all');
      if(method==='POST'&&source[2]==='prepare') {
        exact(input,[]);const binding=await s.guards.state(),client=await s.stores.control.connect();
        try {await client.query('BEGIN');const id=await requestWorkflow(client,'preparation',captured.reference.id,binding.epoch);await client.query('COMMIT');return {workflow_id:id};}
        catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
      }
      if(method==='POST'&&source[2]==='reprocess') {
        const body=exact(input,['artifact_id','input_hash','producer','producer_version','configuration','operation_id']);
        const file=await s.attachments.file(identity(body.artifact_id));
        if(file.event.id!==source[1]||file.input_hash!==body.input_hash)throw new HttpError(409,'file_reference_conflict');
        const id=await s.reprocessing.request(file,string(body.producer,100),string(body.producer_version,200),object(body.configuration??{}),string(body.operation_id,200));
        const job=(await s.stores.control.query('SELECT state FROM reprocess_jobs WHERE id=$1',[id])).rows[0];
        return {id,state:job.state,status_url:'/v1/reprocessing/'+id};
      }
    }
    if(path==='/v1/derivation-engines'&&method==='GET')return {engines:s.reprocessing.engines.map(e=>({producer:e.name,producer_version:e.version,kind:e.outputKind}))};
    const job=path.match(/^\/v1\/reprocessing\/([a-f0-9]{64})$/);
    if(job&&method==='GET') {
      const row=(await s.stores.control.query('SELECT * FROM reprocess_jobs WHERE id=$1',[job[1]])).rows[0];
      if(!row)throw new HttpError(404,'reprocess_job_missing');return row;
    }
    const derivative=path.match(/^\/v1\/derivatives\/([a-f0-9]{64})(?:\/(activate))?$/);
    if(derivative) {
      const row=(await s.stores.derived.query('SELECT * FROM derived_artifacts WHERE id=$1',[derivative[1]])).rows[0];
      if(!row)throw new HttpError(404,'derivative_not_found');
      if(method==='GET'&&!derivative[2])return {...row,content:undefined,content_base64:row.content.toString('base64'),
        source:row.event_id?'nocheh:event:'+row.event_id:null,guarded:'/v1/guards/derived_artifacts/'+row.id};
      if(method==='POST'&&derivative[2]==='activate') {
        const body=exact(input,['expected_revision','operation_id']);
        return s.selections.activate({store:'derived',kind:'artifact',id:row.id,input_hash:row.content_hash},body.expected_revision as number|null,string(body.operation_id,200));
      }
    }
    const guard=path.match(/^\/v1\/guards\/(events|artifacts|derived_artifacts)\/([a-f0-9]{64})(?:\/(history)|\/revisions\/(\d+))?$/);
    if(guard) {
      const id=guard[1]+':'+guard[2];
      if(method==='GET'&&guard[3])return s.guards.history(id,q.has('before')?Number(q.get('before')):undefined);
      if(method==='GET'&&guard[4]) {
        const revision=Number(guard[4]);if(!Number.isInteger(revision)||revision<1||revision>2147483647)throw new HttpError(400,'invalid_revision');
        const row=(await s.stores.derived.query('SELECT * FROM guard_revisions WHERE source_id=$1 AND revision=$2',[id,revision])).rows[0];
        if(!row)throw new HttpError(404,'guard_revision_missing');return {...row,content:JSON.parse(row.content.toString()),search_text:undefined};
      }
      if(method==='GET') {
        const row=(await s.stores.derived.query(`SELECT s.*,r.content,r.author FROM guard_sources s LEFT JOIN guard_revisions r
          ON r.source_id=s.id AND r.revision=s.active_revision WHERE s.id=$1`,[id])).rows[0];
        return row?{...row,input:JSON.parse(row.input.toString()),content:row.content?JSON.parse(row.content.toString()):null}:{id,state:'pending',active_revision:null};
      }
      if(method==='POST'&&!guard[3]&&!guard[4]) {
        const body=exact(input,['expected_revision','operation_id','content','restore_revision']);
        if(('content' in body)===('restore_revision' in body))throw new HttpError(400,'guard_change_required');
        return 'restore_revision' in body?s.guards.restore(id,body.expected_revision as number|null,Number(body.restore_revision),string(body.operation_id,200)):
          s.guards.edit(id,body.expected_revision as number|null,body.content,string(body.operation_id,200));
      }
    }
    if(path==='/v1/memory/provenance'&&method==='POST') {
      const body=exact(input,['workspace','audience','conclusion_ids']);
      return s.provenance.read(identity(body.workspace),string(body.audience,256),body.conclusion_ids as string[],await s.guards.state());
    }
    throw new HttpError(405,'method_not_allowed');
  }
  async handle(principal:Reader,req:IncomingMessage,res:ServerResponse,url:URL):Promise<boolean> {
    if(!this.owns(url.pathname))return false;
    admin(principal); // Reject scoped callers before parsing any mutation body.
    const max=url.pathname.startsWith('/v1/original-files/')||url.pathname.startsWith('/v1/imports/derivatives')||url.pathname.startsWith('/v1/imports/legacy/files/')?70*1024*1024:['/v1/imports/sources','/v1/imports/legacy'].includes(url.pathname)?32*1024*1024:8*1024*1024;
    const result=await this.request(principal,req.method??'GET',url,req.method==='POST'?await readJson(req,max):undefined);
    if(Buffer.isBuffer(result)){res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store'});res.end(result);return true;}
    json(res,200,result);return true;
  }
}
