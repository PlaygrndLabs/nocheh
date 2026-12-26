/**
 * A group's pinned task list (ADR-0396, ADR-0402): one switch for each Telegram group of a project. On, Nocheh keeps
 * one pinned message in that group that lists its open tasks by stage and edits it as the tasks change. It is off
 * until the owner turns it on, because it is a message from Nocheh in the group.
 *
 * The message has an "Open board" button (ADR-0398) that opens the project's board on the phone. It comes with the
 * message, with no switch of its own, and shows in the group only while the bot has a main Mini App, which the owner
 * sets in BotFather. The switch is on the group's line in Tasks › Topics and on the group's own page in Chats.
 */
import {Pin} from 'lucide-react';
import {Switch} from '@/components/ui/switch';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {Section, SectionHeader} from '../../ui/section';
import {useFeedback} from '../../ui/overlay';
import {useCommand} from '../memory/shared';

type StatusState = 'off' | 'waiting' | 'shown' | 'not_pinned' | 'no_permission' | 'refused' | 'unconfirmed';
type StatusGroup = {id: string; name: string | null; on: boolean; state: StatusState};
/** `app`: whether the bot has a main Mini App for the button to open; null while Telegram has not said. */
type StatusList = {groups: StatusGroup[]; app: boolean | null};

/** What became of a group's message, in the owner's words; a problem says what to change. */
const states: Record<StatusState, {text: string; problem?: boolean}> = {
  off: {text: 'Off: Nocheh sends no message here.'},
  waiting: {text: 'On. The message is on its way.'},
  shown: {text: 'On. The task list is pinned in the group.'},
  not_pinned: {
    text: 'The message is in the group, but not pinned. Telegram lets a bot pin only when it is an admin of the group with the “Pin messages” right: the members’ “Pin messages” permission is not enough for a bot. Once Nocheh is such an admin, it pins the message by itself within 10 minutes. Or pin the message yourself in the group: Nocheh keeps editing that same message, and this notice goes away within 10 minutes.',
    problem: true,
  },
  no_permission: {text: 'Nocheh may not send or change messages in this group. It tries again later.', problem: true},
  refused: {text: 'Telegram refused the message. Nocheh tries again later.', problem: true},
  unconfirmed: {
    text: 'Telegram never confirmed the message, so Nocheh does not send it again by itself. Check the group, then turn this off and on.',
    problem: true,
  },
};

export const aboutPinned =
  'One message in the group that lists its open tasks by stage, with who each waits on. Nocheh pins it and edits it in place as tasks change, without sound. It is the only message Nocheh sends for this, and only where you turn it on. Its “Open board” button opens the project’s board on the phone. Nocheh must be an admin of the group that can pin messages.';

const groupName = (group: StatusGroup) => group.name?.trim() || 'Group';

/** Turns a group's message on or off, and says so. */
function usePinTurn() {
  const command = useCommand();
  const feedback = useFeedback();
  const set = async (group: StatusGroup, on: boolean) => {
    const name = groupName(group);
    if (await command.run('/tasks/status-messages', {group: group.id, on}))
      feedback.toast(on ? `Nocheh will pin the task list in ${name}.` : `Nocheh removes its task list from ${name}.`);
    else feedback.toast('That did not save. Try again.');
  };
  return {busy: command.busy, set};
}

/** One group's switch, what became of its message, and what its button still waits for. */
function GroupSwitch({group, app}: {group: StatusGroup; app: boolean | null}) {
  const turn = usePinTurn();
  const state = states[group.state] ?? states.off;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="font-medium">Pinned task list</p>
          <p className={state.problem ? 'mt-0.5 text-xs text-warning' : 'mt-0.5 text-xs text-muted-foreground'}>
            {state.text}
          </p>
        </div>
        <Switch
          checked={group.on}
          disabled={turn.busy}
          aria-label={`Pin task list in ${groupName(group)}`}
          onCheckedChange={on => void turn.set(group, on)}
        />
      </div>
      {group.on && app === false && (
        <p className="text-xs text-warning">
          Its “Open board” button is not shown yet: the bot has no main Mini App. Set it once in BotFather, as{' '}
          <a href={href('settings', {view: 'telegram', tab: 'miniapp'})} className="link">
            Settings › Telegram › Mini app
          </a>{' '}
          says. The button appears within 10 minutes.
        </p>
      )}
      {group.on && app === true && (
        <p className="text-xs text-muted-foreground">
          Its “Open board” button opens the project’s board for members; anyone else sees a closed page.
        </p>
      )}
    </div>
  );
}

/** The pinned lists of one project's groups. */
export const usePinned = (project: string) =>
  useResource<StatusList>(`/tasks/status-messages?scope=${encodeURIComponent(project)}`, 15000).data;

/** A group's switch on its own line in the Topics tab. What it means is said once, under the table; a problem beside it. */
export function PinSwitch({group: id, pinned}: {group: string; pinned: StatusList | null}) {
  const group = pinned?.groups.find(item => item.id === id);
  const turn = usePinTurn();
  if (!group) return null;
  const state = states[group.state] ?? states.off;
  const button = group.on && pinned?.app === false;
  return (
    <span
      className="mr-2 inline-flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground"
      title={state.text}
    >
      {(state.problem || button) && (
        <a
          href={href('chats', {chat: id, tab: 'tasks'})}
          className="link text-warning"
          title={state.problem ? state.text : 'Its “Open board” button is not shown yet: the bot has no main Mini App.'}
        >
          Needs a look
        </a>
      )}
      <Pin aria-hidden className="hidden size-3.5 stacked:block" />
      <span className="stacked:hidden">Pinned list</span>
      <Switch
        size="sm"
        checked={group.on}
        disabled={turn.busy}
        aria-label={`Pin task list in ${groupName(group)}`}
        onCheckedChange={on => void turn.set(group, on)}
      />
    </span>
  );
}

/** One group's switch on its own page in Chats: shown for a Telegram group of a project that Nocheh is on in. */
export function GroupStatusMessage({chat}: {chat: string}) {
  const list = useResource<StatusList>('/tasks/status-messages?group=' + encodeURIComponent(chat), 15000);
  const group = list.data?.groups.find(item => item.id === chat);
  if (!group) return null;
  return (
    <Section aria-label="Pin task list in this group">
      <SectionHeader title="Pin task list in this group" description={aboutPinned} />
      <div className="border-t px-4 py-3">
        <GroupSwitch group={group} app={list.data?.app ?? null} />
      </div>
    </Section>
  );
}
