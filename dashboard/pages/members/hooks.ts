/** The Members routes as the dashboard reads them, shared by the Members page and a group's "Members here" card. */
import {useMemo} from 'react';
import type {MemberChanges, MemberItem, MemberList, MemberResult} from '../../../src/member-wire';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {currentAppId, type Chat, type IdentityGroup, type Person} from '../../lib/chats-model';
import {useFeedback} from '../../ui/overlay';
import {useAction} from '../chats/shared';
import {knownPeople, localLawsLine, memberError, personName, type MemberAnswer, type PromptTexts} from './model';

/** Every member, the people seen in Nocheh's groups who are not members, the groups Nocheh is in and the daily cap. */
export const useMembers = () => useResource<MemberList>('/members', 30000);

/** Telegram's names for people by Telegram user ID, for a member or person whose account has no name yet. */
export function useKnownPeople(): ReadonlyMap<string, Person> {
  const identities = useResource<{groups: IdentityGroup[]}>('/telegram/identities', 60000);
  return useMemo(() => knownPeople(identities.data?.groups ?? []), [identities.data]);
}

/**
 * Who a private chat is with, as a member: null for someone who is none, and undefined until the members are loaded.
 * Nocheh answers there while they are active and may have a private chat with it.
 */
export function useChatMember(): (chat: Chat) => MemberItem | null | undefined {
  const list = useMembers();
  return chat => list.data && (list.data.members.find(member => member.telegram_id === currentAppId(chat)) ?? null);
}
export const answersPrivately = (member: MemberItem | null | undefined) =>
  member?.state === 'active' && member.permissions.private_chat;

/**
 * Changes to a member, from the table or their own page: each posts at once with an operation ID, so a retry is never
 * applied twice, and `onSaved` shows what it answered. Pausing stops what they are doing now, so it asks first.
 */
export function useMemberChanges(known: ReadonlyMap<string, Person>, onSaved: (answer: MemberAnswer) => void) {
  const action = useAction(memberError);
  const {confirm} = useFeedback();
  const change = async (member: MemberItem, key: string, changes: MemberChanges, success: string) => {
    const answer = await action.run<MemberResult>(key, '/members/' + member.id, {changes}, {success});
    if (answer?.member) onSaved(answer);
  };
  const pause = async (member: MemberItem, on: boolean) => {
    const name = personName(member, known);
    if (
      on &&
      !(await confirm({
        title: `Pause ${name}?`,
        body: 'Stops everything they do, in every group and in their private chat: talk, jobs, posts and tool runs. Their switches are kept for when you resume them.',
        confirm: 'Pause',
      }))
    )
      return;
    await change(
      member,
      'state',
      {state: on ? 'paused' : 'active'},
      on ? `${name} is paused.` : `${name} is active again.`,
    );
  };
  return {action, change, pause};
}

/** A member's page, and the add flow, started with a person Nocheh has seen when one is given. */
export const memberHref = (id: string) => href('members', {member: id});
export const addMemberHref = (account: string | null = null) => href('members', {add: account ?? 'new'});

/** The owner-only line about local laws on reading members' private chats, from the editable texts (Settings › Assistant). */
export function useLocalLaws(): string | null {
  const prompts = useResource<PromptTexts>('/prompts', 300000);
  return localLawsLine(prompts.data);
}
