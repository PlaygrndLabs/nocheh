/**
 * Google Sheets (ADR-0332): your own, on your Google sign-in with the Sheets permission added, or a project's, on its own
 * Google sign-in with the same Google keys. Each opens only the sheets on its list (Picked sheets, the default) or any
 * sheet whose link someone gives (All sheets). A sheet is ticked on a list of the account's own sheets, found by name
 * through Google Drive (ADR-0337), or added by its link. Reads run at once; a change asks on a card, where you can allow the person
 * who asked, in that chat, for 12 hours or always. Every control saves at once.
 */
import {useState} from 'react';
import {ExternalLink, Plus, Unplug} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {apiPost} from '../../lib/api';
import {refreshResources, useResource} from '../../lib/resource';
import {ago} from '../../lib/system-format';
import {SearchField} from '../../ui/toolbar';
import {Action} from '../../ui/action';
import {Segmented, TickLine} from '../../ui/form';
import {Section} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Facts} from '../../ui/stat';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {serviceHref} from '../connections/sign-in';
import {errorWords, useDebounced, when} from '../memory/shared';
import {disconnectGoogle, GoogleApi, googleFailures, GoogleKeysWindow, googleWords, openGoogle} from './google';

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
export type SheetsList = {
  connection: string;
  access: 'picked' | 'all';
  revision: number;
  sheets: {sheet: string; name: string; added_at: string}[];
};

