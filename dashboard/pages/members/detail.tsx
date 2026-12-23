/**
 * One member, in three sub-tabs: their permissions; their private chat with Nocheh (step 4) and their groups; Pause or
 * Remove. Each switch posts at once with an operation ID, so a retry is never applied twice, then shows a toast; there is
 * no Save bar, so only the open sub-tab is on the page.
 */
import {ArrowLeft, UserMinus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Switch} from '@/components/ui/switch';
import type {MemberChanges, MemberItem, MemberPermission, MemberRemoved, MemberResult} from '../../../src/member-wire';
import {chatStateLabels, type Person} from '../../lib/chats-model';
import {useSubTab} from '../../lib/navigation';
import {setParams} from '../../lib/routes';
import {cn} from '../../lib/utils';
import {Action} from '../../ui/action';
import {Segmented} from '../../ui/form';
import {Section, SectionHeader} from '../../ui/section';
import {Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {SubPanel, SubTabs} from '../../ui/page';
import {useFeedback} from '../../ui/overlay';
import {useResource} from '../../lib/resource';
import {knownZones, zoneName} from '../settings/general';
import {ActionError, chatHref, useAction} from '../chats/shared';
import {byName, memberError, personMeta, personName, presenceLabel, type MemberAnswer} from './model';

/** The three things talking to Nocheh lets a member do, under it, in the owner's words. */
const permissions: {key: MemberPermission; title: string; hint: string}[] = [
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
    hint: 'Opens web pages and uses connected tools without asking you, unless the model built an address or input that could carry data. Commands still ask you, Notion is never used in a group, and each chat’s tool switches still apply.',
  },
];

