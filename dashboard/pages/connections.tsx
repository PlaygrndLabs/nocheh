/**
 * Connections: outside services, by whom they belong to (ADR-0271). Yours are the owner's own accounts, used only in the
 * owner's private chat and what the owner approves there. Projects lists each project's own connections, used in that
 * project's groups. GitHub app is Nocheh's one GitHub app, whose repositories are each yours or one project's.
 * Every tab stays on the page, so a Notion, GitHub or Google sign-in that returns is finished whichever tab is open.
 */
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useView} from '../lib/navigation';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {refreshResources, useResource} from '../lib/resource';
import {href} from '../lib/routes';
import {LinkButton} from '../ui/action';
import {Section, SectionHeader} from '../ui/section';
import {LoadError, LoadingRows} from '../ui/states';
import {StatusBadge} from '../ui/status';
import {Page, Tabs} from '../ui/page';
import {ConnectionSettings, notionAccount} from './settings/connections';
import {GithubConnection} from './settings/github';
import {ProjectGitlab} from './settings/gitlab';
import {GmailConnection} from './settings/gmail';
import {ProjectSheets, SheetsConnection} from './settings/sheets';
import {CellName} from '../ui/list';

const views = tabIds('connections');
const labels = pageTabs.connections;

type ProjectRow = {id: string; name: string; state: string};
type RepoLink = {repo: string; project_id: string};

function Panel({id, current, children}: {id: string; current: string; children: React.ReactNode}) {
  return (
    <div role="tabpanel" id={'panel-' + id} hidden={id !== current} className="space-y-5">
      {children}
    </div>
  );
}

/** One project's Notion state, read from its own card's addresses. */
function ProjectNotion({project}: {project: string}) {
  const query = '?project=' + encodeURIComponent(project);
  const signIn = useResource<{
    connected: boolean;
    reconnect: boolean;
    account_name: string | null;
    account_email: string | null;
  }>('/connections/notion' + query);
  const saved = useResource<{enabled: boolean}>('/notion' + query);
  if ((signIn.error && !signIn.data) || (saved.error && !saved.data))
    return <span className="text-muted-foreground">Couldn’t check</span>;
  if (!signIn.data || !saved.data) return <span className="text-muted-foreground">…</span>;
  if (signIn.data.reconnect)
    return (
      <StatusBadge tone="warn" dot>
        Sign in again
      </StatusBadge>
    );
  if (!signIn.data.connected) return <span className="text-muted-foreground">None</span>;
  const account = notionAccount(signIn.data);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {saved.data.enabled ? (
        <StatusBadge tone="good" dot>
          On
        </StatusBadge>
      ) : (
        <StatusBadge dot>Connected, off</StatusBadge>
      )}
      {account && <span className="text-sm text-foreground">{account}</span>}
    </span>
  );
}

/** Each project's own connections in one table; changes are made in the project, in Projects. */
function ProjectConnections() {
  const projects = useResource<{projects: ProjectRow[]; next: string | null}>('/projects?after=', 30000);
  const links = useResource<{repos: RepoLink[]}>('/github-projects', 30000);
  if ((projects.error && !projects.data) || (links.error && !links.data))
    return <LoadError what="the projects’ connections" onRetry={() => void refreshResources()} />;
  if (!projects.data || !links.data)
    return (
      <Section>
        <LoadingRows rows={3} />
      </Section>
    );
  const repos = (id: string) => links.data!.repos.filter(link => link.project_id === id).map(link => link.repo);
  const listed = projects.data.projects.filter(project => project.state === 'active');
  return (
    <Section aria-labelledby="project-connections-title">
      <SectionHeader
        id="project-connections-title"
        title="Projects’ connections"
        description="Each project’s own Notion, GitHub and Google Sheets. Everyone who talks to Nocheh in a project’s groups can use them, and so can your private chat. Groups in no project and other projects never reach them. GitLab says whether the project’s GitLab reports pushes and merge requests to its tasks. Open a project to change its connections."
      />
      <div className="border-t">
        {listed.length ? (
          <Table stack aria-label="Projects’ connections">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Project</TableHead>
                <TableHead scope="col">Notion</TableHead>
                <TableHead scope="col">GitHub</TableHead>
                <TableHead scope="col">Google Sheets</TableHead>
                <TableHead scope="col">GitLab</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed.map(project => {
                const own = repos(project.id);
                return (
                  <TableRow key={project.id}>
                    <TableCell className="font-medium stacked:w-full">{project.name}</TableCell>
                    <TableCell>
                      <CellName>Notion</CellName>
                      <ProjectNotion project={project.id} />
                    </TableCell>
                    <TableCell className="text-sm">
                      <CellName>GitHub</CellName>
                      {own.length ? own.join(', ') : <span className="text-muted-foreground">None</span>}
                    </TableCell>
                    <TableCell>
                      <CellName>Google Sheets</CellName>
                      <ProjectSheets project={project.id} />
                    </TableCell>
                    <TableCell>
                      <CellName>GitLab</CellName>
                      <ProjectGitlab project={project.id} />
                    </TableCell>
                    <TableCell className="py-1.5 text-right whitespace-nowrap stacked:ml-auto">
                      <LinkButton size="sm" href={href('projects', {project: project.id, tab: 'connections'})}>
                        Open<span className="sr-only"> {project.name}</span>
                      </LinkButton>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <p className="px-4 py-4 text-sm text-muted-foreground">No active project yet. Make one in Projects.</p>
        )}
      </div>
    </Section>
  );
}

/** The repositories that are yours: every repository the app reads that no project uses. */
function YourRepositories() {
  const status = useResource<{connected: boolean; listed: {name: string}[]; copies: {repo: string}[] | null}>(
    '/connections/github',
  );
  const links = useResource<{repos: RepoLink[]}>('/github-projects', 30000);
  if (!status.data || !links.data) return null;
  const taken = new Set(links.data.repos.map(link => link.repo));
  const names = new Map<string, string>();
  for (const listed of status.data.listed ?? []) names.set(listed.name.toLowerCase(), listed.name);
  for (const copy of status.data.copies ?? []) names.set(copy.repo.toLowerCase(), copy.repo);
  const mine = [...names.entries()].filter(([key]) => !taken.has(key)).map(([, name]) => name);
  return (
    <Section aria-labelledby="your-github-title">
      <SectionHeader
        id="your-github-title"
        title="Your GitHub repositories"
        description={
          status.data.connected
            ? mine.length
              ? 'Nocheh looks these up, and your code jobs read them, only from your private chat: ' +
                mine.join(', ') +
                '.'
              : 'Every repository the GitHub app reads is a project’s. Make one yours in the GitHub app tab.'
            : 'Connect GitHub in the GitHub app tab first.'
        }
        action={
          <LinkButton size="sm" href="#connections?view=github">
            GitHub app
          </LinkButton>
        }
      />
    </Section>
  );
}

export default function Connections() {
  const [view, setView] = useView(views);
  return (
    <Page
      saveable
      title="Connections"
      description="Outside services, by whom they belong to. Yours are used only in your private chat; a project’s are used in that project’s groups."
      tabs={
        <Tabs
          label="Connections sections"
          value={view}
          onChange={setView}
          tabs={views.map(id => ({id, label: labels[id]}))}
        />
      }
    >
      <Panel id="yours" current={view}>
        <ConnectionSettings />
        <GmailConnection />
        <SheetsConnection />
        <YourRepositories />
      </Panel>
      <Panel id="projects" current={view}>
        <ProjectConnections />
      </Panel>
      <Panel id="github" current={view}>
        <GithubConnection />
      </Panel>
    </Page>
  );
}
