/** The table of members, and the daily message and schedule caps every member shares. */
import {useState} from 'react';
import {Contact} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {
  DAILY_MESSAGES_MAX,
  DAILY_MESSAGES_MIN,
  MEMBER_SCHEDULES_MAX,
  MEMBER_SCHEDULES_MIN,
  type MemberList as Members,
  type MemberSettingsResult,
} from '../../../src/member-wire';
import type {Person} from '../../lib/chats-model';
import {setParams} from '../../lib/routes';
import {cn} from '../../lib/utils';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadingRows} from '../../ui/states';
import {Dot} from '../../ui/status';
import {ActionError, useAction} from '../chats/shared';
import {memberHref} from './hooks';
import {byName, groupSummary, memberError, personMeta, personName, type MemberAnswer} from './model';

/** Members on one page of the table. */
const PAGE = 10;

export function MemberList({
  list,
  loading,
  known,
}: {
  list: Members | null;
  loading: boolean;
  known: ReadonlyMap<string, Person>;
}) {
  const [page, setPage] = useState(0);
  const members = [...(list?.members ?? [])].sort(byName(known));
  const paused = members.filter(member => member.state === 'paused').length;
  const last = Math.max(0, Math.ceil(members.length / PAGE) - 1);
  const current = Math.min(page, last);
  const none = <span className="text-muted-foreground max-sm:hidden">—</span>;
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
              <TableHead scope="col">Telegram</TableHead>
              <TableHead scope="col">State</TableHead>
              <TableHead scope="col">Groups</TableHead>
              <TableHead scope="col">Private chat</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.slice(current * PAGE, (current + 1) * PAGE).map(member => {
              const meta = personMeta(member, known);
              return (
                <TableRow key={member.id}>
                  <TableCell className="max-w-0 sm:w-[30%] stacked:w-full stacked:max-w-none">
                    <a
                      href={memberHref(member.id)}
                      onClick={event => {
                        event.preventDefault();
                        setParams({member: member.id});
                      }}
                      className="block truncate font-medium hover:underline"
                      dir="auto"
                    >
                      {personName(member, known)}
                    </a>
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap text-muted-foreground">{meta || none}</TableCell>
                  <TableCell className="text-sm whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5">
                      <Dot tone={member.state === 'paused' ? 'warn' : 'good'} />
                      {member.state === 'paused' ? 'Paused' : 'Active'}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                    {groupSummary(member)}
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                    <span className="sm:hidden">Private chat </span>
                    <span>{member.permissions.private_chat ? 'On' : 'Off'}</span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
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

/** One whole number every member shares, typed with its own Save; the answer shows at once. */
function MemberCap({
  id,
  field,
  title,
  line,
  hint,
  label,
  min,
  max,
  success,
  value,
  onSaved,
}: {
  id: string;
  field: 'daily_messages' | 'member_schedules';
  title: string;
  line: (value: number) => string;
  hint: string;
  label: string;
  min: number;
  max: number;
  success: (value: number) => string;
  value: number;
  onSaved: (answer: MemberAnswer) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const action = useAction(memberError);
  const text = draft ?? String(value);
  const number = Number(text);
  const valid = Number.isSafeInteger(number) && number >= min && number <= max;
  const range = `Choose a whole number from ${min} to ${max.toLocaleString()}.`;
  const save = async () => {
    if (!valid || number === value) return;
    const saved = await action.run<MemberSettingsResult>(
      id,
      '/members/settings',
      {[field]: number},
      {success: success(number)},
    );
    if (saved) {
      onSaved(saved);
      setDraft(null);
    }
  };
  return (
    <Section className="px-4 py-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{line(value)}</p>
          <p className={cn('mt-1 text-xs', draft !== null && !valid ? 'text-destructive' : 'text-muted-foreground')}>
            {draft !== null && !valid ? range : hint}
          </p>
        </div>
        <form
          className="flex max-w-full items-end gap-2"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
        >
          <FormField label={label} htmlFor={id} className="w-80 min-w-0 shrink">
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              step={1}
              value={text}
              disabled={action.busy === id}
              onChange={event => {
                setDraft(event.target.value);
                action.clear();
              }}
            />
          </FormField>
          <Action variant="outline" type="submit" busy={action.busy === id} disabled={!valid || number === value}>
            Save
          </Action>
        </form>
      </div>
      <ActionError text={action.error} />
    </Section>
  );
}

/** The daily message cap: how many times each member may talk to Nocheh in a UTC day, across all their groups. */
export function DailyMessages({value, onSaved}: {value: number; onSaved: (answer: MemberAnswer) => void}) {
  return (
    <MemberCap
      id="daily-messages"
      field="daily_messages"
      title="Daily messages"
      line={value =>
        `Each member can talk to Nocheh ${value.toLocaleString()} ${value === 1 ? 'time' : 'times'} a day.`
      }
      hint="Across all their groups, per UTC day. Past it they get one short reply in that group. You have no limit."
      label="Times each member may ask Nocheh a day"
      min={DAILY_MESSAGES_MIN}
      max={DAILY_MESSAGES_MAX}
      success={number => `Each member can talk to Nocheh ${number.toLocaleString()} times a day.`}
      value={value}
      onSaved={onSaved}
    />
  );
}

/** How many schedules each member with Personal assistant may keep. */
export function MemberSchedules({value, onSaved}: {value: number; onSaved: (answer: MemberAnswer) => void}) {
  return (
    <MemberCap
      id="member-schedules"
      field="member_schedules"
      title="Schedules per member"
      line={value => `Each member with Personal assistant can keep ${value} ${value === 1 ? 'schedule' : 'schedules'}.`}
      hint="They set them by asking in their private chat with Nocheh. Each run uses your provider. You have no limit."
      label="Schedules each member may keep"
      min={MEMBER_SCHEDULES_MIN}
      max={MEMBER_SCHEDULES_MAX}
      success={number => `Each member can keep ${number} ${number === 1 ? 'schedule' : 'schedules'}.`}
      value={value}
      onSaved={onSaved}
    />
  );
}