const subTabs = [
  {id: 'can', label: 'What they can do'},
  {id: 'chats', label: 'Private chat and groups'},
  {id: 'pause', label: 'Pause or remove'},
] as const;
const subTabIds = subTabs.map(item => item.id);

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
  const action = useAction(memberError);
  const {confirm} = useFeedback();
  const name = personName(member, known);
  const meta = personMeta(member, known);
  const allowed = member.permissions;
  const paused = member.state === 'paused';
  const busy = !!action.busy;
  const change = async (key: string, changes: MemberChanges, success: string) => {
    const answer = await action.run<MemberResult>(key, '/members/' + member.id, {changes}, {success});
    if (answer?.member) onSaved(answer);
  };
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
  const [tab, setTab] = useSubTab(subTabIds);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap-reverse items-start justify-between gap-x-4 gap-y-2">
        <header className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-lg font-semibold" dir="auto">
              {name}
            </h2>
            {paused ? <StatusBadge tone="warn">Paused</StatusBadge> : <StatusBadge tone="good">Active</StatusBadge>}
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {[
              meta,
              Number.isNaN(added.getTime())
                ? null
                : 'Member since ' + added.toLocaleDateString(undefined, {dateStyle: 'medium'}),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </header>
        {/* Back to the table of members, and the way straight to another member. */}
        <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:justify-between">
          <Button variant="ghost" size="sm" onClick={() => setParams({member: null, tab: null})}>
            <ArrowLeft aria-hidden /> All members
          </Button>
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
        </div>
      </div>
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
      <SubTabs label="This member" tabs={[...subTabs]} value={tab} onChange={setTab} />
      {tab === 'can' && (
        <SubPanel id="can" current={tab}>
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
                  void change(
                    'talk',
                    {talk: on},
                    on ? `${name} can talk to Nocheh again.` : `${name} can’t talk to Nocheh now.`,
                  )
                }
              />
              {permissions.map(({key, title, hint}) => (
                <Row
                  key={key}
                  id={'member-' + key}
                  title={title}
                  hint={hint}
                  nested
                  checked={allowed[key]}
                  disabled={busy || !allowed.talk}
                  onChange={on =>
                    void change(key, {[key]: on}, `${title.replace(/ \(.*\)$/, '')}: ${on ? 'on' : 'off'}.`)
                  }
                />
              ))}
              <div className="flex flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium">Tasks</p>
                  <p className="text-sm text-muted-foreground">
                    {allowed.tasks === 'read' ? 'Read only' : 'Read and write'}, in groups and the members’ app: the
                    whole task list of each project with a group they joined.
                  </p>
                </div>
                <Segmented
                  label="Tasks"
                  value={allowed.tasks}
                  disabled={busy}
                  options={[
                    {value: 'write', label: 'Read and write'},
                    {value: 'read', label: 'Read only'},
                  ]}
                  onChange={tasks =>
                    void change(
                      'tasks',
                      {tasks},
                      tasks === 'read' ? `${name} can only read tasks now.` : `${name} can read and change tasks.`,
                    )
                  }
                />
              </div>
              <Row
                id="member-reminders"
                title="Reminders to themselves"
                hint={
                  allowed.tasks === 'read'
                    ? 'Needs Tasks read and write. Their switch is kept for when you give it back.'
                    : 'They set reminders on tasks, in groups and the members’ app, and Nocheh sends each to their private chat with it. Off, they can’t set any. With their private chat off, the app can’t set one, and one they set in a group comes to you.'
                }
                nested
                checked={allowed.reminders}
                disabled={busy || allowed.tasks === 'read'}
                onChange={on =>
                  void change(
                    'reminders',
                    {reminders: on},
                    on ? `${name} can set reminders to themselves.` : `${name} can’t set reminders now.`,
                  )
                }
              />
            </div>
            <p className="border-t px-4 py-3 text-sm text-muted-foreground">
              Members open the app from the menu button in their private chat with Nocheh.
            </p>
          </Section>
        </SubPanel>
      )}
      {tab === 'chats' && (
        <SubPanel id="chats" current={tab}>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Section>
              <SectionHeader
                title="Private chat"
                description="Their own chat with Nocheh in Telegram. Group talk off doesn’t stop it."
              />
              <div className="border-t">
                <Row
                  id="member-private-chat"
                  title="Private chat with Nocheh"
                  hint="They can ask Nocheh about the groups they joined and see the tasks of those groups’ projects. There it only reads: no posts, jobs, web pages or task changes. You can read the chat under Messages › Members’ chats. Off, or paused, they get one short reply a day instead."
                  checked={allowed.private_chat}
                  disabled={busy}
                  onChange={on =>
                    void change(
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
                      ? 'They set their own schedules by asking in their private chat, such as a morning brief, and each result comes there with no card. Runs read only what they may read. They see their schedules in the members’ app; you see all of them on the Schedules page. Off, their schedules stop running and are kept.'
                      : 'Needs Private chat with Nocheh. Their switch is kept for when you give it back.'
                  }
                  nested
                  checked={allowed.assistant}
                  disabled={busy || !allowed.private_chat}
                  onChange={on =>
                    void change(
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
                    void change(
                      'time_zone',
                      {time_zone: zone},
                      zone ? `${name}’s time zone is ${zoneName(zone)}.` : `${name} uses your time zone again.`,
                    )
                  }
                />
              </div>
            </Section>
            <Section>
              <SectionHeader
                title="Groups"
                description="Where they may talk to Nocheh. A group they join later is on until you switch it off. Their first message in a group is enough to talk there; posts into it from another group and their jobs there wait until Telegram has shown them in it."
              />
              {member.groups.length ? (
                <ul className="divide-y border-t">
                  {member.groups.map(group => {
                    const [presence, tone] = presenceLabel(group.telegram);
                    const title = group.title?.trim() || 'Unnamed group';
                    return (
                      <li key={group.chat_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <a
                            href={chatHref(group.chat_id)}
                            className="block truncate text-sm font-medium hover:underline"
                            dir="auto"
                          >
                            {title}
                          </a>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <StatusBadge tone={tone}>{presence}</StatusBadge>
                            {group.new && <StatusBadge tone="info">New here</StatusBadge>}
                            {group.state !== 'active' && (
                              <span className="text-xs text-muted-foreground">
                                Nocheh here: {chatStateLabels[group.state]}
                              </span>
                            )}
                          </div>
                        </div>
                        <Switch
                          checked={group.on}
                          disabled={busy}
                          aria-label={`${name} in ${title}`}
                          onCheckedChange={on =>
                            void change(
                              'group:' + group.chat_id,
                              {groups: {[group.chat_id]: on}},
                              on ? `${name} can talk in ${title}.` : `${name} is off in ${title}.`,
                            )
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="px-4 py-4 text-sm text-muted-foreground">
                  No groups yet. They show once Telegram shows them in a group.
                </p>
              )}
            </Section>
          </div>
        </SubPanel>
      )}
      {tab === 'pause' && (
        <SubPanel id="pause" current={tab}>
          <Section>
            <SectionHeader title="Pause or remove" />
            <div className="border-t">
              <Row
                id="member-pause"
                title="Pause this member"
                hint="Stops everything they do, in every group and in their private chat: talk, jobs, posts and tool runs. Their switches are kept."
                checked={paused}
                disabled={busy}
                onChange={on =>
                  void change(
                    'state',
                    {state: on ? 'paused' : 'active'},
                    on ? `${name} is paused.` : `${name} is active again.`,
                  )
                }
              />
              <div className="flex flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium">Remove this member</p>
                  <p className="text-sm text-muted-foreground">
                    Deletes them and their switches, and their private chat stops. Their tasks, reminders and messages
                    stay.
                  </p>
                </div>
                <Action
                  variant="destructive"
                  busy={action.busy === 'remove'}
                  disabled={busy}
                  onClick={() => void remove()}
                >
                  <UserMinus aria-hidden /> Remove
                </Action>
              </div>
            </div>
          </Section>
        </SubPanel>
      )}
      <ActionError text={action.error} />
    </div>
  );
}

function Row({
  id,
  title,
  hint,
  checked,
  disabled,
  nested,
  onChange,
}: {
  id: string;
  title: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  nested?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-4 border-t py-2.5 pr-4 first:border-t-0',
        nested ? 'pl-10' : 'pl-4',
      )}
    >
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium">
          {title}
        </label>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} aria-label={title} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t py-2.5 pr-4 pl-4">
      <div className="min-w-0">
        <label htmlFor="member-time-zone" className="text-sm font-medium">
          Time zone
        </label>
        <p className="text-sm text-muted-foreground">
          Their new schedules, quiet hours, reminders and the 4 AM start of their chat’s day follow it. They can change
          it too, in the members’ app or by asking.
        </p>
      </div>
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
    </div>
  );
}