/** How many of the account's other sheets the list shows at once; a search narrows them. */
const shown = 10;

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
  const [settingUp, setSettingUp] = useState(false);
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
      setProblem(googleWords(e));
    } finally {
      setBusy(null);
      await refreshResources().catch(() => {});
    }
  };
  const connect = () => run('connect', () => openGoogle('sheets', {service: 'sheets', project: project?.id}));
  const disconnect = async () => {
    const ok = await feedback.confirm(
      project
        ? {
            title: 'Disconnect Google Sheets?',
            body: 'Nocheh forgets this project’s Google sign-in and asks Google to end it. The sheets stay as they are, and so does the list.',
            confirm: 'Disconnect',
            danger: true,
          }
        : disconnectGoogle,
    );
    if (!ok) return;
    await run('disconnect', async () => {
      if (project) await apiPost('/connections/sheets/disconnect', {project: project.id});
      else await apiPost('/connections/gmail/disconnect', {});
      feedback.toast(project ? 'Google Sheets disconnected.' : 'Google disconnected.');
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
      <Section>
        <LoadingRows rows={3} />
      </Section>
    );
  const data = status.data,
    saved = list.data;
  const signedIn = data.connected || data.reconnect;
  // One list to tick: the picked sheets first, then the account's other sheets, both narrowed by the search.
  const onList = new Set(saved.sheets.map(item => item.sheet));
  const changed = new Map((found.data?.sheets ?? []).map(item => [item.sheet, item.changed_at]));
  const rows = [
    ...saved.sheets
      .filter(item => !words || item.name.toLowerCase().includes(words.toLowerCase()))
      .map(item => ({sheet: item.sheet, name: item.name, changed_at: changed.get(item.sheet) ?? null, picked: true})),
    ...(listing ? (found.data?.sheets ?? []) : [])
      .filter(item => !onList.has(item.sheet))
      .slice(0, shown)
      .map(item => ({...item, picked: false})),
  ];
  // Before the first sign-in there is nothing to pick from; a list made earlier stays in sight when the sign-in ends.
  const picking = signedIn || saved.sheets.length > 0 || saved.access === 'all';
  return (
    <Section>
      {problem && (
        <div className="px-4 pt-4">
          <Notice tone="bad">{problem}</Notice>
        </div>
      )}
      <SettingRow
        title="Google sign-in"
        description={
          !data.client ? (
            'Make your Google keys, paste them here, then sign in with Google. Personal mode keys sign in only your own Google account.'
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
          data.client && (
            <>
              <p>
                The <GoogleApi api="sheets" /> and the <GoogleApi api="drive" /> must be on in the Google project of
                your keys. Drive is used only to list your sheets by name, on this page; Nocheh never opens other files.
              </p>
              {!project && (
                <p>
                  Your own Sheets and your Gmail share one sign-in, so Disconnect ends both. To change your Google keys,
                  open{' '}
                  <a className="underline" href={serviceHref({service: 'gmail'})}>
                    Your Gmail
                  </a>
                  .
                </p>
              )}
            </>
          )
        }
      >
        <div className="flex flex-wrap gap-2 sm:justify-end">
          {data.client ? (
            <Action
              variant={data.connected ? 'outline' : 'default'}
              busy={busy === 'connect'}
              disabled={!!busy}
              onClick={() => void connect()}
            >
              <ExternalLink aria-hidden />{' '}
              {signedIn ? 'Connect again' : !project && data.gmail ? 'Allow Google Sheets' : 'Connect Google Sheets'}
            </Action>
          ) : (
            <Button onClick={() => setSettingUp(true)}>Set up Google Sheets</Button>
          )}
          {signedIn && (
            <Action variant="ghost" busy={busy === 'disconnect'} disabled={!!busy} onClick={() => void disconnect()}>
              <Unplug aria-hidden /> Disconnect
            </Action>
          )}
        </div>
      </SettingRow>
      <GoogleKeysWindow use="sheets" project={project?.id} open={settingUp} onClose={() => setSettingUp(false)} />
      {picking && (
        <>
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
          <div className="grid gap-3 border-t px-4 py-4">
            {listing && (
              <SearchField
                label="Search your sheets"
                autoComplete="off"
                placeholder="Search your sheets by name"
                value={typed}
                maxLength={100}
                onChange={event => setTyped(event.target.value)}
              />
            )}
            {saved.access === 'all' && saved.sheets.length > 0 && (
              <p className="text-sm text-muted-foreground">
                All sheets are open now. The ticked ones stay picked for Picked sheets.
              </p>
            )}
            {rows.length ? (
              <ul className="divide-y" aria-label={project ? 'This project’s sheets' : 'Your sheets'}>
                {rows.map(row => (
                  <li key={row.sheet}>
                    <TickLine
                      className="py-2"
                      checked={row.picked}
                      disabled={!!busy || (!row.picked && !data.connected)}
                      onChange={() =>
                        void (row.picked ? remove(row.sheet, row.name) : add(row.sheet, 'pick:' + row.sheet))
                      }
                    >
                      <span className="block truncate font-medium">{row.name}</span>
                      {row.changed_at && (
                        <span className="block text-sm text-muted-foreground">Changed {ago(row.changed_at)}</span>
                      )}
                    </TickLine>
                  </li>
                ))}
              </ul>
            ) : (
              (!listing || found.data) && (
                <p className="text-sm text-muted-foreground">
                  {words
                    ? 'No sheet has that in its name.'
                    : listing
                      ? 'This Google account has no sheets yet.'
                      : saved.access === 'all'
                        ? 'No sheet is named here yet.'
                        : 'No sheet is on the list yet.'}
                </p>
              )
            )}
            {listing &&
              (found.error && !found.data ? (
                <Notice tone="bad">{googleFailures[found.error] ?? errorWords(found.error)}</Notice>
              ) : (
                !found.data && <LoadingRows rows={2} />
              ))}
            {data.connected && !data.list && (
              <p className="text-sm text-muted-foreground">
                To tick sheets from a list of yours, turn on the Google Drive API, then press Connect again and allow
                Nocheh to see your Drive file names. Nocheh lists only sheets, only here.
              </p>
            )}
            {listing && <h3 className="mt-2 text-sm font-medium">Or paste a sheet’s link</h3>}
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
              <Action
                type="submit"
                variant="outline"
                busy={busy === 'add'}
                disabled={!data.connected || !link.trim() || !!busy}
              >
                <Plus aria-hidden /> Add
              </Action>
            </form>
          </div>
        </>
      )}
    </Section>
  );
}
