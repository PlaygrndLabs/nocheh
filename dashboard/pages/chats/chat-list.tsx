/**
 * Every chat, as a tree: your own, then each group Nocheh is in with its topics under it and the project it belongs to.
 * Other people's private chats, and groups Nocheh is no longer in, are folded away at the end.
 */
import {useDeferredValue, useState} from 'react';
import {FolderX, Hash, RefreshCw, Search, User, Users, UsersRound} from 'lucide-react';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {apiPost} from '../../lib/api';
import {useServedGroups} from '../../lib/chat-directory';
import {refreshResources} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {
  chatError,
  chatName,
  chatStateLabels,
  chatTree,
  hasTwin,
  isOn,
  shortIdLabel,
  switchable,
  type Chat,
} from '../../lib/chats-model';
import {SearchField} from '../../ui/toolbar';
import {Action} from '../../ui/action';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {Dot} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {FEW_TOPICS, many, Tree, TreeLink, TreeRow} from '../../ui/tree';
import {answersPrivately, useChatMember} from '../members/hooks';
import {useProjects, type Project} from '../projects/shared';
import {chatHref, useChats} from './shared';

/** Chats on one page of the table, not counting the topics under them. */
const PAGE = 10;

type Group = ReturnType<typeof chatTree>['groups'][number];
/** One line at the top of the tree: a chat, or a fold of the chats that need no attention. */
type Entry = {chat: Chat} | Group | {fold: 'private'; chats: Chat[]} | {fold: 'gone'; groups: Group[]};

/** A group Nocheh is in, or is on its way out of. */
const here = (group: Chat) => switchable(group) || group.state === 'pending' || !group.state;

function entries({privates, groups}: ReturnType<typeof chatTree>): Entry[] {
  const others = privates.filter(chat => !chat.owner),
    gone = groups.filter(({group}) => !here(group));
  return [
    ...privates.filter(chat => chat.owner).map(chat => ({chat})),
    ...groups.filter(({group}) => here(group)),
    ...(others.length ? [{fold: 'private' as const, chats: others}] : []),
    ...(gone.length ? [{fold: 'gone' as const, groups: gone}] : []),
  ];
}

/** The page's first line: "Nocheh is on in 2 groups and 5 private chats." */
export function ChatSummary() {
  const {items, more} = useChats();
  const memberOf = useChatMember();
  const groups = items.filter(chat => chat.kind === 'group' && isOn(chat)).length;
  const people = items.filter(
    chat => chat.kind === 'private' && (chat.owner || answersPrivately(memberOf(chat))),
  ).length;
  if (!items.length || more) return 'Every chat Nocheh is in, and what each one may do.';
  return `Nocheh is on in ${many(groups, 'group')} and ${many(people, 'private chat')}.`;
}

