/**
 * The chats messages are kept in: what each is called, which are other people's own, and where a message is. The archive
 * keeps an original under its app's own chat id, or an imported chat's; what a chat is comes from the chat directory,
 * never from that id (ADR-0252).
 */
import {useChatDirectory} from '../../lib/chat-directory';
import {appIds, byTopicKey, currentAppId, isOn, shortIdLabel, type Chat, type FindChat} from '../../lib/chats-model';
import type {ImportJob} from '../../lib/messages-format';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';

/**
 * Whether a chat is someone else's private chat with Nocheh, or a topic of one (step 4): a member's, or the chat of
 * someone who wrote to Nocheh privately without being a member. Read from what the directory says the chat is, never
 * from its id. Messages keeps these under their own "Members' chats" filter.
 */
export function otherPrivate(chat: Chat | null, find: FindChat): boolean {
  if (!chat || chat.owner) return false;
  const base = chat.kind === 'topic' ? find(chat.parent_space) : chat;
  return base?.kind === 'private' && !base.owner;
}

/** The chat filter's value for every other person's private chat at once; no chat id starts with a colon. */
export const membersChats = ':members';

/** What the chat filter asks the archive for: one chat or its topic, the members' chats, or (by default) the rest. */
export function chatFilter(chat: string, topic?: string): Record<string, string> {
  if (chat === membersChats) return {private_chats: 'only'};
  return chat ? {scope: chat, ...(topic ? {topic} : {})} : {private_chats: 'hide'};
}

/**
 * The chat an address names: an id the archive keeps messages under, or one of Nocheh's chats by its own id, as a topic
 * has no other. `value` is its option in the filter.
 */
export function chosenChat(
  key: string,
  scopes: readonly string[],
  find: FindChat,
): {value: string; scope: string; topic?: string} {
  const chat = scopes.includes(key) ? null : find(key);
  if (!chat) return {value: key, scope: key};
  const scope = currentAppId(chat) ?? chat.parent_space ?? key;
  return chat.kind === 'topic' && chat.topic_key ? {value: key, scope, topic: chat.topic_key} : {value: scope, scope};
}

/** What the archive keeps an imported chat under while it belongs to none of Nocheh's chats. */
export const importScope = (chat: {id: string; type?: string}) => `desktop:${chat.type ?? 'unknown'}:${chat.id}`;
/** An imported chat, or the list of an import's files: neither is in the chat directory. */
const imported = (scope: string) => scope.startsWith('desktop:') || scope.startsWith('import:');
/** Imported chats by the id they are kept under, as their export names them. */
export function importNames(jobs: readonly ImportJob[] | null | undefined): Map<string, string> {
  const names = new Map<string, string>();
  for (const job of jobs ?? [])
    for (const chat of job.preview?.chats ?? []) if (chat.name?.trim()) names.set(importScope(chat), chat.name.trim());
  return names;
}

/** A private chat that is not the owner's, by its person's name: “Mira Chen’s private chat”. */
export function otherPrivateName(chat: Chat): string {
  const name = chat.name?.trim();
  if (name) return `${name}’s private chat`;
  const label = currentAppId(chat);
  return label ? 'Private chat ' + label : 'A private chat';
}

/** A chat's own name, or a plain description when no name is known. */
function nameOf(chat: Chat | null): string {
  if (!chat) return 'Unknown chat';
  if (chat.kind === 'private') return chat.owner ? 'Private chat' : otherPrivateName(chat);
  if (chat.name) return chat.name;
  if (chat.kind === 'topic') return chat.topic_key ? 'Topic ' + chat.topic_key : 'A topic';
  const label = currentAppId(chat);
  if (chat.kind === 'group') return label ? 'Group ' + label : 'A group';
  return label ? 'Chat ' + label : 'Unknown chat';
}

/**
 * Turns a stored chat into its name. An archive original keeps the app's own chat id (its scope), which names a chat
 * through the chat directory's app ids, current or old; a job or a browser capture names its chat by Nocheh's id.
 */
