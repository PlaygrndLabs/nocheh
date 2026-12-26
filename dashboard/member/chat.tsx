/**
 * The messages a task comes from, shown as the chat they were sent in (ADR-0524), in the members' app: only those of
 * the groups the member is in. A task that comes from none of them shows nothing.
 */
import * as React from 'react';
import type {MemberDetail} from '../../src/member-app-wire';
import type {TaskMessages} from '../../src/task-messages-wire';
import {Button} from '@/components/ui/button';
import {openInTelegram} from '../lib/telegram';
import {cn} from '../lib/utils';
import {Chat, ChatSkeleton} from '../ui/chat';
import {memberApi} from './api';
import {problem, useToast, useWords} from './shared';

const edge = 'rounded-xl border';

export function MemberChat({
  task,
  frame,
}: {
  task: MemberDetail;
  /** What stands around the chat, once there is one. */
  frame: (chat: React.ReactNode) => React.ReactNode;
}) {
  const {t} = useWords();
  const toast = useToast();
  const [own, setOwn] = React.useState<TaskMessages | 'failed' | null>(null);
  const [wide, setWide] = React.useState<TaskMessages | null>(null);
  const [around, setAround] = React.useState(false);
  const load = React.useCallback(() => {
    setOwn(null);
    memberApi.messages(task.id).then(setOwn, () => setOwn('failed'));
  }, [task.id]);
  React.useEffect(load, [load]);
  const show = async (next: boolean) => {
    setAround(next);
    if (!next || wide) return;
    try {
      setWide(await memberApi.messages(task.id, true));
    } catch (error) {
      setAround(false);
      const found = problem(error);
      if (found) toast(t(found.word), true);
    }
  };
  if (own === 'failed')
    return frame(
      <div className={cn('space-y-2 bg-info/8 p-4 text-sm', edge)}>
        <p>{t('chat_failed')}</p>
        <Button variant="outline" size="sm" onClick={load}>
          {t('try_again')}
        </Button>
      </div>,
    );
  // One that Nocheh worked on comes from messages, so its place is kept while they are read.
  if (!own)
    return task.activity.some(({actor}) => actor.kind === 'nocheh') ? frame(<ChatSkeleton className={edge} />) : null;
  if (!own.messages.length) return null;
  return frame(
    <Chat
      chat={(around && wide) || own}
      around={around && !!wide}
      loading={around && !wide}
      onAround={next => void show(next)}
      read={file => memberApi.file(task.id, file.id)}
      openLink={openInTelegram}
      locale="en"
      className={edge}
    />,
  );
}
