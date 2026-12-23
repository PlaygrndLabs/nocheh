/** What waits for the owner's yes or no, each as one line: its words, its icon and where it was asked. */
import {CheckCircle2, FolderTree, Send, Share2, Terminal, UserRound, type LucideIcon} from 'lucide-react';
import {useResource} from '../../lib/resource';
import type {DecisionKind} from '../../lib/supervision';
import {actionIcon, actionName, actionSummary, useChatNames, type ActionQueue, type DecisionItem} from './shared';

export function identityTitle(kind: string | undefined, name: string) {
  if (kind === 'project') return `Remember the project “${name}”?`;
  if (kind === 'binding') return `Is this account ${name}?`;
  return `Remember “${name}”?`;
}

const titles: Record<string, string> = {
  organization: 'Organize chats into projects',
  project_save: 'Save a project',
  project_assignment: 'Move a chat to a project',
  entity_rename: 'Rename someone',
  entity_correct: 'Correct something Nocheh knows',
  entity_merge: 'Treat two people as one',
  entity_unmerge: 'Separate two people',
  sharing_rule: 'Change a sharing rule',
  fact_grant: 'Let a chat use a fact',
  fact_revoke: 'Stop a chat using a fact',
};
const effects: Record<string, string> = {
  organization: 'Creates projects and moves chats into them.',
  project_save: 'Saves this project’s name, description and status. Archiving keeps its history.',
  project_assignment: 'Changes which project this chat belongs to.',
  entity_rename: 'Changes the name Nocheh shows for them.',
  entity_correct: 'Replaces what Nocheh believes with your correction. The old version is kept in history.',
  entity_merge: 'Links these as the same person. Check the evidence first.',
  entity_unmerge: 'Undoes a link between two people. The earlier decision stays in history.',
  sharing_rule: 'Changes which chats share with which, and how.',
  fact_grant: 'Lets this chat use the wording below.',
  fact_revoke: 'Stops this chat using the fact from now on. Messages already sent stay sent.',
};
export const proposalTitle = (kind: string) => titles[kind] ?? 'Change how memory is organized';
export const proposalEffect = (kind: string) => effects[kind] ?? 'Applies the exact change shown.';

const icons: Record<DecisionKind, LucideIcon> = {
  controlled_action: Terminal,
  telegram_action: Send,
  memory_access: Share2,
  entity: UserRound,
  knowledge: FolderTree,
};
export type DecisionLine = {title: string; summary: string; where: string; Icon: LucideIcon};

/** Reads a waiting decision as its line. The Inbox and Home show the same words. */
export function useDecisionLine(): (item: DecisionItem) => DecisionLine {
  const queue = useResource<ActionQueue>('/tools/actions', 15000);
  const requests = useResource<{requests?: {id: string; wording: string | null}[]}>('/memory-access/requests', 30000);
  const chat = useChatNames();
  const actions = [...(queue.data?.actions ?? []), ...(queue.data?.telegram ?? [])];
  return item => {
    const action = actions.find(a => a.id === item.id);
    const summary = item.summary ?? (action ? actionSummary(action) : '');
    const Icon = item.kind === 'controlled_action' ? actionIcon(item.title) : (icons[item.kind] ?? CheckCircle2);
    switch (item.kind) {
      case 'controlled_action':
        return {
          Icon,
          title: actionName(item.title),
          summary,
          where: item.source_scope ? 'Asked in ' + chat(item.source_scope) : '',
        };
      case 'telegram_action':
        return {
          Icon,
          title: 'Send a Telegram message',
          summary,
          where: item.destination ? 'To ' + chat(item.destination) : '',
        };
      case 'memory_access':
        return {
          Icon,
          title: 'Share a fact with ' + chat(item.destination),
          summary: item.summary ?? requests.data?.requests?.find(r => r.id === item.id)?.wording ?? '',
          where: '',
        };
      case 'entity':
        return {
          Icon,
          title: identityTitle(item.subject_kind ?? undefined, item.title),
          summary: item.summary ?? 'Nocheh noticed this name in a conversation.',
          where: item.also_called?.length ? 'Also called ' + item.also_called.join(', ') : '',
        };
      default:
        return {
          Icon,
          title: proposalTitle(item.title),
          summary: proposalEffect(item.title),
          where: item.source_scope ? 'Suggested in ' + chat(item.source_scope) : '',
        };
    }
  };
}
