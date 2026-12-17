/**
 * Status messages (ADR-0396): one switch for each Telegram group of the project shown. On, Nocheh keeps one pinned
 * message in that group that lists its open tasks by stage and edits it as the tasks change. It is off until the owner
 * turns it on, because it is a message from Nocheh in the group.
 *
 * Under each is the switch for its "Open board" button (ADR-0398): a link under the message that opens the project's
 * board on the phone. It shows in the group only while the bot has a main Mini App, which the owner sets in BotFather.
 */
import * as React from 'react';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {Card, CardHeader, Switch} from '../../ui/core';
import {useFeedback} from '../../ui/overlay';
import {useCommand} from '../memory/shared';

type StatusState = 'off' | 'waiting' | 'shown' | 'not_pinned' | 'no_permission' | 'refused' | 'unconfirmed';
type StatusGroup = {id: string; name: string | null; on: boolean; state: StatusState; button: boolean};
/** `app`: whether the bot has a main Mini App for the button to open; null while Telegram has not said. */
type StatusList = {groups: StatusGroup[]; app: boolean | null};

/** What became of a group's message, in the owner's words; a problem says what to change. */
const states: Record<StatusState, {text: string; problem?: boolean}> = {
  off: {text: 'Off: Nocheh sends no status message here.'},
  waiting: {text: 'On. The message is on its way.'},
  shown: {text: 'On. The message is pinned in the group.'},
  not_pinned: {
    text: 'The message is in the group, but Nocheh may not pin it. Make Nocheh an admin that can pin messages, then turn this off and on.',
    problem: true,
  },
  no_permission: {text: 'Nocheh may not send or change messages in this group. It tries again later.', problem: true},
  refused: {text: 'Telegram refused the message. Nocheh tries again later.', problem: true},
  unconfirmed: {
    text: 'Telegram never confirmed the message, so Nocheh does not send it again by itself. Check the group, then turn this off and on.',
    problem: true,
  },
};

export function StatusMessages({scope}: {scope: string}) {
  const list = useResource<StatusList>(`/tasks/status-messages?scope=${encodeURIComponent(scope)}`, 15000);
  const command = useCommand();
  const feedback = useFeedback();
  const groups = list.data?.groups ?? [];
  if (!groups.length) return null;
  const turn = async (group: StatusGroup, on: boolean) => {
    const name = group.name?.trim() || 'the group';
    if (await command.run('/tasks/status-messages', {group: group.id, on}))
      feedback.toast(
        on ? `Nocheh will pin a status message in ${name}.` : `Nocheh removes its status message from ${name}.`,
      );
    else feedback.toast('That did not save. Try again.');
  };
  const app = list.data?.app ?? null;
  const turnButton = async (group: StatusGroup, button: boolean) => {
    const name = group.name?.trim() || 'the group';
    if (await command.run('/tasks/status-messages', {group: group.id, on: group.on, button}))
      feedback.toast(
        !button
          ? `The status message in ${name} loses its button.`
          : app === false
            ? `Saved. The button shows in ${name} once the bot has a main Mini App.`
            : `The status message in ${name} gets an “Open board” button.`,
      );
    else feedback.toast('That did not save. Try again.');
  };
  /** What the button's switch means for one group now; a step the owner still has to take reads as a problem. */
  const buttonState = (group: StatusGroup): {text: React.ReactNode; problem?: boolean} => {
    if (!group.on) return {text: 'Turn the status message on first: the button sits under it.'};
    if (!group.button)
      return {text: 'Off. On, anyone in the group opens the project’s board on their phone from the message.'};
    if (app === false)
      return {
        text: (
          <>
            Not shown yet: the bot has no main Mini App. Set it once in BotFather, as{' '}
            <a href={href('settings', {view: 'telegram', tab: 'miniapp'})} className="text-accent-text hover:underline">
              Settings › Telegram › Mini app
            </a>{' '}
            says. The button appears within 10 minutes.
          </>
        ),
        problem: true,
      };
    if (app === null) return {text: 'On. Nocheh is asking Telegram whether the bot has a main Mini App.'};
    return {text: 'On. Members open the project’s board from it; anyone else sees a closed page.'};
  };
  return (
    <Card>
      <CardHeader
        title="Status message in the group"
        description="One message in the group that lists its open tasks by stage, with who each waits on. Nocheh pins it and edits it in place as tasks change, without sound. It is the only message Nocheh sends for this, and only in the groups you turn on here. Nocheh must be an admin of the group that can pin messages. It can carry one button that opens the board on the phone."
      />
      <ul className="mt-3 divide-y divide-line border-t border-line" aria-label="Status messages">
        {groups.map(group => {
          const name = group.name?.trim() || 'Group';
          const state = states[group.state] ?? states.off;
          const button = buttonState(group);
          return (
            <li key={group.id} className="space-y-2.5 px-5 py-3">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-medium break-words" dir="auto">
                    {name}
                  </p>
                  <p className={state.problem ? 'mt-0.5 text-xs text-warn' : 'mt-0.5 text-xs text-muted'}>
                    {state.text}
                  </p>
                </div>
                <Switch
                  checked={group.on}
                  disabled={command.busy}
                  label={`Status message in ${name}`}
                  onChange={on => void turn(group, on)}
                />
              </div>
              <div className="flex items-center justify-between gap-4 border-s-2 border-line ps-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium">“Open board” button under it</p>
                  <p className={button.problem ? 'mt-0.5 text-xs text-warn' : 'mt-0.5 text-xs text-muted'}>
                    {button.text}
                  </p>
                </div>
                <Switch
                  checked={group.button}
                  disabled={command.busy || !group.on}
                  label={`Open board button in ${name}`}
                  onChange={on => void turnButton(group, on)}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
