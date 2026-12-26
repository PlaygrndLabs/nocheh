/**
 * The messages a task comes from, shown as the chat they were sent in (ADR-0524), for the owner: in the task's panel on
 * the dashboard and on its page in the phone app. A task that comes from none, such as one typed in, shows nothing.
 */
import * as React from 'react';
import type {TaskMessage, TaskMessageFile, TaskMessages} from '../../../src/task-messages-wire';
import {apiBase, authedFetch} from '../../lib/api';
import {refreshResources, useResource} from '../../lib/resource';
import {Chat, ChatSkeleton} from '../../ui/chat';
import {useFeedback} from '../../ui/overlay';
import {LoadError} from '../../ui/states';
import type {Detail} from './model';

export function TaskChat({
  task,
  frame,
  className,
  ...rest
}: {
  task: Detail;
  /** What stands around the chat, once there is one. */
  frame: (chat: React.ReactNode) => React.ReactNode;
  save?: (file: TaskMessageFile) => void;
  original?: (message: TaskMessage) => string | undefined;
  openLink?: (address: string) => void;
  className?: string;
}) {
  const feedback = useFeedback();
  const [around, setAround] = React.useState(false);
  const path = '/tasks/' + task.id + '/messages';
  const own = useResource<TaskMessages>(path, 30000);
  const wide = useResource<TaskMessages>(around ? path + '/around' : null, 30000);
  const failed = around && !wide.data && !!wide.error;
  React.useEffect(() => {
    if (!failed) return;
    setAround(false);
    feedback.toast('Couldn’t load the chat around these messages.', 'bad');
  }, [failed, feedback]);
  if (!own.data) {
    if (own.error) return frame(<LoadError what="the chat" className="m-3" onRetry={() => void refreshResources()} />);
    return task.activity.some(entry => entry.message) ? frame(<ChatSkeleton className={className} />) : null;
  }
  if (!own.data.messages.length) return null;
  return frame(
    <Chat
      chat={(around && wide.data) || own.data}
      around={around && !!wide.data}
      loading={around && !wide.data}
      onAround={setAround}
      read={async file => {
        const response = await authedFetch(`${apiBase}/tasks/${task.id}/files/${file.id}`, {cache: 'no-store'});
        if (!response.ok) throw new Error('file_unavailable');
        return response.blob();
      }}
      className={className}
      {...rest}
    />,
  );
}