export function useChatNames(): (scope: string) => string {
  const chats = useChatDirectory(60000);
  return scope => {
    if (scope && imported(scope)) return 'Imported chat';
    const chat = chats.find(scope) ?? chats.byAppId(scope);
    return chat?.kind === 'topic' && chat.parent_name ? `${chat.parent_name} › ${nameOf(chat)}` : nameOf(chat);
  };
}

/** Where a message is, from the outside in: its chat, then its topic. A chat Nocheh knows links to its own page. */
export type Place = {name: string; href?: string; private?: boolean}[];
export function useMessagePlace(): (scope: string, topic?: string | null) => Place {
  const chats = useChatDirectory(60000);
  const imports = importNames(useResource<ImportJob[]>('/jobs', 60000).data);
  const step = (chat: Chat) => ({
    name: nameOf(chat),
    href: href('chats', {chat: chat.space_id}),
    private: chat.kind === 'private',
  });
  return (scope, topic) => {
    if (imported(scope)) return [{name: imports.get(scope) ?? 'Imported chat'}];
    const chat = chats.find(scope) ?? chats.byAppId(scope);
    const inside = chats.find(topic);
    return [chat ? step(chat) : {name: nameOf(null)}, ...(inside ? [step(inside)] : [])];
  };
}

export type ChatOption = {value: string; label: string};
/** The chats messages are kept in, for the filter: grouped by what they are, a group's topics under it. */
export function chatOptions(
  scopes: readonly {scope: string; events: number}[],
  directory: {items: readonly Chat[]; find: FindChat; byAppId: FindChat; complete: boolean},
  imports: ReadonlyMap<string, string>,
): {label: string; options: ChatOption[]}[] {
  const {items, find, byAppId, complete} = directory;
  const yours: ChatOption[] = [],
    here: ChatOption[] = [],
    away: ChatOption[] = [],
    history: ChatOption[] = [],
    members: ChatOption[] = [];
  const kept = scopes
    // The list of an import's files holds no messages.
    .filter(({scope}) => !scope.startsWith('import:'))
    .map(({scope, events}) => {
      const chat = imported(scope) ? null : (find(scope) ?? byAppId(scope));
      return {scope, events, chat, name: imported(scope) ? (imports.get(scope) ?? 'Imported chat') : nameOf(chat)};
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const {scope, events, chat, name} of kept) {
    // Two groups may have one name: the short id tells which, as a card or a notice does.
    const twin = kept.some(other => other.chat && chat && other.chat.space_id !== chat.space_id && other.name === name);
    const title = [name, twin && shortIdLabel(chat)].filter(Boolean).join(' ') + otherId(scope, chat);
    const option = {value: scope, label: `${title} · ${events.toLocaleString()}`};
    if (imported(scope) || chat?.state === 'archived') history.push(option);
    // A chat the directory hasn't named yet counts as a member's, so it never shows in the main list by mistake.
    else if (chat ? otherPrivate(chat, find) : !complete) members.push(option);
    else {
      const list = chat?.kind === 'private' ? yours : isOn(chat) ? here : away;
      list.push(option);
      // Topics someone wrote in, under the group as it is now.
      if (chat && scope === currentAppId(chat))
        for (const topic of items
          .filter(item => item.kind === 'topic' && item.parent_space === chat.space_id && item.observed_at)
          .sort(byTopicKey))
          list.push({value: topic.space_id, label: `\u00a0\u00a0› ${nameOf(topic)}`});
    }
  }
  return [
    {label: 'Your chat', options: yours},
    {label: 'Groups Nocheh is in', options: here},
    {label: 'Off or left', options: away},
    {label: 'Imported history', options: history},
    {label: 'Members’ chats', options: members},
  ].filter(group => group.options.length);
}

/** One chat can have messages under more than one id; says which these are when it isn't its app's own id now. */
function otherId(scope: string, chat: Chat | null): string {
  const ids = appIds(chat);
  if (!ids.length || scope === currentAppId(chat)) return '';
  return ids.includes(scope) ? ', before its upgrade' : ', outside Telegram';
}