export function ChatList() {
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);
  const {directory, identities, items, more} = useChats(deferred);
  const served = useServedGroups(30000);
  const [refreshing, setRefreshing] = useState(false);
  const [page, setPage] = useState(0);
  const {toast} = useFeedback();

  const {projects, own, assignments} = useProjects();
  /** The project a group is in, as its own choice says; a topic follows its group. */
  const projectOf = (group: Chat): Project | 'ask' | undefined => {
    const mine = own.find(row => row.space_id === group.space_id);
    if (mine?.mode === 'assigned') return projects.find(project => project.id === mine.project_id);
    // "None" is an answer too, so only a group nobody answered for is asked about.
    const choice = projects.some(project => project.state === 'active');
    return isOn(group) && !!assignments.data && mine?.mode !== 'none' && choice ? 'ask' : undefined;
  };
  const rows = entries(chatTree(items, identities.data?.groups ?? [], deferred));
  const last = Math.max(0, Math.ceil(rows.length / PAGE) - 1);
  const current = Math.min(page, last);
  const shown = rows.slice(current * PAGE, (current + 1) * PAGE);
  // Telegram is asked about the groups Nocheh is on in, not the chats this list loaded or found: up to 50 a press, those
  // checked longest ago first, and the answer counts the others not checked in the last hour. When they can't be read,
  // the server decides.
  const canRefresh = served.items.length > 0 || !!served.error;

  const refreshNames = async () => {
    setRefreshing(true);
    try {
      const result = await apiPost<{chats: {chat_id: string}[]; remaining?: number}>('/telegram/chats/refresh', {});
      await refreshResources();
      // An upgraded group answers twice; it is one group.
      const count = new Set(result?.chats?.map(chat => chat.chat_id)).size;
      const remaining = result?.remaining ?? 0;
      // A press checks at most 50, so the toast never says the next one checks them all.
      toast(
        `Checked ${count} ${count === 1 ? 'group' : 'groups'} with Telegram.` +
          (remaining > 0
            ? ` ${remaining} more ${remaining === 1 ? 'hasn’t' : 'haven’t'} been checked in the last hour. Press again to check more.`
            : ''),
      );
    } catch (error) {
      toast(chatError(error), 'bad');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Section>
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <SearchField
          label="Find a chat"
          className="flex-1 basis-64 sm:max-w-sm"
          id="chat-search"
          value={query}
          placeholder="Find a chat by name or Telegram ID"
          onChange={event => {
            setPage(0);
            setQuery(event.target.value);
          }}
        />
        <Action
          variant="ghost"
          size="sm"
          className="text-muted-foreground sm:ml-auto"
          busy={refreshing}
          disabled={!canRefresh}
          title="Asks Telegram for the current group names. Nothing is sent to anyone."
          onClick={() => void refreshNames()}
        >
          {!refreshing && <RefreshCw aria-hidden />}
          {refreshing ? 'Checking with Telegram…' : 'Refresh group names'}
          <span className="sr-only"> (asks Telegram for names; nothing is sent to anyone)</span>
        </Action>
      </div>
      {directory.error && !directory.data && (
        <LoadError className="m-3" what="chats" onRetry={() => void refreshResources()} />
      )}
      {!directory.data && !directory.error && <LoadingRows rows={5} />}
      {directory.data && (
        <>
          {directory.error && <p className="px-4 pt-3 text-xs text-warning">The list may be out of date.</p>}
          {!rows.length ? (
            <EmptyState icon={Search} title={deferred ? 'No chats match' : 'No chats yet'}>
              {deferred
                ? 'Try another name or ID.'
                : 'Message the bot in Telegram, or add it to a group, and the chat shows up here.'}
            </EmptyState>
          ) : (
            <Tree label="Chats" columns={['Chat', 'Project', 'Nocheh here']} openAll={!!deferred.trim()}>
              {shown.map(entry =>
                'chat' in entry ? (
                  <ChatRow key={entry.chat.space_id} chat={entry.chat} />
                ) : 'group' in entry ? (
                  <GroupRow
                    key={entry.group.space_id}
                    {...entry}
                    project={projectOf(entry.group)}
                    twin={hasTwin(entry.group, items)}
                  />
                ) : entry.fold === 'private' ? (
                  <TreeRow
                    key="private"
                    id="private-chats"
                    name="other people’s private chats"
                    icon={UsersRound}
                    open={false}
                    title={<span className="font-medium">Private chats</span>}
                    holds={many(entry.chats.length, 'person', 'people')}
                    cells={[null, null]}
                  >
                    {entry.chats.map(chat => (
                      <ChatRow key={chat.space_id} chat={chat} />
                    ))}
                  </TreeRow>
                ) : (
                  <TreeRow
                    key="gone"
                    id="gone-groups"
                    name="the groups Nocheh isn’t in"
                    icon={FolderX}
                    open={false}
                    quiet
                    title={<span className="font-medium">Nocheh isn’t in these</span>}
                    holds={many(entry.groups.length, 'group')}
                    cells={[null, null]}
                  >
                    {entry.groups.map(item => (
                      <GroupRow
                        key={item.group.space_id}
                        {...item}
                        project={projectOf(item.group)}
                        twin={hasTwin(item.group, items)}
                      />
                    ))}
                  </TreeRow>
                ),
              )}
            </Tree>
          )}
          <Pager
            page={current}
            hasNext={current < last}
            onPage={setPage}
            summary={
              more && !deferred
                ? 'Not every chat could be loaded. Search to find others.'
                : rows.length > PAGE
                  ? `Page ${current + 1} of ${last + 1}`
                  : undefined
            }
          />
        </>
      )}
    </Section>
  );
}

