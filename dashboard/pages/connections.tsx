/**
 * Connections: outside services as a tree, by whom they belong to (ADR-0271). Yours are the owner's own accounts, used
 * only in the owner's private chat and what the owner approves there; under each project are its own, used in its
 * groups. A service opens in a panel over the list, and everything in it is saved at once. GitHub app is Nocheh's one
 * GitHub app, whose repositories are each yours or one project's.
 * Both tabs stay on the page, so a Notion, GitHub or Google sign-in that returns is finished whichever tab is open.
 */
import {useEffect, useRef} from 'react';
import {FolderKanban, UserRound} from 'lucide-react';
import {apiPost} from '../lib/api';
import {useView} from '../lib/navigation';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {refreshResources, useResource} from '../lib/resource';
import {href} from '../lib/routes';
import {Section} from '../ui/section';
import {LoadError, LoadingRows} from '../ui/states';
import {Page, Tabs} from '../ui/page';
import {Tree, TreeLink, TreeRow} from '../ui/tree';
import {useFeedback} from '../ui/overlay';
import {ServicePanel, ServiceRow, servicesLine, useServices, type ServiceOwner} from './connections/services';
import {returnedFor, serviceHref, signInFailed, type ServiceTarget} from './connections/sign-in';
import {signInWords} from './settings/connections';
import {GithubConnection} from './settings/github';
import {googleWords} from './settings/google';

const views = tabIds('connections');
const labels = pageTabs.connections;
/** With more projects than this, one with nothing connected starts folded. */
const FEW_PROJECTS = 4;

function Panel({id, current, children}: {id: string; current: string; children: React.ReactNode}) {
  return (
    <div role="tabpanel" id={'panel-' + id} hidden={id !== current} className="space-y-4">
      {children}
    </div>
  );
}

/**
 * Notion and Google send the browser back to `/?connect=notion|gmail&code=…&state=…`. The sign-in is finished here and
 * the address cleaned; then the service it was for opens, a project's on the project's own page, and says how it went.
 * GitHub's return is its own card's.
 */
function useSignInReturn() {
  const feedback = useFeedback();
  const handled = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search),
      from = params.get('connect');
    if (handled.current || (from !== 'notion' && from !== 'gmail')) return;
    handled.current = true;
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    const started = returnedFor(),
      // One left behind by a sign-in elsewhere says nothing about this one.
      target: ServiceTarget =
        started && (started.service === 'notion') === (from === 'notion') ? started : {service: from};
    const open = (service: ServiceTarget) => window.location.replace(serviceHref(service, !!service.project));
    const fail = (text: string) => {
      signInFailed(target, text);
      open(target);
    };
    const code = params.get('code'),
      state = params.get('state'),
      site = from === 'notion' ? 'Notion' : 'Google';
    if (!code || !state) {
      fail(`${site} sign-in ${params.get('error') === 'access_denied' ? 'was cancelled' : 'did not finish'}.`);
      return;
    }
    if (from === 'notion')
      apiPost('/connections/notion/finish', {code, state, ...(target.project ? {project: target.project} : {})}).then(
        () => {
          open(target);
          feedback.toast(
            target.project
              ? 'The project’s Notion is connected. Turn it on here.'
              : 'Notion is connected. Turn it on here.',
          );
          void refreshResources();
        },
        e => fail(signInWords(e)),
      );
    // Google's answer says which of its sign-ins this was (ADR-0332).
    else
      apiPost<{for?: string; project?: string}>('/connections/gmail/finish', {code, state}).then(
        result => {
          // Gmail's own Connect again asks for the sheets too when they are in use.
          if (started?.service === 'gmail' && result?.for === 'sheets') {
            open(target);
            feedback.toast('Gmail and Google Sheets are connected again.');
          } else if (result?.for === 'sheets') {
            open({service: 'sheets', project: result.project});
            feedback.toast(
              result.project
                ? 'Google Sheets is connected for the project. Pick its sheets here.'
                : 'Google Sheets is connected. Pick your sheets here.',
            );
          } else {
            open({service: 'gmail'});
            feedback.toast('Gmail is connected. Ask Nocheh about your mail in your private chat.');
          }
          void refreshResources();
        },
        e => fail(googleWords(e)),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** You or a project, with its services under it. */
function OwnerRow({owner, open}: {owner: ServiceOwner; open: boolean}) {
  const {project} = owner;
  return (
    <TreeRow
      id={'services:' + (project?.id ?? 'you')}
      name={project?.name ?? 'You'}
      icon={project ? FolderKanban : UserRound}
      open={open}
      title={
        project ? (
          <TreeLink strong href={href('projects', {project: project.id})}>
            {project.name}
          </TreeLink>
        ) : (
          <span className="font-medium">You</span>
        )
      }
      holds={owner.ready && owner.on > 0 && `${owner.on} connected`}
      cells={[null]}
    >
      {owner.services.map(service => (
        <ServiceRow key={service.id} service={service} project={project} />
      ))}
    </TreeRow>
  );
}

export default function Connections() {
  const [view, setView] = useView(views);
  const projects = useResource<{projects: {id: string; name: string; state: string}[]}>('/projects?after=', 30000);
  const active = (projects.data?.projects ?? [])
    .filter(project => project.state === 'active')
    .sort((a, b) => a.name.localeCompare(b.name));
  const owners = useServices(active, true);
  useSignInReturn();
  return (
    <Page
      title="Connections"
      description={
        view === 'connections'
          ? `${servicesLine(owners)} Yours are used only in your private chat. A project’s are used in its groups too.`
          : undefined
      }
      tabs={
        <Tabs
          label="Connections sections"
          value={view}
          onChange={setView}
          tabs={views.map(id => ({id, label: labels[id]}))}
        />
      }
    >
      <Panel id="connections" current={view}>
        {projects.error && !projects.data && (
          <LoadError what="the projects’ connections" onRetry={() => void refreshResources()} />
        )}
        <Section>
          {projects.data || projects.error ? (
            <Tree label="Connections" columns={['Service', 'State']}>
              {owners.map(owner => (
                <OwnerRow
                  key={owner.project?.id ?? 'you'}
                  owner={owner}
                  open={!owner.project || owner.on + owner.again > 0 || active.length <= FEW_PROJECTS}
                />
              ))}
            </Tree>
          ) : (
            <LoadingRows rows={6} />
          )}
        </Section>
      </Panel>
      <Panel id="github" current={view}>
        <GithubConnection />
      </Panel>
      <ServicePanel owners={owners} />
    </Page>
  );
}
