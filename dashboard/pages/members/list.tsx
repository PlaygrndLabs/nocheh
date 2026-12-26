/** The table of members, and the two limits every member shares. */
import {useState} from 'react';
import {Contact} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {
  DAILY_MESSAGES_MAX,
  DAILY_MESSAGES_MIN,
  MEMBER_SCHEDULES_MAX,
  MEMBER_SCHEDULES_MIN,
  type MemberItem,
  type MemberList as Members,
  type MemberSettingsResult,
} from '../../../src/member-wire';
import {apiPost} from '../../lib/api';
import type {Person} from '../../lib/chats-model';
import {useDraftSource} from '../../lib/drafts';
import {refreshResources} from '../../lib/resource';
import {cn} from '../../lib/utils';
import {Action} from '../../ui/action';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {EmptyState, LoadingRows} from '../../ui/states';
import {Dot, StatusBadge} from '../../ui/status';
import {TreeLink} from '../../ui/tree';
import {ActionError, chatHref} from '../chats/shared';
import {memberHref, useMemberChanges} from './hooks';
import {
  byName,
  groupTitle,
  memberError,
  memberGroups,
  memberHandle,
  personName,
  talksIn,
  type MemberAnswer,
} from './model';

/** Members on one page of the table, and the groups named in a member's row. */
const PAGE = 10,
  NAMED = 3;

