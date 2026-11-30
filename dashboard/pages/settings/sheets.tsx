/**
 * Google Sheets (ADR-0332): your own, on your Google sign-in with the Sheets permission added, or a project's, on its own
 * Google sign-in with the same Google keys. Each opens only the sheets on its list (Picked sheets, the default) or any
 * sheet whose link someone gives (All sheets). Reads run at once; a change asks on a card, where you can allow the person
 * who asked, in that chat, for 12 hours or always. Every control saves at once.
 */
import {useState} from 'react';
import {ExternalLink, Plus, Unplug} from 'lucide-react';
import {apiPost, type ApiError} from '../../lib/api';
import {refreshResources, useResource} from '../../lib/resource';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Facts,
  Input,
  LoadError,
  LoadingRows,
  Notice,
  Segmented,
  SettingRow,
} from '../../ui/core';
import {useFeedback} from '../../ui/overlay';
import {errorWords, when} from '../memory/shared';

export type SheetsStatus = {
  client: boolean;
  connected: boolean;
  /** Your own only: whether Gmail is signed in, so adding Sheets signs in again with both. */
  gmail?: boolean;
  email: string | null;
  connected_at: number | null;
  reconnect: boolean;
};
type SheetsList = {
  connection: string;
  access: 'picked' | 'all';
  revision: number;
  sheets: {sheet: string; name: string; added_at: string}[];
};

const sheetsApi = 'https://console.cloud.google.com/apis/library/sheets.googleapis.com';
/** Words for the codes a Google Sheets sign-in, a pasted link or a call can end with. */
export const sheetsFailures: Record<string, string> = {
  gmail_client_missing: 'Save your Google keys in Your Gmail first.',
  sheets_scope_missing: 'Editing your sheets was unticked on Google’s page. Press Connect again and leave it ticked.',
  sheets_api_off: 'The Google Sheets API is off in your Google project. Turn it on, then try again.',
  sheets_reconnect_needed: 'Google ended the sign-in. Press Connect again.',
  sheets_not_connected: 'Sign in with Google first.',
  sheets_not_allowed: 'Your Google sign-in does not include Sheets yet. Press Allow Google Sheets.',
  invalid_sheet_link: 'That isn’t a Google Sheets link. Copy the address of the sheet from your browser.',
  sheet_not_shared: 'This Google account can’t open that sheet. Share it with the account first.',
  sheet_not_found: 'Google has no sheet at that link.',
  sheets_unavailable: 'Google could not be reached. Try again in a minute.',
  sheets_settings_changed: 'These settings changed elsewhere. They are shown again; try once more.',
};
const failureWords = (e: unknown) => sheetsFailures[(e as ApiError)?.message ?? ''] ?? errorWords(e);
const returnAddress = () => window.location.origin + '/?connect=gmail';

