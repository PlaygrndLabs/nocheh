/**
 * One chat's own page. Its first line says where it sits: its project, and for a topic its group. A group Nocheh is on in
 * has four short tabs: its switch, project, members and topics; its tasks; its role and tools; what it remembers. Every
 * other chat has little to set, so it is one page.
 */
import {ListChecks, MessagesSquare} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {refreshResources, useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {useParam, useSubTab} from '../../lib/navigation';
import {cn} from '../../lib/utils';
import {LinkButton} from '../../ui/action';
import {ItemHeader} from '../../ui/item-header';
import {SubPanel, SubTabs} from '../../ui/page';
import {many} from '../../ui/tree';
import {
  appIdLabel,
  byTopicKey,
  chatName,
  currentAppId,
  isGroupChat,
  isOn,
  parentOf,
  shortIdLabel,
  switchable,
  telegramProfile,
  type Chat,
} from '../../lib/chats-model';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {LoadError} from '../../ui/states';
import {AllowedActions} from './actions';
import {ChatSwitch, ShortId} from './chat-list';
import {MemoryCard} from './memory';
import {MembersHere} from './people';
import {NochehHere} from './presence';
import {PrivateChatProject, ProjectCard, useGroupProject} from './project';
import {GroupStatusMessage} from '../tasks/status-messages';
import {GroupWorkflow} from '../tasks/workflow';
import {RoleAndSkills} from './role-skills';
import {chatHref, useChat, useChats, type Telegram} from './shared';
import {ToolSwitches} from './tools';
import {TopicsCard} from './topics';

export type Permission = {
  id: string;
  kind: string;
  remaining: number;
  expires_at: string;
  revoked_at?: string | null;
};
export type SharingRuleSummary = {
  id: string;
  name: string;
  enabled: boolean;
  sources: string[];
  mode: string;
  through_group?: boolean;
};
export type ChatContext = {
  knowledge_access?: {owner_access?: boolean; sharing_rules?: SharingRuleSummary[]};
  external_actions?: {permissions?: Permission[]};
  memory?: {availability?: string};
};

const tabs = [
  {id: 'access', label: 'Overview'},
  {id: 'tasks', label: 'Tasks'},
  {id: 'role', label: 'Role and tools'},
  {id: 'memory', label: 'Memory'},
] as const;
type TabId = (typeof tabs)[number]['id'];

export function ChatDetail({space, telegram}: {space: string; telegram: Telegram}) {
  const chat = useChat(space);
  // What the chat is comes from the chat directory, never from its id (ADR-0252).
  const parentId = parentOf(chat);
  const parentChat = useChat(parentId ?? '');
  const parent = parentId ? parentChat : null;
  const {items, find, settled} = useChats();
  const context = useResource<ChatContext>('/conversations/context?space=' + encodeURIComponent(space));
  const inGroup = isGroupChat(chat, find);
  // A topic follows its group's project, so both have the group's.
  const project = useGroupProject(inGroup ? (parentId ?? space) : null);
  // A chat the directory doesn't know, or hasn't answered for yet, is no private chat, group or topic: nothing is
  // offered for it, as nothing is decided from its id.
  if (chat.kind === 'unknown') return <UnknownChat chat={chat} loading={!settled(space)} />;
  const topics: Chat[] =
    chat.kind === 'group'
      ? items.filter(item => item.kind === 'topic' && item.parent_space === space).sort(byTopicKey)
      : [];
  const parts = {chat, parent, topics, telegram, context: context.data};
  return (
    <div className="space-y-4">
      <ChatHeader chat={chat} parent={parent} topics={topics} project={project} />
      {context.error && !context.data && (
        <LoadError what="this chat’s details" onRetry={() => void refreshResources()} />
      )}
      {chat.kind === 'group' && isOn(chat) ? (
        <ServedGroup {...parts} inProject={project?.state === 'active'} />
      ) : chat.kind === 'group' ? (
        // Nothing else can be set until Nocheh is on there, but what was allowed or shared holds again once it is.
        <>
          <GroupBasics {...parts} />
          {!!context.data?.external_actions?.permissions?.length && (
            <AllowedActions chat={chat} group context={context.data} />
          )}
          <MemoryCard chat={chat} telegram={telegram} context={context.data} />
        </>
      ) : (
        <SingleChat {...parts} />
      )}
    </div>
  );
}

/** Where the chat sits, what it is, and its messages, its tasks and the chats beside it. */
function ChatHeader({
  chat,
  parent,
  topics,
  project,
}: {
  chat: Chat;
  parent: Chat | null;
  topics: Chat[];
  project: {id: string; name: string; state: string} | null;
}) {
  const label = appIdLabel(chat);
  const short = shortIdLabel(chat);
  const profile = telegramProfile(chat);
  // The archive names a chat by its app id. A topic has none of its own, so Messages is given its Nocheh id.
  const source = chat.kind === 'topic' ? chat.space_id : currentAppId(chat);
  return (
    <ItemHeader
      path={[
        {label: 'All chats', href: href('chats')},
        ...(project ? [{label: project.name, href: href('projects', {project: project.id})}] : []),
        ...(parent ? [{label: chatName(parent), href: chatHref(parent.space_id)}] : []),
      ]}
      title={chat.kind === 'private' && chat.owner ? 'Your private chat' : chatName(chat)}
      badges={
        <>
          {project?.state === 'archived' && <Badge variant="secondary">Project archived</Badge>}
          {short && <ShortId value={short} />}
        </>
      }
      aside={
        <>
          {source && (
            <LinkButton variant="ghost" href={href('messages', {chat: source})}>
              <MessagesSquare aria-hidden /> Messages
            </LinkButton>
          )}
          {project?.state === 'active' && (
            <LinkButton variant="ghost" href={href('tasks', {list: project.id})}>
              <ListChecks aria-hidden /> Tasks
            </LinkButton>
          )}
          <ChatSwitch chat={chat} />
        </>
      }
    >
      <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
        <span>
          {chat.kind === 'topic'
            ? 'Topic'
            : chat.kind === 'group'
              ? topics.length
                ? `Group · ${many(topics.length, 'topic')}`
                : 'Group'
              : 'Private chat'}
        </span>
        {profile && (
          <>
            <span aria-hidden>·</span>
            <a href={profile.href} target="_blank" rel="noreferrer" className="link font-medium" dir="ltr">
              {profile.handle}
            </a>
          </>
        )}
        {label && (
          <>
            <span aria-hidden>·</span>
            <span className="font-mono text-xs">{label}</span>
          </>
        )}
      </p>
    </ItemHeader>
  );
}

type Parts = {
  chat: Chat;
  parent: Chat | null;
  topics: Chat[];
  telegram: Telegram;
  context: ChatContext | null;
};

/** A group's first facts: whether Nocheh is on, its project, who may talk there and its topics. */
function GroupBasics({chat, topics, telegram}: Parts) {
  const on = isOn(chat);
  // Telegram lists no topics to a bot: a forum, or a group topics were already seen in, can have older ones added.
  const forum = on && (chat.is_forum === true || topics.length > 0);
  return (
    <div className={cn('grid items-start gap-5', switchable(chat) && 'lg:grid-cols-2')}>
      <div className="min-w-0 space-y-5">
        <NochehHere chat={chat} parent={null} telegram={telegram} />
        <ProjectCard chat={chat} served={on} />
        {forum && <TopicsCard group={chat} topics={topics} />}
      </div>
      {/* Who may talk in a group Nocheh is in. */}
      {switchable(chat) && <MembersHere group={chat} telegram={telegram} />}
    </div>
  );
}

/** A group Nocheh answers in, in four short screens; every panel stays on the page so its unsaved edits are kept. */
function ServedGroup({inProject, ...parts}: Parts & {inProject: boolean}) {
  const {chat, telegram, context} = parts;
  const space = chat.space_id;
  // Its tasks are its project's, so a group in none has no such tab.
  const shown = tabs.filter(tab => inProject || tab.id !== 'tasks');
  // "Tools and limits" was a tab of its own.
  const asked = useParam('tab');
  const [tab, setTab] = useSubTab<TabId>(shown.map(item => item.id));
  const current = asked === 'tools' ? 'role' : tab;
  return (
    <>
      <SubTabs label="This chat" tabs={shown} value={current} onChange={setTab} />
      <SubPanel id="access" current={current}>
        <GroupBasics {...parts} />
      </SubPanel>
      {inProject && (
        <SubPanel id="tasks" current={current}>
          {/* A group of a project can keep its task list pinned (ADR-0402). */}
          <GroupStatusMessage chat={space} />
          <GroupWorkflow chat={space} />
        </SubPanel>
      )}
      <SubPanel id="role" current={current}>
        <RoleAndSkills
          scope={space}
          where={chatName(chat)}
          audience="group"
          description="Only you set these. Every topic in this group uses them, on top of its project’s if it has one. Defaults for groups are in Settings › Assistant."
        />
        <ToolSwitches
          space={space}
          parent="*"
          title="Tools"
          where={chatName(chat)}
          description="Only you set these. Every topic in this group follows them unless it sets its own. Defaults are in Settings › Assistant."
        />
        <AllowedActions chat={chat} group context={context} />
      </SubPanel>
      <SubPanel id="memory" current={current}>
        <MemoryCard chat={chat} telegram={telegram} context={context} />
      </SubPanel>
    </>
  );
}

/** A topic or a private chat: it follows its group, or has little to set, so it is one short page. */
function SingleChat({chat, parent, telegram, context}: Parts) {
  const {find} = useChats();
  const owner = chat.kind === 'private' && chat.owner === true;
  const group = isGroupChat(chat, find);
  // The owner's own topics follow the private chat, so only its chat, served groups and their topics have switches.
  const tools = owner || (chat.kind === 'topic' && isOn(parent ?? chat));
  return (
    <>
      <NochehHere chat={chat} parent={parent} telegram={telegram} />
      {!group && <PrivateChatProject chat={chat} yours={chat.owner === true} />}
      {owner && (
        <RoleAndSkills
          scope={chat.space_id}
          where="your private chat"
          audience="owner"
          description="Only you set these. The default for your private chat is in Settings › Assistant; groups never use either."
        />
      )}
      {tools && (
        <ToolSwitches
          space={chat.space_id}
          parent={parent?.space_id ?? '*'}
          title="Tools"
          where={owner ? 'your private chat' : chatName(chat)}
          description={
            chat.kind === 'topic'
              ? 'Only you set these. Default follows its group, one tool at a time.'
              : 'Only you set these, for this chat and its topics. Defaults for every chat are in Settings › Assistant.'
          }
        />
      )}
      {(owner || group) && <AllowedActions chat={chat} group={group} context={context} />}
      <MemoryCard chat={chat} telegram={telegram} context={context} />
    </>
  );
}

function UnknownChat({chat, loading}: {chat: Chat; loading: boolean}) {
  return (
    <div className="space-y-4">
      <ItemHeader
        path={[{label: 'All chats', href: href('chats')}]}
        title={loading ? 'Loading…' : chatName(chat)}
        aside={<ChatSwitch chat={chat} />}
      />
      <Section>
        <SectionHeader title="Nocheh here" />
        <SectionBody className="pt-2 text-sm">
          {loading
            ? 'Loading this chat…'
            : 'Nocheh doesn’t know this chat. It shows here once Nocheh sees a message from it.'}
        </SectionBody>
      </Section>
    </div>
  );
}
