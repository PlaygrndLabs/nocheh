import {HttpError} from './http.js';
import {isChatKind} from './chat-wire.js';

/**
 * `private_chats` (step 4) splits the private chats of people other than the owner (members' chats, and the chats of
 * people who wrote to Nocheh privately without being members) from the rest: `hide` leaves them out, `only` keeps only
 * them. The dashboard's Messages list asks for `hide` by default, so these chats never show when the owner shares their
 * screen, and for `only` under its "Members' chats" filter. Without it nothing changes. `private_scopes` is what it
 * resolved to: the events.scope values of those chats, read from the control store's chat rows (otherPrivateScopes in
 * src/stores/chats.ts), never from a chat directory this process may not have loaded. Until they are resolved, the split
 * shows nothing either way (fail closed).
 *
 * `topic` narrows a chosen chat (`scope`) to one of its topics, by the topic's own id in its app: it only leaves out more
 * of what the chat alone shows.
 */
export type ArchiveFilters={kind:''|'incoming'|'assistant';scope:string;topic?:string;reply:''|'approval_pending'|'pending'|'running'|'failed'|'done'|'ambiguous'|'suppressed'|'cancelled'|'not_started';
 private_chats?:'hide'|'only';private_scopes?:readonly string[]};

export function archiveFilters(input:{get(name:string):string|null}):ArchiveFilters{
 const kind=input.get('kind')??'',scope=input.get('scope')??'',reply=input.get('reply')??'',privateChats=input.get('private_chats')??'',topic=input.get('topic')??'';
 if(!['','incoming','assistant'].includes(kind)||scope.length>256||!['','approval_pending','pending','running','failed','done','ambiguous','suppressed','cancelled','not_started'].includes(reply)
  ||!['','hide','only'].includes(privateChats)||!!topic&&(!scope||topic.length>64))
  throw new HttpError(400,'invalid_archive_filter');
 return {kind:kind as ArchiveFilters['kind'],scope,reply:reply as ArchiveFilters['reply'],
  ...(topic?{topic}:{}),...(privateChats?{private_chats:privateChats as 'hide'|'only'}:{})};
}

export function matchesArchiveFilters(row:{kind?:string;scope?:string;topic?:string},state:string|undefined,filters:ArchiveFilters,actionState?:string){
 const incoming=isChatKind(row.kind)||row.kind==='browser_input',assistant=row.kind?.endsWith('_delivered_message')===true;
 return (!filters.kind||filters.kind==='incoming'&&incoming||filters.kind==='assistant'&&assistant)
  &&(!filters.scope||row.scope===filters.scope)&&(!filters.topic||row.topic===filters.topic)
  &&(!filters.private_chats||!!filters.private_scopes&&filters.private_scopes.includes(row.scope??'')===(filters.private_chats==='only'))
  &&(!filters.reply||isChatKind(row.kind)&&(filters.reply==='approval_pending'?actionState==='proposed':filters.reply==='not_started'?!state:state===filters.reply));
}

/** The SQL parameters of the private-chat split for `(<p1>::text[] IS NULL OR (scope=ANY(<p1>))=<p2>)`; a split whose
 * scopes are not resolved matches nothing. */
export function privateChatsParams(filters:ArchiveFilters):[readonly string[]|null,boolean] {
 if(!filters.private_chats)return [null,false];
 return filters.private_scopes?[filters.private_scopes,filters.private_chats==='only']:[[],true];
}

/** The parameter `topicSql` takes, when a topic is asked for. */
export const topicParams=(filters:ArchiveFilters):string[]=>filters.topic?[filters.topic]:[];

/** The SQL that keeps one topic's messages among the events `e`, with the topic as the parameter `param`, such as '$7';
 * empty without a topic. A message is in the topic it was captured in, a reaction in that of the message it reacts to. */
export function topicSql(filters:ArchiveFilters,param:string):string {
 if(!filters.topic)return '';
 const captured="o.metadata->'audience'->>'topic_state'='known' AND o.metadata->'audience'->>'chat_id'=e.scope AND o.metadata->'audience'->>'topic_id'="+param;
 return ' AND (EXISTS (SELECT 1 FROM source_observations o WHERE o.event_id=e.id AND '+captured+') OR EXISTS (SELECT 1 FROM source_relations t'
  +' JOIN source_revisions v ON v.object_id=t.target_id JOIN source_observations o ON o.revision_id=v.id'
  +" WHERE t.event_id=e.id AND t.kind='reaction_to' AND "+captured+'))';
}