/** Your own Google Sheets, or a project's when `project` is given. */
export function SheetsConnection({project}: {project?: {id: string; name: string}}) {
  const query = project ? '?project=' + encodeURIComponent(project.id) : '';
  const status = useResource<SheetsStatus>('/connections/sheets' + query);
  const list = useResource<SheetsList>('/sheets' + query);
  const feedback = useFeedback();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const connection = project?.id ?? 'own';

  const run = async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      setProblem(failureWords(e));
    } finally {
      setBusy(null);
      await refreshResources().catch(() => {});
    }
  };
  const connect = () =>
    run('connect', async () => {
      const {url} = await apiPost<{url: string}>('/connections/sheets/start', {
        redirect: returnAddress(),
        ...(project ? {project: project.id} : {}),
      });
      window.location.assign(url);
    });
  const disconnect = async () => {
    if (!project) return;
    const ok = await feedback.confirm({
      title: 'Disconnect Google Sheets?',
      body: 'Nocheh forgets this project’s Google sign-in and asks Google to end it. The sheets stay as they are, and so does the list.',
      confirm: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    await run('disconnect', async () => {
      await apiPost('/connections/sheets/disconnect', {project: project.id});
      feedback.toast('Google Sheets disconnected.');
    });
  };
  const setAccess = async (access: 'picked' | 'all') => {
    if (!list.data || access === list.data.access) return;
    if (access === 'all') {
      const ok = await feedback.confirm({
        title: 'Open all sheets?',
        body: project
          ? 'Anyone who talks to Nocheh in this project’s groups can then have it read any sheet this Google account can open, by giving its link. Changes still ask on a card.'
          : 'Nocheh can then read any sheet your Google account can open, when its link is given in your private chat. Changes still ask on a card.',
        confirm: 'Open all sheets',
      });
      if (!ok) return;
    }
    await run('access', async () => {
      await apiPost('/sheets', {connection, access, expected_revision: list.data!.revision});
      feedback.toast(access === 'all' ? 'All sheets are open.' : 'Only the picked sheets are open.');
    });
  };
  const add = () =>
    run('add', async () => {
      const found = await apiPost<{sheet: string; name: string}>('/connections/sheets/check', {
        link,
        ...(project ? {project: project.id} : {}),
      });
      await apiPost('/sheets/links', {connection, sheet: found.sheet, name: found.name});
      setLink('');
      feedback.toast(found.name + ' is on the list.');
    });
  const remove = (sheet: string, name: string) =>
    run('remove:' + sheet, async () => {
      await apiPost('/sheets/links', {connection, sheet, name: null});
      feedback.toast(name + ' is off the list.');
    });

  if ((status.error && !status.data) || (list.error && !list.data))
    return <LoadError what="Google Sheets" onRetry={() => void refreshResources()} />;
  if (!status.data || !list.data)
    return (
      <Card>
        <LoadingRows rows={3} />
      </Card>
    );
  const data = status.data,
    saved = list.data;
  const signedIn = data.connected || data.reconnect;
  const title = project ? 'Google Sheets for this project' : 'Your Google Sheets';
  const id = 'sheets-' + connection;
  return (
    <Card aria-labelledby={id}>
      <CardHeader
        id={id}
        title={title}
        description={
          project
            ? 'Used in this project’s groups and in your private chat; members’ private chats only read. Reads run at once. Each change asks you on a card, where you can allow the person who asked, in that chat, for 12 hours or always.'
            : 'Used only in your private chat. Reads run at once. Each change asks you on a card, where you can allow it for 12 hours or always.'
        }
        action={
          data.connected ? (
            <Badge tone="good" dot>
              Connected{data.email ? ' to ' + data.email : ''}
            </Badge>
          ) : data.reconnect ? (
            <Badge tone="warn" dot>
              Sign in again
            </Badge>
          ) : (
            <Badge dot>Not connected</Badge>
          )
        }
      />
      <div className="mt-3 border-t border-line">
        {problem && (
          <div className="px-5 pt-4">
            <Notice tone="bad">{problem}</Notice>
          </div>
        )}
        <SettingRow
          title="Google sign-in"
          description={
            !data.client ? (
              <>
                Save your Google keys in{' '}
                <a className="underline" href="#connections">
                  Connections › Yours › Your Gmail
                </a>{' '}
                first. Personal mode keys sign in only your own Google account.
              </>
            ) : data.connected ? (
              <Facts
                rows={[
                  ['Account', data.email],
                  ['Signed in', data.connected_at ? when(new Date(data.connected_at * 1000).toISOString()) : ''],
                ]}
              />
            ) : data.reconnect ? (
              'Google ended the sign-in. Connect again to keep using it.'
            ) : project ? (
              'Sign in with your Google account for this project. Turn on the Google Sheets API in your Google project first.'
            ) : data.gmail ? (
              'Your Gmail sign-in does not include Sheets yet. Sign in again to allow both. Turn on the Google Sheets API in your Google project first.'
            ) : (
              'Sign in with Google. Turn on the Google Sheets API in your Google project first.'
            )
          }
          more={
            <>
              <p>
                <a className="underline" href={sheetsApi} target="_blank" rel="noreferrer">
                  Google Sheets API
                </a>{' '}
                must be on in the Google project of your keys.
              </p>
              {!project && <p>Your own Sheets use your Gmail sign-in: Disconnect in Your Gmail ends both.</p>}
            </>
          }
        >
          <div className="flex flex-wrap gap-2 sm:justify-end">
            <Button
              variant={data.connected ? 'secondary' : 'primary'}
              busy={busy === 'connect'}
              disabled={!data.client || !!busy}
              onClick={() => void connect()}
            >
              <ExternalLink aria-hidden />{' '}
              {signedIn ? 'Connect again' : !project && data.gmail ? 'Allow Google Sheets' : 'Connect Google Sheets'}
            </Button>
            {project && signedIn && (
              <Button variant="ghost" busy={busy === 'disconnect'} disabled={!!busy} onClick={() => void disconnect()}>
                <Unplug aria-hidden /> Disconnect
              </Button>
            )}
          </div>
        </SettingRow>
        <SettingRow
          title="Which sheets"
          description={
            saved.access === 'all'
              ? 'Any sheet this Google account can open, when its link is given.'
              : 'Only the sheets on the list below.'
          }
        >
          <div className="flex sm:justify-end">
            <Segmented
              label="Which sheets"
              value={saved.access}
              disabled={!!busy}
              onChange={value => void setAccess(value)}
              options={[
                {value: 'picked', label: 'Picked sheets'},
                {value: 'all', label: 'All sheets'},
              ]}
            />
          </div>
        </SettingRow>
        <div className="grid gap-3 border-t border-line px-5 py-4">
          {saved.sheets.length ? (
            <ul className="divide-y divide-line" aria-label={project ? 'This project’s sheets' : 'Your sheets'}>
              {saved.sheets.map(item => (
                <li key={item.sheet} className="flex items-center justify-between gap-2 py-2">
                  <span className="truncate font-medium">{item.name}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    busy={busy === 'remove:' + item.sheet}
                    disabled={!!busy}
                    onClick={() => void remove(item.sheet, item.name)}
                  >
                    Remove<span className="sr-only"> {item.name}</span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted">
              {saved.access === 'all' ? 'No sheet is named here yet.' : 'No sheet is on the list yet.'}
            </p>
          )}
          <form
            className="flex flex-wrap gap-2"
            onSubmit={event => {
              event.preventDefault();
              void add();
            }}
          >
            <Input
              aria-label="Sheet link"
              autoComplete="off"
              placeholder="Paste a sheet’s link"
              value={link}
              maxLength={500}
              className="min-w-0 flex-1 basis-64"
              onChange={event => setLink(event.target.value)}
            />
            <Button
              type="submit"
              variant="secondary"
              busy={busy === 'add'}
              disabled={!data.connected || !link.trim() || !!busy}
            >
              <Plus aria-hidden /> Add
            </Button>
          </form>
        </div>
      </div>
    </Card>
  );
}

/** A project's Google Sheets state for the Connections › Projects table. */
export function ProjectSheets({project}: {project: string}) {
  const query = '?project=' + encodeURIComponent(project);
  const status = useResource<SheetsStatus>('/connections/sheets' + query);
  const list = useResource<SheetsList>('/sheets' + query);
  if ((status.error && !status.data) || (list.error && !list.data))
    return <span className="text-muted">Couldn’t check</span>;
  if (!status.data || !list.data) return <span className="text-muted">…</span>;
  if (status.data.reconnect)
    return (
      <Badge tone="warn" dot>
        Sign in again
      </Badge>
    );
  if (!status.data.connected) return <span className="text-muted">None</span>;
  return (
    <span className="text-[13px] text-fg">
      {list.data.access === 'all'
        ? 'All sheets'
        : list.data.sheets.length === 1
          ? '1 sheet'
          : list.data.sheets.length + ' sheets'}
    </span>
  );
}
