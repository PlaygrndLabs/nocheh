/**
 * Google Sheets (ADR-0332): your own, on your Google sign-in with the Sheets permission added, or a project's, on its own
 * Google sign-in with the same Google keys. Each opens only the sheets on its list (Picked sheets, the default) or any
 * sheet whose link someone gives (All sheets). A sheet joins the list from a list of the account's own sheets, found by name
 * through Google Drive (ADR-0337), or by its link. Reads run at once; a change asks on a card, where you can allow the person
 * who asked, in that chat, for 12 hours or always. Every control saves at once.
 */
import {useState} from 'react';
import {ExternalLink, Plus, Search, Unplug} from 'lucide-react';
import {apiPost, type ApiError} from '../../lib/api';
import {refreshResources, useResource} from '../../lib/resource';
import {ago} from '../../lib/system-format';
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
import {errorWords, useDebounced, when} from '../memory/shared';

export type SheetsStatus = {
  client: boolean;
  connected: boolean;
  /** Your own only: whether Gmail is signed in, so adding Sheets signs in again with both. */
  gmail?: boolean;
  email: string | null;
  connected_at: number | null;
  reconnect: boolean;
  /** Whether the sign-in also sees Drive's file names, so its sheets can be listed to pick from. */
  list?: boolean;
};
type Found = {sheets: {sheet: string; name: string; changed_at: string | null}[]};
type SheetsList = {
  connection: string;
  access: 'picked' | 'all';
  revision: number;
  sheets: {sheet: string; name: string; added_at: string}[];
};

const sheetsApi = 'https://console.cloud.google.com/apis/library/sheets.googleapis.com';
const driveApi = 'https://console.cloud.google.com/apis/library/drive.googleapis.com';
/** How many of the account's sheets the chooser shows at once; a search narrows them. */
const shown = 10;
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
  drive_api_off: 'The Google Drive API is off in your Google project. Turn it on to list your sheets, then try again.',
  sheets_list_not_allowed:
    'Seeing your Drive file names was unticked on Google’s page. Press Connect again and leave it ticked to list your sheets.',
  invalid_sheet_search: 'Search with up to 100 characters on one line.',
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
  const [typed, setTyped] = useState('');
  const words = useDebounced(typed.trim());
  const connection = project?.id ?? 'own';
  const listing = !!status.data?.connected && !!status.data.list;
  const found = useResource<Found>(
    listing
      ? '/connections/sheets/find?' +
          new URLSearchParams({...(project ? {project: project.id} : {}), ...(words ? {words} : {})}).toString()
      : null,
  );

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
  /** A sheet by its link or id, checked with this connection's sign-in and listed by its own title. */
  const add = (value: string, name: string) =>
    run(name, async () => {
      const checked = await apiPost<{sheet: string; name: string}>('/connections/sheets/check', {
        link: value,
        ...(project ? {project: project.id} : {}),
      });
      await apiPost('/sheets/links', {connection, sheet: checked.sheet, name: checked.name});
      if (name === 'add') setLink('');
      feedback.toast(checked.name + ' is on the list.');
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
  const onList = new Set(saved.sheets.map(item => item.sheet));
  const choices = (found.data?.sheets ?? []).filter(item => !onList.has(item.sheet)).slice(0, shown);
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
              'Sign in with your Google account for this project. Turn on the Google Sheets and Google Drive APIs in your Google project first.'
            ) : data.gmail ? (
              'Your Gmail sign-in does not include Sheets yet. Sign in again to allow both. Turn on the Google Sheets and Google Drive APIs in your Google project first.'
            ) : (
              'Sign in with Google. Turn on the Google Sheets and Google Drive APIs in your Google project first.'
            )
          }
          more={
            <>
              <p>
                The{' '}
                <a className="underline" href={sheetsApi} target="_blank" rel="noreferrer">
                  Google Sheets API
                </a>{' '}
                and the{' '}
                <a className="underline" href={driveApi} target="_blank" rel="noreferrer">
                  Google Drive API
                </a>{' '}
                must be on in the Google project of your keys. Drive is used only to list your sheets by name, on this
                page; Nocheh never opens other files.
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
          {data.connected && (
            <div className="grid gap-2" role="group" aria-label="Choose from your sheets">
              <h3 className="text-sm font-medium">Choose from your sheets</h3>
              {!data.list ? (
                <p className="text-[13px] text-muted">
                  To pick from a list of your sheets, turn on the Google Drive API, then press Connect again and allow
                  Nocheh to see your Drive file names. Nocheh lists only sheets, only here.
                </p>
              ) : (
                <>
                  <div className="relative">
                    <Search
                      aria-hidden
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
                    />
                    <Input
                      type="search"
                      aria-label="Search your sheets"
                      autoComplete="off"
                      placeholder="Search your sheets by name"
                      value={typed}
                      maxLength={100}
                      className="pl-9"
                      onChange={event => setTyped(event.target.value)}
                    />
                  </div>
                  {found.error && !found.data ? (
                    <Notice tone="bad">{sheetsFailures[found.error] ?? errorWords(found.error)}</Notice>
                  ) : !found.data ? (
                    <LoadingRows rows={2} />
                  ) : choices.length ? (
                    <ul className="divide-y divide-line" aria-label="Sheets to add">
                      {choices.map(item => (
                        <li key={item.sheet} className="flex items-center justify-between gap-2 py-2">
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{item.name}</span>
                            {item.changed_at && (
                              <span className="block text-[13px] text-muted">Changed {ago(item.changed_at)}</span>
                            )}
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            busy={busy === 'pick:' + item.sheet}
                            disabled={!!busy}
                            onClick={() => void add(item.sheet, 'pick:' + item.sheet)}
                          >
                            <Plus aria-hidden /> Add<span className="sr-only"> {item.name}</span>
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-[13px] text-muted">
                      {words
                        ? 'No other sheet has that in its name.'
                        : found.data.sheets.length
                          ? 'These sheets are all on the list already. Search by name to find others.'
                          : 'This Google account has no sheets yet.'}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
          {data.connected && <h3 className="mt-2 text-sm font-medium">Or paste a sheet’s link</h3>}
          <form
            className="flex flex-wrap gap-2"
            onSubmit={event => {
              event.preventDefault();
              void add(link, 'add');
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
