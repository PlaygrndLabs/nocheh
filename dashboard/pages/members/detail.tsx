/**
 * One member, on one page: their groups first, then their private chat with Nocheh (step 4), and what they can do.
 * Pause and Remove are beside their name. Each switch posts at once with an operation ID, so a retry is never applied
 * twice, then shows a toast; there is nothing here to save.
 */
import type {ReactNode} from 'react';
import {MessagesSquare, Pause, Play, UserMinus} from 'lucide-react';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Switch} from '@/components/ui/switch';
import type {MemberChanges, MemberGroup, MemberItem, MemberPermission, MemberRemoved} from '../../../src/member-wire';
import {useChatDirectory} from '../../lib/chat-directory';
import {chatStateLabels, type Person} from '../../lib/chats-model';
import {useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {Action, LinkButton} from '../../ui/action';
import {Details} from '../../ui/details';
import {Segmented} from '../../ui/form';
import {ItemHeader} from '../../ui/item-header';
import {List} from '../../ui/list';
import {useFeedback} from '../../ui/overlay';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {TreeLink} from '../../ui/tree';
import {ActionError, chatHref} from '../chats/shared';
import {knownZones, zoneName} from '../settings/general';
import {useMemberChanges} from './hooks';
import {byName, groupTitle, memberGroups, personMeta, personName, presenceNote, type MemberAnswer} from './model';

/** The three things talking to Nocheh lets a member do, under it, in the owner's words. */
const permissions: {key: MemberPermission; title: string; hint: string; more?: string}[] = [
  {
    key: 'jobs',
    title: 'Small jobs (no daily limit)',
    hint: 'Long work they approve themselves, within your job limits. A job over your cost limit still asks you.',
  },
  {
    key: 'post',
    title: 'Post to their other groups',
    hint: 'They confirm each post with a card. A group Telegram hasn’t shown them in goes to your card instead.',
  },
  {
    key: 'tools',
    title: 'Web pages and outside tools (no approval)',
    hint: 'Opens web pages and uses connected tools without asking you.',
    more: 'An address or input the model built that could carry data still asks you. Commands still ask you, Notion is never used in a group, and each chat’s tool switches still apply.',
  },
];

export function MemberDetail({
  member,
  members,
  known,
  onSaved,
}: {
  member: MemberItem;
  /** Every member, for the way straight to another one. */
  members: readonly MemberItem[];
  known: ReadonlyMap<string, Person>;
  /** Shows what a change answered at once, until the list reloads with it. */
  onSaved: (answer: MemberAnswer) => void;
}) {
  const {action, change: changeOf, pause} = useMemberChanges(known, onSaved);
  const {confirm} = useFeedback();
  const name = personName(member, known);
  const meta = personMeta(member, known);
  const allowed = member.permissions;
  const paused = member.state === 'paused';
  const busy = !!action.busy;
  const change = (key: string, changes: MemberChanges, success: string) => void changeOf(member, key, changes, success);
  const remove = async () => {
    if (
      !(await confirm({
        title: `Remove ${name} as a member?`,
        body: 'They can’t talk to Nocheh in any of your groups or in their private chat with it any more, and their switches are deleted. Their tasks and reminders stay. Their private chat stays in Messages. You can add them again later.',
        confirm: 'Remove',
        danger: true,
      }))
    )
      return;
    const removed = await action.run<MemberRemoved>(
      'remove',
      '/members/' + member.id + '/remove',
      {},
      {success: `${name} is no longer a member.`},
    );
    if (!removed) return;
    if (removed.removed) onSaved(removed);
    setParams({member: null, tab: null});
  };
  const added = new Date(member.added_at);
  // The archive names their private chat by their Telegram id; it is there once they wrote to Nocheh.
  const chat = useChatDirectory().byAppId(member.telegram_id);

  return (
    <div className="space-y-4">
      <ItemHeader
        path={[{label: 'All members', href: href('members')}]}
        title={name}
        badges={paused ? <StatusBadge tone="warn">Paused</StatusBadge> : <StatusBadge tone="good">Active</StatusBadge>}
        aside={
          <>
            <Action
              variant="outline"
              size="sm"
              busy={action.busy === 'state'}
              disabled={busy}
              onClick={() => void pause(member, !paused)}
            >
              {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
              {paused ? 'Resume' : 'Pause'}
            </Action>
            <Action
              variant="destructive"
              size="sm"
              busy={action.busy === 'remove'}
              disabled={busy}
              onClick={() => void remove()}
            >
              <UserMinus aria-hidden /> Remove
            </Action>
            {members.length > 1 && (
              <NativeSelect
                size="sm"
                aria-label="Open another member"
                value={member.id}
                className="w-auto max-w-56"
                onChange={event => setParams({member: event.target.value})}
              >
                {[...members].sort(byName(known)).map(item => (
                  <NativeSelectOption key={item.id} value={item.id}>
                    {personName(item, known)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </>
        }
      >
        <p className="text-sm text-muted-foreground">
          {[
            meta,
            Number.isNaN(added.getTime())
              ? null
              : 'Member since ' + added.toLocaleDateString(undefined, {dateStyle: 'medium'}),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </ItemHeader>
      <ActionError text={action.error} />
      {member.owner_linked && (
        <Notice tone="warn" title="This is your own Telegram account">
          You can always talk to Nocheh, so none of these switches apply to you. Remove this member to tidy up.
        </Notice>
      )}
      {paused && (
        <Notice tone="warn" title="Paused">
          They can’t talk to Nocheh in any group or in their private chat with it, and their jobs, posts and tool runs
          stop. Their switches are kept for when you resume them.
        </Notice>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="min-w-0 space-y-5">
          <Groups
            member={member}
            name={name}
            disabled={busy}
            onChange={(group, on) =>
              change(
                'group:' + group.chat_id,
                {groups: {[group.chat_id]: on}},
                on ? `${name} can talk in ${groupTitle(group)}.` : `${name} is off in ${groupTitle(group)}.`,
              )
            }
          />
          <Section>
            <SectionHeader
              title="Private chat"
              description="Their own chat with Nocheh in Telegram. Group talk off doesn’t stop it."
              action={
                chat && (
                  <LinkButton variant="ghost" href={href('messages', {chat: member.telegram_id})}>
                    <MessagesSquare aria-hidden /> Read this chat
                  </LinkButton>
                )
              }
            />
            <div className="border-t">
              <Row
                id="member-private-chat"
                title="Private chat with Nocheh"
                hint="They can ask about the groups they joined and see the tasks of those groups’ projects."
                more="There Nocheh only reads: no posts, jobs, web pages or task changes. Off, or paused, they get one short reply a day instead."
                checked={allowed.private_chat}
                disabled={busy}
                onChange={on =>
                  change(
                    'private_chat',
                    {private_chat: on},
                    on ? `${name} can talk to Nocheh privately.` : `${name} can’t talk to Nocheh privately now.`,
                  )
                }
              />
              <Row
                id="member-assistant"
                title="Personal assistant"
                hint={
                  allowed.private_chat
                    ? 'They set their own schedules by asking in their private chat, such as a morning brief.'
                    : 'Needs Private chat with Nocheh. Their switch is kept for when you give it back.'
                }
                more="Each result comes to their private chat with no card, and runs read only what they may read. They see their schedules in the members’ app; you see all of them on the Schedules page. Off, their schedules stop running and are kept."
                nested
                checked={allowed.assistant}
                disabled={busy || !allowed.private_chat}
                onChange={on =>
                  change(
                    'assistant',
                    {assistant: on},
                    on ? `${name} can set their own schedules.` : `${name}’s schedules stop now.`,
                  )
                }
              />
              <MemberTimeZone
                value={member.time_zone}
                disabled={busy}
                onChange={zone =>
                  change(
                    'time_zone',
                    {time_zone: zone},
                    zone ? `${name}’s time zone is ${zoneName(zone)}.` : `${name} uses your time zone again.`,
                  )
                }
              />
            </div>
          </Section>
        </div>
        <Section>
          <SectionHeader title="What they can do" description="In every group that is on for them." />
          <div className="border-t">
            <Row
              id="member-talk"
              title="Talk to Nocheh in groups they joined"
              hint="Off, nothing below works either. Each switch keeps its own setting for when talk is back on."
              checked={allowed.talk}
              disabled={busy}
              onChange={on =>
                change(
                  'talk',
                  {talk: on},
                  on ? `${name} can talk to Nocheh again.` : `${name} can’t talk to Nocheh now.`,
                )
              }
            />
            {permissions.map(({key, title, hint, more}) => (
              <Row
                key={key}
                id={'member-' + key}
                title={title}
                hint={hint}
                more={more}
                nested
                checked={allowed[key]}
                disabled={busy || !allowed.talk}
                onChange={on => change(key, {[key]: on}, `${title.replace(/ \(.*\)$/, '')}: ${on ? 'on' : 'off'}.`)}
              />
            ))}
            <SettingRow
              title="Tasks"
              description="The whole task list of each project with a group they joined, in groups and in the members’ app."
              more="Members open the app from the menu button in their private chat with Nocheh."
              stack
            >
              <Segmented
                label="Tasks"
                value={allowed.tasks}
                disabled={busy}
                options={[
                  {value: 'write', label: 'Read and write'},
                  {value: 'read', label: 'Read only'},
                ]}
                onChange={tasks =>
                  change(
                    'tasks',
                    {tasks},
                    tasks === 'read' ? `${name} can only read tasks now.` : `${name} can read and change tasks.`,
                  )
                }
              />
            </SettingRow>
            <Row
              id="member-reminders"
              title="Reminders to themselves"
              hint={
                allowed.tasks === 'read'
                  ? 'Needs Tasks read and write. Their switch is kept for when you give it back.'
                  : 'They set reminders on tasks, and Nocheh sends each to their private chat with it.'
              }
              more="They set them in groups and in the members’ app. Off, they can’t set any. With their private chat off, the app can’t set one, and one they set in a group comes to you."
              nested
              checked={allowed.reminders}
              disabled={busy || allowed.tasks === 'read'}
              onChange={on =>
                change(
                  'reminders',
                  {reminders: on},
                  on ? `${name} can set reminders to themselves.` : `${name} can’t set reminders now.`,
                )
              }
            />
          </div>
        </Section>
      </div>
    </div>
  );
}

/** Where they may talk to Nocheh: one line a group, with its switch. Groups they or Nocheh left are folded at the end. */
function Groups({
  member,
  name,
  disabled,
  onChange,
}: {
  member: MemberItem;
  name: string;
  disabled: boolean;
  onChange: (group: MemberGroup, on: boolean) => void;
}) {
  const {here, gone} = memberGroups(member);
  const rows = (groups: MemberGroup[]) => (
    <List className="border-t">
      {groups.map(group => (
        <li key={group.chat_id} className="flex items-center gap-4 px-4 py-2.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
            <TreeLink strong href={chatHref(group.chat_id)}>
              {groupTitle(group)}
            </TreeLink>
            {group.new && <StatusBadge tone="info">New here</StatusBadge>}
            <span className="text-xs text-muted-foreground">
              {[
                presenceNote(group.telegram),
                group.state !== 'active' && 'Nocheh here: ' + chatStateLabels[group.state],
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <Switch
            checked={group.on}
            disabled={disabled}
            aria-label={`${name} in ${groupTitle(group)}`}
            onCheckedChange={on => onChange(group, on)}
          />
        </li>
      ))}
    </List>
  );
  return (
    <Section>
      <SectionHeader
        title="Groups"
        description="Where they may talk to Nocheh. A group they join later is on until you switch it off."
      />
      {here.length ? (
        rows(here)
      ) : (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground">
          No groups yet. They show once Telegram shows them in a group.
        </p>
      )}
      {here.some(group => group.on && group.telegram === null) && (
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
          With nothing from Telegram yet, their first message there is enough to talk. Posts into it from another group,
          and their jobs there, wait until Telegram has shown them in it.
        </p>
      )}
      {gone.length > 0 && (
        <Details
          className="border-t [&>button]:px-4 [&>button]:py-2.5"
          summary={`${gone.length} ${gone.length === 1 ? 'group' : 'groups'} they or Nocheh left`}
        >
          {rows(gone)}
        </Details>
      )}
    </Section>
  );
}

/** One switch: what it lets them do, and the rarely needed detail folded under it. */
function Row({
  id,
  title,
  hint,
  more,
  checked,
  disabled,
  nested,
  onChange,
}: {
  id: string;
  title: string;
  hint: ReactNode;
  more?: ReactNode;
  checked: boolean;
  disabled: boolean;
  nested?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingRow title={title} description={hint} more={more} htmlFor={id} className={nested ? 'pl-10' : undefined}>
      <Switch id={id} aria-label={title} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </SettingRow>
  );
}

/**
 * A member's own time zone (ADR-0281), which the owner sees and sets here as the member does in the members' app or by
 * asking: their new schedules, quiet hours, reminders and the 4 AM start of their chat's day follow it. Empty is the
 * owner's own.
 */
function MemberTimeZone({
  value,
  disabled,
  onChange,
}: {
  value: string | null;
  disabled: boolean;
  onChange: (zone: string | null) => void;
}) {
  const owner = useResource<{time_zone: string}>('/tasks/settings').data?.time_zone;
  const zones = [...new Set(['UTC', ...knownZones(), ...(value ? [value] : [])])].sort();
  return (
    <SettingRow
      title="Time zone"
      htmlFor="member-time-zone"
      description="Their new schedules, quiet hours and reminders follow it."
      more="So does the 4 AM start of their chat’s day. They can change it too, in the members’ app or by asking."
      stack
    >
      <NativeSelect
        id="member-time-zone"
        value={value ?? ''}
        disabled={disabled}
        className="sm:w-56"
        onChange={event => onChange(event.target.value || null)}
      >
        <NativeSelectOption value="">Same as yours{owner ? ` (${zoneName(owner)})` : ''}</NativeSelectOption>
        {zones.map(zone => (
          <NativeSelectOption key={zone} value={zone}>
            {zoneName(zone)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </SettingRow>
  );
}
