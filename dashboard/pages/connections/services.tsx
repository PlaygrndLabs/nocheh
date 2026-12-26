/**
 * Outside services by whom they belong to (ADR-0271): yours, used only in your private chat, and each project's, used in
 * its groups. One row a service, with what it reaches, how it stands and one pill; the pill or the name opens the
 * service's card in a panel over the list. The Connections page shows everyone's, a project's page its own, with the
 * same rows.
 */
import * as React from 'react';
import {FolderGit2, GitMerge, Mail, NotebookText, Sheet} from 'lucide-react';
import {useParam} from '../../lib/navigation';
import {useResource, useResources, type Snapshot} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {cn} from '../../lib/utils';
import {LinkButton} from '../../ui/action';
import {Drawer} from '../../ui/overlay';
import {Section} from '../../ui/section';
import {Notice} from '../../ui/states';
import {Dot, StatusBadge, type Tone} from '../../ui/status';
import {many, Tree, TreeLink, TreeRow} from '../../ui/tree';
import {NotionConnection, notionAccount, type NotionSettings, type NotionSignIn} from '../settings/connections';
import {ProjectGithub, repositoryNames, type GithubStatus, type RepoLink} from '../settings/github';
import {GitlabConnection, type CodeConnection} from '../settings/gitlab';
import {GmailConnection} from '../settings/gmail';
import type {GoogleStatus} from '../settings/google';
import {SheetsConnection, type SheetsList, type SheetsStatus} from '../settings/sheets';
import {forgetSignInFailure, serviceHref, signInFailure, type ServiceId, type ServiceTarget} from './sign-in';

export type ServiceProject = {id: string; name: string};
type State = {tone?: Tone; label: string};
type Service = {
  id: ServiceId;
  /** What it reaches there, such as an account or "3 sheets". */
  uses?: string;
  state: State;
  /** The pill; none where there is nothing to do yet. */
  action?: 'Connect' | 'Allow' | 'Manage' | 'Sign in again';
  /** Works, so the page's first line counts it. */
  on?: boolean;
};
/** You, or a project, with the services there. */
export type ServiceOwner = {
  project?: ServiceProject;
  services: Service[];
  on: number;
  again: number;
  unread: number;
  ready: boolean;
};

const names: Record<ServiceId, string> = {
  notion: 'Notion',
  gmail: 'Gmail',
  sheets: 'Google Sheets',
  github: 'GitHub',
  gitlab: 'GitLab',
};
const icons: Record<ServiceId, React.ComponentType<{className?: string}>> = {
  notion: NotebookText,
  gmail: Mail,
  sheets: Sheet,
  github: FolderGit2,
  gitlab: GitMerge,
};

const on = {tone: 'good', label: 'On'} as const;
const off = {label: 'Not connected'};
const ended = {tone: 'warn', label: 'Sign-in ended'} as const;
const unread = {label: 'Couldn’t check'};
const connect = {state: off, action: 'Connect'} as const;
const signInAgain = {state: ended, action: 'Sign in again'} as const;

/** How a service stands once all it reads has answered; until then a dot dot dot, or that it couldn't be read. */
function reading(answers: Snapshot<any>[], known: () => Omit<Service, 'id'>): Omit<Service, 'id'> {
  if (answers.some(answer => answer.error && !answer.data)) return {state: unread, action: 'Manage'};
  if (answers.some(answer => !answer.data)) return {state: {label: '…'}};
  return known();
}

const query = (project?: string) => (project ? '?project=' + encodeURIComponent(project) : '');
const paths = {
  notion: (project?: string) => ['/connections/notion' + query(project), '/notion' + query(project)],
  sheets: (project?: string) => ['/connections/sheets' + query(project), '/sheets' + query(project)],
  gitlab: (project: string) => ['/tasks/code?scope=' + encodeURIComponent(project)],
};

