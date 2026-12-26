/**
 * Tracking a topic from the phone: each project's groups with the topics no task tracks yet, and one tap that
 * tracks one. The project is known from the group, so nothing is asked.
 */
import {useState} from 'react';
import {Folder, Hash, Users} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import type {ChatDirectoryView} from '../lib/chat-directory';
import {byTopicKey, chatName, switchable, type Chat} from '../lib/chats-model';
import {useResource} from '../lib/resource';
import {cn} from '../lib/utils';
import {useFeedback} from '../ui/overlay';
import {LoadError, Notice} from '../ui/states';
import {SearchField} from '../ui/toolbar';
import {useCommand} from '../pages/memory/shared';
import {liveScopes, scopeName, taskQueries, type Scope, type TaskPage} from '../pages/tasks/model';
import {groupsOf} from './places';

/** Lines that fit without a search box. */
const FEW = 20;

function Line({chat, tracked, busy, onTrack}: {chat: Chat; tracked: boolean; busy: boolean; onTrack: () => void}) {
  const topic = chat.kind === 'topic';
  const Icon = topic ? Hash : Users;
  return (
    <div className={cn('flex min-h-11 items-center gap-3 pr-1 text-sm', topic ? 'pl-14' : 'pl-7')}>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 break-words" dir="auto">
        {chatName(chat)}
      </span>
      {tracked ? (
        // Only a group is listed once it is tracked, for the topics under it.
        <span className="pr-3 text-xs text-muted-foreground">Tracked</span>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="h-9 rounded-full px-4 font-normal"
          disabled={busy}
          aria-label={`Track ${chatName(chat)}`}
          onClick={onTrack}
        >
          Track
        </Button>
      )}
    </div>
  );
}

export function TrackTopics({
  scopes,
  scope: shown,
  chats,
}: {
  scopes: Scope[];
  /** The list the page shows, or 'all'. The personal list tracks nothing, so then every project is offered. */
  scope: string;
  chats: ChatDirectoryView;
}) {
  const scope = shown === 'personal' ? 'all' : shown;
  const command = useCommand();
  const feedback = useFeedback();
  const [query, setQuery] = useState('');
  const board = useResource<TaskPage>(`/tasks?${taskQueries.topics}&scope=${encodeURIComponent(scope)}&limit=200`);
  if (!board.data || !chats.directory.data)
    return board.error || chats.directory.error ? (
      <LoadError what="topics" />
    ) : (
      <Skeleton className="h-60 w-full rounded-xl" />
    );
  const projects = liveScopes(scopes).filter(row => row.id !== 'personal' && (scope === 'all' || scope === row.id));
  const tracked = new Set(board.data.tasks.map(task => task.project_id + ' ' + task.group_id));
  const track = async (project: string, chat: Chat) => {
    const name = chatName(chat);
    const body = {title: name.slice(0, 300), scope: project, group: chat.space_id, tracks_topic: true};
    if (await command.run('/tasks', body)) feedback.toast(`${name} is tracked.`);
  };
  const words = query.trim().toLocaleLowerCase();
  const matches = (chat: Chat) => chatName(chat).toLocaleLowerCase().includes(words);
  // Nocheh hears nothing in a group it is no longer in, so there is nothing to track there.
  const heard = (project: Scope) => groupsOf(project, chats.find).filter(switchable);
  const tree = projects.map(project => ({
    project,
    groups: heard(project)
      .map(group => ({
        group,
        done: tracked.has(project.id + ' ' + group.space_id),
        topics: chats.items
          .filter(chat => chat.kind === 'topic' && chat.parent_space === group.space_id)
          .filter(chat => !tracked.has(project.id + ' ' + chat.space_id))
          .sort(byTopicKey),
      }))
      .filter(entry => !entry.done || entry.topics.length),
  }));
  const lines = tree.flatMap(({groups}) => groups.flatMap(entry => [entry.group, ...entry.topics])).length;
  // A search keeps a group whole when its own name matches, else only its topics that do.
  const found = tree.map(({project, groups}) => ({
    project,
    groups: groups
      .map(entry => (matches(entry.group) ? entry : {...entry, topics: entry.topics.filter(matches)}))
      .filter(entry => matches(entry.group) || entry.topics.length),
  }));
  const placed = new Set(liveScopes(scopes).flatMap(row => row.chats ?? []));
  const loose = chats.items.some(chat => chat.kind === 'group' && switchable(chat) && !placed.has(chat.space_id));
  return (
    <div className="space-y-3">
      {command.error && <Notice tone="bad">{command.error}</Notice>}
      {lines > FEW && (
        <SearchField
          label="Find a group or topic"
          placeholder="Find a group or topic"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onClear={() => setQuery('')}
        />
      )}
      {found.map(
        ({project, groups}) =>
          (!words || !!groups.length) && (
            <section key={project.id} aria-label={scopeName(project)}>
              <h3 className="flex min-h-10 items-center gap-3 text-sm font-semibold" dir="auto">
                <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {scopeName(project)}
              </h3>
              {groups.map(({group, done, topics}) => (
                <div key={group.space_id}>
                  <Line chat={group} tracked={done} busy={command.busy} onTrack={() => void track(project.id, group)} />
                  {topics.map(topic => (
                    <Line
                      key={topic.space_id}
                      chat={topic}
                      tracked={false}
                      busy={command.busy}
                      onTrack={() => void track(project.id, topic)}
                    />
                  ))}
                </div>
              ))}
              {!groups.length && (
                <p className="pl-7 text-sm text-muted-foreground">
                  {heard(project).length
                    ? 'Everything here is tracked.'
                    : project.chats?.length
                      ? 'Nocheh is in no group of this project.'
                      : 'No group is in this project yet.'}
                </p>
              )}
            </section>
          ),
      )}
      {words && !found.some(({groups}) => groups.length) && (
        <p className="text-sm text-muted-foreground">Nothing matches.</p>
      )}
      {loose && (
        <p className="text-sm text-muted-foreground">
          A group must be in a project first. Add it to one on your dashboard, under Projects.
        </p>
      )}
    </div>
  );
}
