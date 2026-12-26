// The Notes page's list of chat profiles, kept apart from the page so it can be tested on its own.

export type Profile = {
  scope: string;
  profile: string;
  owner?: boolean;
  revision?: number;
  private_answer?: boolean;
  /** Where a private answer was asked, as its first line names it, and when it ran (ADR-0249). */
  answer_group?: string;
  answer_at?: string;
  /** A member's own private chat with Nocheh (step 4): its scope is that chat. Never the owner's. */
  member?: boolean;
  /** Your question about a member, answered from their private chat in your chat (step 4b): its own profile, never
   * carried into your conversation. */
  member_read?: boolean;
  /** Whether the profile is on disk, its setup (guard epoch), and whether it is the newest setup of its chat, the one its
   * turns use now; a chat keeps one profile per setup, so after a reinstall it is listed more than once. */
  exists?: boolean;
  guard_epoch?: number;
  latest?: boolean;
};

/** One part of the picker, such as "Earlier notes", with its profiles in the order shown. */
export type ProfileGroup = {label: string; profiles: Profile[]};

/**
 * The Notes page's profiles as its picker groups them. "Chats" holds the notes in use now: your private chat, the groups,
 * then members' chats. A chat listed more than once (one per setup) keeps its older notes under "Earlier notes", oldest
 * first; one that was never written (not on disk) is left out when the chat has notes from another setup. "Answers in
 * private" holds what each private answer, and each of your questions about a member, wrote on its own, newest first. The
 * page opens on your private chat's current notes.
 */
export function notesProfiles(listed: Profile[]): {list: Profile[]; groups: ProfileGroup[]; first: Profile | null} {
  const usable = listed.filter(
    p => p.exists !== false || !listed.some(q => q !== p && q.scope === p.scope && q.latest),
  );
  const answer = (p: Profile) => !!p.private_answer || !!p.member_read;
  const order = (p: Profile) => (p.owner ? 0 : p.member ? 2 : 1);
  const asked = (p: Profile) => Date.parse(p.answer_at ?? '') || 0;
  // A sort keeps the listed order of the ones it finds equal.
  const own = usable.filter(p => !answer(p)).sort((a, b) => order(a) - order(b));
  const scopes = [...new Set(own.map(p => p.scope))];
  const groups = [
    {label: 'Chats', profiles: own.filter(p => p.latest !== false)},
    {
      label: 'Earlier notes',
      profiles: own
        .filter(p => p.latest === false)
        .sort(
          (a, b) => scopes.indexOf(a.scope) - scopes.indexOf(b.scope) || (a.guard_epoch ?? 0) - (b.guard_epoch ?? 0),
        ),
    },
    {label: 'Answers in private', profiles: usable.filter(answer).sort((a, b) => asked(b) - asked(a))},
  ].filter(group => group.profiles.length);
  const list = groups.flatMap(group => group.profiles);
  return {list, groups, first: list.find(p => p.owner && p.latest) ?? list[0] ?? null};
}

/** An earlier setup's notes for a chat listed more than once, numbered oldest first: " · earlier notes 1". */
export function earlierSuffix(p: Profile, list: Profile[]): string {
  if (p.latest !== false || p.private_answer || p.member_read) return '';
  const earlier = list.filter(q => q.scope === p.scope && q.latest === false && !q.private_answer && !q.member_read);
  return earlier.length > 1 ? ' · earlier notes ' + (earlier.indexOf(p) + 1) : ' · earlier notes';
}