/** Yours when `own`, then each project's, in the order given. */
export function useServices(projects: ServiceProject[], own = false): ServiceOwner[] {
  const read = useResources([
    ...(own ? [...paths.notion(), '/connections/gmail', ...paths.sheets()] : []),
    ...projects.flatMap(({id}) => [...paths.notion(id), ...paths.sheets(id), ...paths.gitlab(id)]),
  ]);
  const app = useResource<GithubStatus>('/connections/github');
  const links = useResource<{repos: RepoLink[]}>('/github-projects', 30000);
  const repositories = repositoryNames(app.data);

  const notion = (project?: string): Service => {
    const [signIn, saved] = paths.notion(project).map(read) as [Snapshot<NotionSignIn>, Snapshot<NotionSettings>];
    return {
      id: 'notion',
      ...reading([signIn, saved], () => {
        const status = signIn.data!;
        if (status.reconnect) return signInAgain;
        if (!status.connected) return connect;
        return {
          uses: status.workspace || notionAccount(status),
          state: saved.data!.enabled ? on : {label: 'Connected, off'},
          action: 'Manage',
          on: saved.data!.enabled,
        };
      }),
    };
  };
  const sheets = (project?: string): Service => {
    const [signIn, saved] = paths.sheets(project).map(read) as [Snapshot<SheetsStatus>, Snapshot<SheetsList>];
    return {
      id: 'sheets',
      ...reading([signIn, saved], () => {
        const status = signIn.data!;
        const list = saved.data!;
        // Yours ends with Gmail's sign-in, also when no sheet was ever used here.
        if (status.reconnect && (project || list.access === 'all' || list.sheets.length)) return signInAgain;
        if (!status.connected) return {state: off, action: status.gmail ? 'Allow' : 'Connect'};
        return {
          uses:
            list.access === 'all' ? 'All sheets' : list.sheets.length ? many(list.sheets.length, 'sheet') : undefined,
          state: list.access === 'all' || list.sheets.length ? on : {label: 'No sheet picked'},
          action: 'Manage',
          on: true,
        };
      }),
    };
  };
  const github = (project?: string): Service => ({
    id: 'github',
    ...reading([app, links], () => {
      const all = links.data!.repos;
      const mine = project
        ? all.filter(link => link.project_id === project).map(link => repositories.get(link.repo) ?? link.repo)
        : [...repositories].filter(([key]) => !all.some(link => link.repo === key)).map(([, name]) => name);
      const uses =
        mine.length === 1 ? mine[0] : mine.length ? many(mine.length, 'repository', 'repositories') : undefined;
      const {connected, reconnect} = app.data!;
      if (!project && reconnect) return {uses, ...signInAgain};
      if (!connected)
        return project && mine.length
          ? {uses, state: {tone: 'warn', label: 'GitHub app is off'}, action: 'Manage'}
          : {uses, ...connect};
      if (project && !mine.length) return {state: {label: 'No repository'}, action: 'Connect'};
      return {uses, state: on, action: 'Manage', on: true};
    }),
  });
  const gitlab = (project: string): Service => {
    const status = read(paths.gitlab(project)[0]!) as Snapshot<CodeConnection>;
    return {
      id: 'gitlab',
      ...reading([status], () => {
        const {connected, received_at, repos} = status.data!;
        if (!connected) return connect;
        return {
          uses: repos.length === 1 ? repos[0]!.name : repos.length ? many(repos.length, 'GitLab project') : undefined,
          state: received_at ? on : {tone: 'warn', label: 'Waiting for GitLab'},
          action: 'Manage',
          on: !!received_at,
        };
      }),
    };
  };
  const gmail = (): Service => {
    const account = read('/connections/gmail') as Snapshot<GoogleStatus>;
    return {
      id: 'gmail',
      ...reading([account], () => {
        const {connected, reconnect, email} = account.data!;
        if (reconnect) return signInAgain;
        return connected ? {uses: email ?? undefined, state: on, action: 'Manage', on: true} : connect;
      }),
    };
  };

  const owner = (services: Service[], project?: ServiceProject): ServiceOwner => ({
    project,
    services,
    on: services.filter(service => service.on).length,
    again: services.filter(service => service.action === 'Sign in again').length,
    unread: services.filter(service => service.state === unread).length,
    ready: !services.some(service => service.state.label === '…'),
  });
  return [
    ...(own ? [owner([notion(), gmail(), sheets(), github()])] : []),
    ...projects.map(project =>
      owner([notion(project.id), github(project.id), sheets(project.id), gitlab(project.id)], project),
    ),
  ];
}

/** "3 connected, 1 needs a new sign-in." */
export function servicesLine(owners: ServiceOwner[]): string {
  if (!owners.every(owner => owner.ready)) return '';
  const sum = (what: 'on' | 'again' | 'unread') => owners.reduce((total, owner) => total + owner[what], 0);
  const count = sum('on'),
    again = sum('again'),
    failed = sum('unread');
  const parts = [
    count && `${count} connected`,
    again && `${again} ${again === 1 ? 'needs' : 'need'} a new sign-in`,
    failed && `${failed} couldn’t be checked`,
  ].filter(Boolean);
  return (parts.join(', ') || 'Nothing is connected yet') + '.';
}

const ownerKey = (project?: ServiceProject) => project?.id ?? 'you';
/** Your own repositories are every one the GitHub app reads that no project uses, so they have the app's own tab. */
const opens = (target: ServiceTarget, onProject?: boolean) =>
  target.service === 'github' && !target.project ? '#connections?view=github' : serviceHref(target, onProject);

