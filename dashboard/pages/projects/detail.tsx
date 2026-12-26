/**
 * One project, in three sub-tabs. Its first screen shows what waits for the owner, its groups with their topics as a
 * tree, and what Nocheh knows there; then the owner's words for it (how it works, role and skills); then its own
 * connections. An archived project only shows what is in it, and the way to bring it back.
 */
import {useState} from 'react';
import {Archive, ListChecks, MoreHorizontal, Pencil, Plus} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {useSubTab} from '../../lib/navigation';
import {OriginalNames} from '../../lib/originals';
import {refreshResources, useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {decisionLink} from '../../lib/supervision';
import {Action, LinkButton} from '../../ui/action';
import {Details} from '../../ui/details';
import {ItemHeader} from '../../ui/item-header';
import {List, ListRow} from '../../ui/list';
import {SubPanel, SubTabs} from '../../ui/page';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {many, Tree} from '../../ui/tree';
import {sharedChatsNote} from '../chats/rule-dialog';
import {RoleAndSkills} from '../chats/role-skills';
import {ProjectServices} from '../connections/services';
import {certainty, EvidenceLinks} from '../memory/shared';
import type {TaskSettings} from '../tasks/model';
import {ProjectWorkflow} from '../tasks/workflow';
import {ProjectDialog} from './edit';
import {useGroupMoves} from './moves';
import {PrivateAnswers} from './private-answers';
import {AddGroup, GroupRow, useProjectTree, type ProjectTree} from './rows';
import {sharingGroups, sharingSummary, useProjectState, type Project, type ProjectContext} from './shared';

const tabs = [
  {id: 'groups', label: 'Overview'},
  {id: 'role', label: 'Instructions'},
  {id: 'connections', label: 'Connections'},
] as const;
type TabId = (typeof tabs)[number]['id'];

export function ProjectDetail({id}: {id: string}) {
  const tree = useProjectTree();
  // The list's own row names the project's served groups; the context's does not.
  const row = [...tree.active, ...tree.archived].find(project => project.id === id) ?? null;
  const context = useResource<ProjectContext>('/projects/' + encodeURIComponent(id) + '/context', 30000);
  const project = row ?? context.data?.project ?? null;
  const archived = project?.state === 'archived';
  const [chosen, setTab] = useSubTab<TabId>(tabs.map(item => item.id));
  // Nothing can be set on an archived project.
  const tab = archived ? 'groups' : chosen;
  return (
    <div className="space-y-4">
      <ItemHeader
        path={[{label: 'All projects', href: href('projects')}]}
        title={project?.name ?? 'Project'}
        badges={archived && <Badge variant="secondary">Archived</Badge>}
        aside={<HeaderActions id={id} project={project} tree={tree} />}
      >
        {project?.description && (
          <p className="max-w-2xl text-sm text-muted-foreground" dir="auto">
            {project.description}
          </p>
        )}
        {project && tree.ready && <Summary project={project} tree={tree} />}
      </ItemHeader>
      {context.error && <LoadError what="this project" onRetry={() => void refreshResources()} />}
      {!project
        ? !context.error && <LoadingRows rows={4} />
        : project && (
            <>
              {!archived && <SubTabs label="This project" tabs={[...tabs]} value={tab} onChange={setTab} />}
              {!context.data ? (
                !context.error && <LoadingRows rows={3} />
              ) : (
                <Panels project={project} context={context.data} tab={tab} tree={tree} />
              )}
            </>
          )}
    </div>
  );
}

/** "2 groups · 18 topics · All groups share memory" */
function Summary({project, tree}: {project: Project; tree: ProjectTree}) {
  const groups = tree.groupsOf(project.id);
  const topics = groups.reduce((sum, group) => sum + tree.topicsOf(group.space_id).length, 0);
  const served = project.groups ?? [];
  const on = sharingGroups(project, served);
  const facts = [
    (groups.length > 0 || project.state === 'active') && many(groups.length, 'group'),
    topics > 0 && many(topics, 'topic'),
    served.length > 1 &&
      (!on.length
        ? 'Groups don’t share memory'
        : on.length === served.length
          ? 'All groups share memory'
          : `${on.length} of ${served.length} groups share memory`),
  ].filter(Boolean);
  return facts.length > 0 && <p className="text-sm text-muted-foreground">{facts.join(' · ')}</p>;
}

function HeaderActions({id, project, tree}: {id: string; project: Project | null; tree: ProjectTree}) {
  const change = useProjectState();
  const [editing, setEditing] = useState(false);
  const others = tree.active.filter(item => item.id !== id);
  const open = project && tree.openTasks(project.id);
  return (
    <>
      {project && (
        <LinkButton variant="ghost" href={href('tasks', {list: project.id})}>
          <ListChecks aria-hidden /> {open === null ? 'Tasks' : many(open, 'open task')}
        </LinkButton>
      )}
      {project?.state === 'active' && (
        <>
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            <Pencil aria-hidden /> Edit
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon-sm" aria-label="More" disabled={change.busy}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void change.set(project, 'archived')}>
                <Archive aria-hidden /> Archive
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      {others.length > 0 && (
        <NativeSelect
          size="sm"
          aria-label="Open another project"
          value=""
          className="w-auto max-w-56"
          onChange={event => event.target.value && setParams({project: event.target.value, tab: null})}
        >
          <NativeSelectOption value="" disabled>
            Open another project
          </NativeSelectOption>
          {others.map(item => (
            <NativeSelectOption key={item.id} value={item.id}>
              {item.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      {change.error && (
        <Notice tone="bad" className="w-full">
          {change.error}
        </Notice>
      )}
      {editing && project && <ProjectDialog project={project} onClose={() => setEditing(false)} />}
    </>
  );
}

function Panels({
  project,
  context,
  tab,
  tree,
}: {
  project: Project;
  context: ProjectContext;
  tab: TabId;
  tree: ProjectTree;
}) {
  const active = project.state === 'active';
  return (
    <>
      <SubPanel id="groups" current={tab}>
        {!active && <Archived project={project} />}
        {context.decisions.total > 0 && <Waiting decisions={context.decisions} />}
        <Groups project={project} tree={tree} />
        {/* Every item's originals are named with one lookup for the whole list. */}
        {context.knowledge.items.length > 0 && (
          <OriginalNames
            ids={context.knowledge.items.flatMap(item =>
              item.type === 'learned' ? [] : (item.evidence ?? []).map(source => source.id),
            )}
          >
            <ProjectKnowledge project={project} context={context} />
          </OriginalNames>
        )}
        <PrivateAnswers project={project.id} />
      </SubPanel>
      {active && (
        <>
          <SubPanel id="role" current={tab}>
            {/* How the project works, in the owner's own words, read with every message of its groups (ADR-0459). */}
            <ProjectWorkflow project={project.id} />
            <RoleAndSkills
              scope={'project:' + project.id}
              where={project.name}
              description="Only you set these. Every chat in this project uses them, on top of the default for groups, with the chat’s own on top. Defaults are in Settings › Assistant."
            />
            <TaskStages project={project.id} />
          </SubPanel>
          <SubPanel id="connections" current={tab}>
            {/* The project's own Notion, GitHub, Google Sheets and GitLab: the same rows as on the Connections page. */}
            <ProjectServices project={{id: project.id, name: project.name}} />
          </SubPanel>
        </>
      )}
    </>
  );
}

/** The stages this project's tasks go through: the owner's statuses, or its own. They are edited in Settings › Tasks. */
function TaskStages({project}: {project: string}) {
  const {data} = useResource<TaskSettings>('/tasks/settings');
  const own = data?.project_statuses?.[project];
  return (
    <Section>
      <SettingRow
        title="Task stages"
        description={
          data &&
          (own ? 'Its own: ' : 'Uses your statuses: ') + (own ?? data.statuses).map(status => status.name).join(', ')
        }
      >
        <div className="flex sm:justify-end">
          <LinkButton href={href('settings', {view: 'tasks', project})}>Change task stages</LinkButton>
        </div>
      </SettingRow>
    </Section>
  );
}

function Archived({project}: {project: Project}) {
  const change = useProjectState();
  return (
    <Notice
      tone="info"
      title="This project is archived"
      action={
        <Action size="sm" busy={change.busy} onClick={() => void change.set(project, 'active')}>
          Restore
        </Action>
      }
    >
      Its history stays here. Restore it to add groups or change anything.
      {change.error && ' ' + change.error}
    </Notice>
  );
}

/** The project's groups, each with its topics under it. */
function Groups({project, tree}: {project: Project; tree: ProjectTree}) {
  const moves = useGroupMoves();
  const groups = tree.groupsOf(project.id);
  const active = project.state === 'active';
  const served = project.groups ?? [];
  if (!active && !groups.length) return null;
  return (
    <Section>
      <SectionHeader
        title="Groups and topics"
        description={
          !active
            ? 'They have no task list and don’t share memory until you move them or restore this project.'
            : served.length > 1
              ? 'Groups that share memory read each other’s chats and memory. All of them share one task list either way.'
              : undefined
        }
        action={
          active && (
            <AddGroup project={project} tree={tree} moves={moves}>
              <Button variant="outline" size="sm" disabled={moves.busy}>
                <Plus aria-hidden /> Add a group
              </Button>
            </AddGroup>
          )
        }
      />
      {!tree.ready ? (
        !tree.failed && <LoadingRows rows={2} />
      ) : groups.length === 0 ? (
        <p className="border-t px-4 py-4 text-sm text-muted-foreground">No groups yet.</p>
      ) : (
        <Tree
          label="Groups and topics"
          columns={['Group and topics', 'Nocheh here', served.length > 1 ? 'Shares memory' : '']}
        >
          {groups.map(chat => (
            <GroupRow key={chat.space_id} memory {...{chat, project, tree, moves}} />
          ))}
        </Tree>
      )}
      {active && served.length > 1 && (
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground" aria-live="polite">
          {sharingSummary(served, sharingGroups(project, served), moves.name)}{' '}
          {sharingGroups(project, served).length > 1 && sharedChatsNote}
        </p>
      )}
      {(moves.error || tree.failed) && (
        <div className="space-y-3 border-t p-4">
          {moves.error && <Notice tone="bad">{moves.error}</Notice>}
          {tree.failed && <LoadError what="its groups" onRetry={() => void refreshResources()} />}
        </div>
      )}
    </Section>
  );
}

function Waiting({decisions}: {decisions: ProjectContext['decisions']}) {
  return (
    <Section>
      <SectionHeader title="Waiting for you" className="border-b" />
      <List aria-label="Waiting for you">
        {decisions.items.slice(0, 5).map(item => (
          <ListRow
            key={item.kind + item.id}
            href={decisionLink(item.kind, item.id)}
            title={item.title}
            action="Review"
            className="py-2.5"
          />
        ))}
      </List>
      {decisions.total > 5 && (
        <p className="border-t px-4 py-2.5 text-sm">
          <a className="link" href="#inbox">
            All {decisions.total} in the Inbox
          </a>
        </p>
      )}
    </Section>
  );
}

function ProjectKnowledge({project, context}: {project: Project; context: ProjectContext}) {
  const {items, next_cursor, total} = context.knowledge;
  return (
    <Section className="px-4 py-3">
      <Details summary={`What Nocheh knows here (${total})`}>
        <ul className="divide-y">
          {items.map(item => {
            const sure = certainty[item.uncertainty ?? ''];
            return (
              <li key={item.type + item.id} className="py-2.5">
                {item.type === 'learned' ? (
                  <a
                    className="text-sm link"
                    href={href('memory', {view: 'facts', project: project.id, entry: item.id})}
                  >
                    {item.subject}
                  </a>
                ) : (
                  <>
                    <p className="text-sm break-words" dir="auto">
                      {item.content}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {sure && <StatusBadge tone={sure.tone}>{sure.label}</StatusBadge>}
                      <EvidenceLinks sources={item.evidence} />
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <p className="pt-2 text-sm">
          <a className="link" href={href('memory', {view: 'facts', project: project.id})}>
            {next_cursor ? `All ${total} facts for this project` : 'Open in Memory'}
          </a>
        </p>
      </Details>
    </Section>
  );
}
