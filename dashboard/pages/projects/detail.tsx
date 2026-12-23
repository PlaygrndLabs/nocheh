/**
 * One project, in four sub-tabs: its groups and what waits for the owner; its role and skills; its own connections; and
 * what Nocheh knows there. Its tasks are one link away, on the Tasks page.
 */
import {useState} from 'react';
import {ArrowLeft, ListChecks, Pencil} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {useSubTab} from '../../lib/navigation';
import {OriginalNames} from '../../lib/originals';
import {refreshResources, useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {decisionLink} from '../../lib/supervision';
import {Action, LinkButton} from '../../ui/action';
import {List, ListRow} from '../../ui/list';
import {useFeedback} from '../../ui/overlay';
import {SubPanel, SubTabs} from '../../ui/page';
import {Section, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {RoleAndSkills} from '../chats/role-skills';
import {certainty, EvidenceLinks, useCommand} from '../memory/shared';
import {NotionConnection} from '../settings/connections';
import {ProjectGithub} from '../settings/github';
import {GitlabConnection} from '../settings/gitlab';
import {SheetsConnection} from '../settings/sheets';
import {ProjectWorkflow} from '../tasks/workflow';
import {ProjectChats} from './chats';
import {ProjectDialog} from './edit';
import {PrivateAnswers} from './private-answers';
import {byName, sharingGroups, useProjects, type Project, type ProjectContext} from './shared';

const tabs = [
  {id: 'groups', label: 'Groups'},
  {id: 'role', label: 'Role and skills'},
  {id: 'connections', label: 'Connections'},
  {id: 'knowledge', label: 'What Nocheh knows'},
] as const;
const tabIds = tabs.map(item => item.id);

export function ProjectDetail({id}: {id: string}) {
  const {projects} = useProjects();
  const row = projects.find(project => project.id === id) ?? null;
  const context = useResource<ProjectContext>('/projects/' + encodeURIComponent(id) + '/context', 30000);
  const project = context.data?.project ?? row;
  const [tab, setTab] = useSubTab(tabIds);
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap-reverse items-start justify-between gap-x-4 gap-y-2">
        <header className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-semibold" dir="auto">
              {project?.name ?? 'Project'}
            </h2>
            {project && (project.state === 'archived' ? <Badge variant="secondary">Archived</Badge> : null)}
            {project && sharingBadge(project, row?.groups ?? [])}
          </div>
          {project?.description && (
            <p className="max-w-2xl text-sm text-muted-foreground" dir="auto">
              {project.description}
            </p>
          )}
        </header>
        <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:justify-between">
          <Button variant="ghost" size="sm" onClick={() => setParams({project: null, tab: null})}>
            <ArrowLeft aria-hidden /> All projects
          </Button>
          <NativeSelect
            size="sm"
            aria-label="Open another project"
            value={row ? id : ''}
            className="w-auto max-w-64"
            onChange={event => event.target.value && setParams({project: event.target.value})}
          >
            <NativeSelectOption value="" disabled>
              Open another project
            </NativeSelectOption>
            {[...projects].sort(byName).map(item => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      {context.error && <LoadError what="this project" onRetry={() => void refreshResources()} />}
      {!project
        ? !context.error && <LoadingRows rows={4} />
        : project && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SubTabs label="This project" tabs={[...tabs]} value={tab} onChange={setTab} />
                <ProjectActions project={project} onEdit={() => setEditing(true)} />
              </div>
              {!context.data ? (
                !context.error && <LoadingRows rows={3} />
              ) : (
                <Panels project={project} context={context.data} tab={tab} />
              )}
            </>
          )}
      {editing && project && <ProjectDialog project={project} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** The header's badge: how many of the project's groups share memory, or that none do. */
function sharingBadge(project: Project, groups: string[]) {
  const on = sharingGroups(project, groups);
  if (!on.length) return <Badge variant="secondary">Groups don’t share memory</Badge>;
  return (
    <StatusBadge tone="good">
      {on.length === groups.length ? 'All groups share memory' : `${on.length} of ${groups.length} groups share memory`}
    </StatusBadge>
  );
}

function ProjectActions({project, onEdit}: {project: Project; onEdit: () => void}) {
  const feedback = useFeedback();
  const command = useCommand();
  const archived = project.state === 'archived';
  const setState = async (state: Project['state']) => {
    if (
      state === 'archived' &&
      !(await feedback.confirm({
        title: `Archive ${project.name}?`,
        body: 'It stays here with its history. New chats can’t be added until you restore it.',
        confirm: 'Archive',
        danger: true,
      }))
    )
      return;
    const result = await command.run('/projects', {
      id: project.id,
      name: project.name,
      description: project.description,
      state,
      expected_revision: project.revision,
    });
    if (result) feedback.toast(state === 'archived' ? 'Project archived.' : 'Project restored.');
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <LinkButton href={href('tasks', {list: project.id})}>
        <ListChecks aria-hidden /> Tasks
      </LinkButton>
      <Button variant="outline" size="sm" onClick={onEdit}>
        <Pencil aria-hidden /> Edit
      </Button>
      <Action
        size="sm"
        variant={archived ? 'outline' : 'destructive'}
        busy={command.busy}
        onClick={() => void setState(archived ? 'active' : 'archived')}
      >
        {archived ? 'Restore' : 'Archive'}
      </Action>
      {command.error && (
        <Notice tone="bad" className="w-full">
          {command.error}
        </Notice>
      )}
    </div>
  );
}

function Panels({project, context, tab}: {project: Project; context: ProjectContext; tab: string}) {
  const own = {id: project.id, name: project.name};
  return (
    <>
      <SubPanel id="groups" current={tab}>
        {context.decisions.total > 0 && <Waiting decisions={context.decisions} />}
        <ProjectChats project={project} context={context} />
        {/* How the project works, in the owner's own words, read with every message of its groups (ADR-0459). */}
        {project.state !== 'archived' && <ProjectWorkflow project={project.id} />}
      </SubPanel>
      <SubPanel id="role" current={tab}>
        <RoleAndSkills
          scope={'project:' + project.id}
          where={project.name}
          description="Only you set these. Every chat in this project uses them, on top of the default for groups, with the chat’s own on top. Defaults are in Settings › Assistant."
        />
      </SubPanel>
      <SubPanel id="connections" current={tab}>
        {/* The project's own Notion, used in its groups and your private chat (ADR-0268). */}
        <NotionConnection project={own} />
        {/* The project's GitHub repositories, used in its groups (ADR-0269). */}
        <ProjectGithub project={own} />
        {/* The project's own Google Sheets, used in its groups and your private chat (ADR-0332). */}
        <SheetsConnection project={own} />
        {/* The project's GitLab repository, whose pushes and merge requests its tasks show (ADR-0400). */}
        <GitlabConnection project={own} />
      </SubPanel>
      <SubPanel id="knowledge" current={tab}>
        {/* Every item's originals are named with one lookup for the whole list. */}
        <OriginalNames
          ids={context.knowledge.items.flatMap(item =>
            item.type === 'learned' ? [] : (item.evidence ?? []).map(source => source.id),
          )}
        >
          <ProjectKnowledge project={project} context={context} />
        </OriginalNames>
        <PrivateAnswers project={project.id} />
      </SubPanel>
    </>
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
    <Section>
      <SectionHeader
        title="What Nocheh knows here"
        className="border-b"
        action={
          <a className="text-sm link" href={href('memory', {view: 'facts', project: project.id})}>
            All facts for this project
          </a>
        }
      />
      {items.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">Nothing learned about this project yet.</p>
      ) : (
        <ul className="divide-y">
          {items.map(item => {
            const sure = certainty[item.uncertainty ?? ''];
            return (
              <li key={item.type + item.id} className="px-4 py-3">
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
      )}
      {next_cursor && (
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
          Showing {items.length} of {total}.
        </p>
      )}
    </Section>
  );
}