export function ServiceRow({
  service,
  project,
  onProject,
}: {
  service: Service;
  project?: ServiceProject;
  /** The row is on the project's own page, where the panel then opens. */
  onProject?: boolean;
}) {
  const {state, action} = service;
  const link = opens({service: service.id, project: project?.id}, onProject);
  const whose = project ? ` for ${project.name}` : ' for you';
  return (
    <TreeRow
      id={`services:${ownerKey(project)}:${service.id}`}
      name={names[service.id]}
      icon={icons[service.id]}
      title={<TreeLink href={link}>{names[service.id]}</TreeLink>}
      holds={service.uses && <bdi className="stacked:hidden">{service.uses}</bdi>}
      // A phone has no room for a second column: how it stands goes under the name, unless the pill says it already.
      detail={
        (service.uses || (state.label && !(state === off && action))) && (
          <span className="hidden items-center gap-1.5 stacked:flex">
            {state.tone && <Dot tone={state.tone} />}
            <span className="truncate">{[state.label, service.uses].filter(Boolean).join(' · ')}</span>
          </span>
        )
      }
      cells={[
        state.label && (
          <span
            className={cn('inline-flex items-center gap-1.5 stacked:hidden', !state.tone && 'text-muted-foreground')}
          >
            {state.tone && <Dot tone={state.tone} />}
            {state.label}
          </span>
        ),
      ]}
      actions={
        action && (
          <LinkButton
            href={link}
            variant={action === 'Sign in again' ? 'default' : 'outline'}
            className="h-7 rounded-full"
          >
            {action}
            <span className="sr-only">
              {' '}
              {names[service.id]}
              {whose}
            </span>
          </LinkButton>
        )
      }
    />
  );
}

/** What the panel says under a service's name: who can use it, and what it does there. */
function about(id: ServiceId, project?: ServiceProject): string {
  switch (id) {
    case 'notion':
      return project
        ? `Used in ${project.name}’s groups and in your private chat. Other groups and members’ private chats never reach it.`
        : 'Used only in your private chat and in jobs you approve there. Groups and members never reach it.';
    case 'gmail':
      return 'Read only, and used only in your private chat. Nocheh can search your mail and read a message or a whole conversation when you ask. Groups and members never reach it, and nothing is copied into memory.';
    case 'sheets':
      return project
        ? 'Used in this project’s groups and in your private chat; members’ private chats only read. Reads run at once. Each change asks you on a card, where you can allow the person who asked, in that chat, for 12 hours or always.'
        : 'Used only in your private chat. Reads run at once. Each change asks you on a card, where you can allow it for 12 hours or always.';
    case 'github':
      return 'Nocheh looks these repositories up in this project’s groups, and code jobs you start there read only these. Other projects and groups in no project never use them.';
    case 'gitlab':
      return 'GitLab tells Nocheh about each push and merge request, and Nocheh updates the tasks that work is for. Nocheh reads the branch, who it is by and each commit’s first line. It reads no code and never calls GitLab.';
  }
}

/** The service the address names (`?service=`), in a panel over the list. */
export function ServicePanel({owners, onProject}: {owners: ServiceOwner[]; onProject?: boolean}) {
  const wanted = useParam('service'),
    whose = useParam('project');
  // A new GitLab secret is shown once: it stays here until the page is left, not only until the panel closes.
  const [secrets, setSecrets] = React.useState<Record<string, string | null>>({});
  const owner = owners.find(item => (item.project?.id ?? null) === whose);
  const service = owner?.services.find(item => item.id === wanted && (owner.project || item.id !== 'github'));
  const open = owner && service ? {project: owner.project, service} : null;
  // What was open stays while the panel slides away.
  const last = React.useRef(open);
  if (open) last.current = open;
  if (!last.current) return null;
  const {
    project,
    service: {id, state, on: works},
  } = last.current;
  const failure = !works && signInFailure({service: id, project: project?.id});
  return (
    <Drawer
      wide
      open={!!open}
      onOpenChange={next => {
        if (next) return;
        forgetSignInFailure();
        setParams(onProject ? {service: null} : {service: null, project: null});
      }}
      title={
        project ? (
          <>
            {names[id]} for <bdi>{project.name}</bdi>
          </>
        ) : (
          'Your ' + names[id]
        )
      }
      description={about(id, project)}
      actions={
        state.label && (
          <StatusBadge tone={state.tone} dot>
            {state.label}
          </StatusBadge>
        )
      }
    >
      <div key={id + ':' + ownerKey(project)} className="space-y-4">
        {failure && <Notice tone="bad">{failure}</Notice>}
        {id === 'notion' && <NotionConnection project={project} />}
        {id === 'gmail' && <GmailConnection />}
        {id === 'sheets' && <SheetsConnection project={project} />}
        {id === 'github' && project && <ProjectGithub project={project} />}
        {id === 'gitlab' && project && (
          <GitlabConnection
            project={project}
            secret={secrets[project.id] ?? null}
            onSecret={secret => setSecrets(current => ({...current, [project.id]: secret}))}
          />
        )}
      </div>
    </Drawer>
  );
}

/** A project's own services, on its page. */
export function ProjectServices({project}: {project: ServiceProject}) {
  const owners = useServices([project]);
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Used in this project’s groups and in your private chat. Other projects and groups in no project never reach
        them.
      </p>
      <Section>
        <Tree label="This project’s connections" columns={['Service', 'State']}>
          {owners[0]!.services.map(service => (
            <ServiceRow key={service.id} service={service} project={project} onProject />
          ))}
        </Tree>
      </Section>
      <ServicePanel owners={owners} onProject />
    </>
  );
}