/** Where Nocheh stands in a chat: your own private chat is on, a member's follows their switches. */
function Here({chat}: {chat: Chat}) {
  const memberOf = useChatMember();
  const member = chat.kind === 'private' && !chat.owner ? memberOf(chat) : undefined;
  if (member === null) return <span className="text-muted-foreground">Not a member</span>;
  const state =
    chat.kind !== 'private'
      ? chat.state
      : chat.owner || answersPrivately(member)
        ? 'active'
        : member && ('off' as const);
  if (!state) return null;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Dot tone={state === 'active' ? 'good' : 'neutral'} />
      <span className={state === 'active' ? undefined : 'text-muted-foreground'}>{chatStateLabels[state]}</span>
    </span>
  );
}

function ChatRow({chat}: {chat: Chat}) {
  const topic = chat.kind === 'topic';
  return (
    <TreeRow
      id={chat.space_id}
      name={chatName(chat)}
      icon={topic ? Hash : User}
      title={
        <TreeLink strong={!!chat.owner} href={chatHref(chat.space_id)}>
          {chatName(chat)}
        </TreeLink>
      }
      holds={chat.owner ? 'your private chat' : chat.closed && 'closed'}
      cells={[null, !topic && <Here chat={chat} />]}
    />
  );
}

function GroupRow({group, topics, project, twin}: Group & {project?: Project | 'ask'; twin: boolean}) {
  const where =
    project === 'ask' ? (
      <a href={chatHref(group.space_id)} className="text-warning underline-offset-4 hover:underline">
        Choose a project
      </a>
    ) : (
      project && (
        <>
          <a
            href={href('projects', {project: project.id})}
            className="truncate underline-offset-4 hover:text-foreground hover:underline"
            dir="auto"
          >
            {project.name}
          </a>
          {project.state === 'archived' && <span className="text-xs">archived</span>}
        </>
      )
    );
  return (
    <TreeRow
      id={group.space_id}
      name={chatName(group)}
      icon={Users}
      open={topics.length <= FEW_TOPICS}
      title={
        <>
          <TreeLink strong={isOn(group)} href={chatHref(group.space_id)}>
            {chatName(group)}
          </TreeLink>
          {twin && <ShortId value={shortIdLabel(group) ?? ''} />}
        </>
      }
      holds={topics.length > 0 && many(topics.length, 'topic')}
      // On a phone the project stands under the name.
      detail={where && <span className="hidden items-baseline gap-1.5 stacked:flex">{where}</span>}
      cells={[
        where && (
          <span className="flex max-w-56 items-baseline gap-1.5 text-muted-foreground stacked:hidden">{where}</span>
        ),
        <Here chat={group} />,
      ]}
    >
      {topics.map(topic => (
        <ChatRow key={topic.space_id} chat={topic} />
      ))}
    </TreeRow>
  );
}

/**
 * Another chat, chosen from the open chat's page: the ones beside it. From a topic, its group's other topics; from a
 * private chat, the others; from a group, the groups Nocheh is in.
 */
export function ChatSwitch({chat}: {chat: Chat}) {
  const {identities, items} = useChats();
  const {privates, groups} = chatTree(items, identities.data?.groups ?? [], '');
  const beside =
    chat.kind === 'topic'
      ? (groups.find(({group}) => group.space_id === chat.parent_space)?.topics ?? [])
      : chat.kind === 'private'
        ? privates
        : groups.map(({group}) => group).filter(group => here(group) || group.space_id === chat.space_id);
  const listed = beside.some(item => item.space_id === chat.space_id);
  if (beside.length < (listed ? 2 : 1)) return null;
  return (
    <NativeSelect
      size="sm"
      aria-label={chat.kind === 'topic' ? 'Open another topic' : 'Open another chat'}
      value={listed ? chat.space_id : ''}
      className="w-auto max-w-56"
      onChange={event => event.target.value && setParams({chat: event.target.value})}
    >
      <NativeSelectOption value="" disabled>
        Open another chat
      </NativeSelectOption>
      {beside.map(item => (
        <NativeSelectOption key={item.space_id} value={item.space_id}>
          {chatName(item)}
          {hasTwin(item, beside) && ` ${shortIdLabel(item) ?? ''}`}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** A chat's short ID after its name, as a send card or a notice adds it to a name that reads like another's. */
export function ShortId({value}: {value: string}) {
  return (
    <span
      className="shrink-0 font-mono text-xs text-muted-foreground"
      title="Short ID: a card or notice adds it after a name that reads like another chat’s"
    >
      {value}
    </span>
  );
}