export function MemberList({
  list,
  loading,
  known,
  onSaved,
}: {
  list: Members | null;
  loading: boolean;
  known: ReadonlyMap<string, Person>;
  onSaved: (answer: MemberAnswer) => void;
}) {
  const [page, setPage] = useState(0);
  const {action, pause} = useMemberChanges(known, onSaved);
  const [changing, setChanging] = useState('');
  const members = [...(list?.members ?? [])].sort(byName(known));
  const paused = members.filter(member => member.state === 'paused').length;
  const last = Math.max(0, Math.ceil(members.length / PAGE) - 1);
  const current = Math.min(page, last);
  return (
    <Section>
      {loading && <LoadingRows rows={3} />}
      {list && !members.length && (
        <EmptyState icon={Contact} title="No members yet">
          Add someone Nocheh has seen in your groups, or add them by their Telegram user ID.
        </EmptyState>
      )}
      {members.length > 0 && (
        <Table stack aria-label="Members">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Member</TableHead>
              <TableHead scope="col">Groups</TableHead>
              <TableHead scope="col">Private chat</TableHead>
              <TableHead scope="col">State</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.slice(current * PAGE, (current + 1) * PAGE).map(member => {
              const name = personName(member, known);
              const handle = memberHandle(member, known);
              const stopped = member.state === 'paused';
              return (
                <TableRow key={member.id} className={cn(stopped && 'text-muted-foreground')}>
                  <TableCell className="stacked:min-w-0 stacked:flex-1 stacked:basis-40">
                    <TreeLink strong href={memberHref(member.id)} className="text-foreground">
                      {name}
                    </TreeLink>
                    {handle && <span className="block text-xs text-muted-foreground">{handle}</span>}
                  </TableCell>
                  <TableCell className="stacked:order-3 stacked:w-full">
                    <GroupNames member={member} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground stacked:order-4 stacked:w-full stacked:text-xs">
                    <span className="hidden stacked:inline">Private chat: </span>
                    {member.permissions.private_chat ? 'On' : 'Off'}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5">
                        <Dot tone={stopped ? 'warn' : 'good'} />
                        {stopped ? 'Paused' : 'Active'}
                      </span>
                      <Action
                        variant="outline"
                        size="xs"
                        className="rounded-full px-2.5 text-foreground"
                        busy={!!action.busy && changing === member.id}
                        disabled={!!action.busy}
                        aria-label={`${stopped ? 'Resume' : 'Pause'} ${name}`}
                        onClick={() => {
                          setChanging(member.id);
                          void pause(member, !stopped);
                        }}
                      >
                        {stopped ? 'Resume' : 'Pause'}
                      </Action>
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {action.error && (
        <div className="px-4 pb-3">
          <ActionError text={action.error} />
        </div>
      )}
      <Pager
        page={current}
        hasNext={current < last}
        onPage={setPage}
        summary={
          members.length
            ? `${members.length} ${members.length === 1 ? 'member' : 'members'}` + (paused ? `, ${paused} paused` : '')
            : undefined
        }
      />
    </Section>
  );
}

/** The groups a member is in, by name: a switched-off one is quiet and says so. */
function GroupNames({member}: {member: MemberItem}) {
  const {here} = memberGroups(member);
  if (!here.length) return <span className="text-muted-foreground">No groups yet</span>;
  const more = here.length - NAMED;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {here.slice(0, NAMED).map(group => (
        <span key={group.chat_id} className="inline-flex min-w-0 items-center gap-1.5">
          <TreeLink href={chatHref(group.chat_id)} className={talksIn(group) ? undefined : 'text-muted-foreground'}>
            {groupTitle(group)}
          </TreeLink>
          {!talksIn(group) && <span className="text-xs text-muted-foreground">off</span>}
          {group.new && <StatusBadge tone="info">New</StatusBadge>}
        </span>
      ))}
      {more > 0 && (
        <a
          href={memberHref(member.id)}
          className="text-xs text-muted-foreground hover:underline"
          aria-label={`${more} more ${more === 1 ? 'group' : 'groups'}`}
        >
          +{more}
        </a>
      )}
    </span>
  );
}

/** The whole numbers every member shares. */
const limits = [
  {
    key: 'daily_messages',
    title: 'Messages a day',
    hint: 'Across their groups and private chat, per UTC day. Past it they get one short reply. You have no limit.',
    min: DAILY_MESSAGES_MIN,
    max: DAILY_MESSAGES_MAX,
  },
  {
    key: 'member_schedules',
    title: 'Schedules each',
    hint: 'For members with Personal assistant on. Each run uses your provider. You have no limit.',
    min: MEMBER_SCHEDULES_MIN,
    max: MEMBER_SCHEDULES_MAX,
  },
] as const;
type Limit = (typeof limits)[number];

/** What each member may use, typed here and saved together by the page's Save. */
export function MemberLimits({list, onSaved}: {list: Members; onSaved: (answer: MemberAnswer) => void}) {
  const [draft, setDraft] = useState<Partial<Record<Limit['key'], string>>>({});
  const changed = limits.filter(({key}) => draft[key] !== undefined && draft[key] !== String(list[key]));
  const problem = ({key, min, max}: Limit) => {
    const text = draft[key];
    const number = Number(text);
    if (text === undefined || (text.trim() && Number.isSafeInteger(number) && number >= min && number <= max))
      return null;
    return `Choose a whole number from ${min} to ${max.toLocaleString()}.`;
  };
  useDraftSource({
    id: 'member-limits',
    labels: changed.map(({title}) => title),
    save: async () => {
      const wrong = changed.find(problem);
      if (wrong) throw new Error(`${wrong.title}: ${problem(wrong)}`);
      let saved: MemberSettingsResult;
      try {
        saved = await apiPost<MemberSettingsResult>('/members/settings', {
          ...Object.fromEntries(changed.map(({key}) => [key, Number(draft[key])])),
          operation_id: crypto.randomUUID(),
        });
      } catch (error) {
        throw new Error(memberError(error));
      }
      onSaved(saved);
      setDraft({});
      void refreshResources();
    },
    discard: () => setDraft({}),
  });
  return (
    <Section>
      <SectionHeader title="Limits for every member" />
      <div className="border-t">
        {limits.map(limit => {
          const {key, title, hint, min, max} = limit;
          const wrong = problem(limit);
          return (
            <SettingRow key={key} title={title} htmlFor={'member-limit-' + key} description={hint}>
              <Input
                id={'member-limit-' + key}
                type="number"
                inputMode="numeric"
                min={min}
                max={max}
                step={1}
                className="block sm:ml-auto sm:w-28"
                aria-invalid={!!wrong || undefined}
                aria-describedby={wrong ? 'member-limit-problem-' + key : undefined}
                value={draft[key] ?? String(list[key])}
                onChange={event => setDraft(current => ({...current, [key]: event.target.value}))}
              />
              {wrong && (
                <p id={'member-limit-problem-' + key} className="mt-1 text-xs text-destructive sm:text-right">
                  {wrong}
                </p>
              )}
            </SettingRow>
          );
        })}
      </div>
    </Section>
  );
}
