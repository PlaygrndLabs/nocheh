/**
 * What your Gmail (ADR-0272) and your Google Sheets (ADR-0332) share: one set of Google keys and one sign-in. A
 * project's Google Sheets sign in on their own with the same keys.
 * Reading mail is a Google "restricted" permission, so the owner makes a Google Cloud project in Personal mode, which
 * needs no review and keeps its sign-in, and pastes its OAuth client here. Google sends the browser back to
 * `/?connect=gmail` for every sign-in. The secret and the tokens never come back. Every control acts at once.
 */
import {useState} from 'react';
import {ExternalLink, KeyRound} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {apiPost, type ApiError} from '../../lib/api';
import {refreshResources, useResource} from '../../lib/resource';
import {Action} from '../../ui/action';
import {Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {CopyLine, SetupStep, SetupText, SetupWindow, setupStatus} from '../../ui/setup';
import {leaveToSignIn, type ServiceTarget} from '../connections/sign-in';
import {errorWords} from '../memory/shared';

export type GoogleStatus = {
  client: string | null;
  connected: boolean;
  email: string | null;
  connected_at: number | null;
  reconnect: boolean;
};

const personalPage = 'https://console.cloud.google.com/auth/overview/personal';
const library = 'https://console.cloud.google.com/apis/library/';
const apis = {
  gmail: ['Gmail API', library + 'gmail.googleapis.com'],
  sheets: ['Google Sheets API', library + 'sheets.googleapis.com'],
  drive: ['Google Drive API', library + 'drive.googleapis.com'],
} as const;

/** Words for the codes a Google sign-in, a pasted link or a call can end with. */
export const googleFailures: Record<string, string> = {
  invalid_gmail_client: 'That doesn’t look like a Google client ID and secret. Copy both again from Google.',
  gmail_client_missing: 'Save your Google keys first.',
  gmail_sign_in_expired: 'That Google sign-in took too long or was started elsewhere. Press Connect again.',
  gmail_sign_in_refused:
    'Google did not accept the sign-in. Check the keys and the redirect address in Google, then press Connect again.',
  gmail_scope_missing: 'Reading your email was unticked on Google’s page. Press Connect again and leave it ticked.',
  gmail_api_off: 'The Gmail API is off in your Google project. Turn it on, then press Connect again.',
  gmail_reconnect_needed: 'Google ended the sign-in. Press Connect again.',
  invalid_gmail_redirect:
    'Open the dashboard on this computer (localhost) or at its https address, then connect Google.',
  gmail_unavailable: 'Google could not be reached. Try again in a minute.',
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
export const googleWords = (e: unknown) => googleFailures[(e as ApiError)?.message ?? ''] ?? errorWords(e);

const returnAddress = () => window.location.origin + '/?connect=gmail';

/** Leaves for Google's sign-in, which asks to allow the mail, or the mail and the sheets; a project's asks for sheets. */
export async function openGoogle(use: 'gmail' | 'sheets', target: ServiceTarget = {service: use}) {
  const {url} = await apiPost<{url: string}>(`/connections/${use}/start`, {
    redirect: returnAddress(),
    ...(target.project ? {project: target.project} : {}),
  });
  leaveToSignIn(target, url);
}

/** One of Google's APIs, linked to the page that turns it on. */
export const GoogleApi = ({api}: {api: keyof typeof apis}) => (
  <a className="underline" href={apis[api][1]} target="_blank" rel="noreferrer">
    {apis[api][0]}
  </a>
);

/**
 * From nothing to a first sign-in, in one window: make the keys, paste them, sign in. `use` is what the owner set out
 * to connect, so the window turns on that service's APIs and ends with its own button.
 */
export function GoogleKeysWindow({
  use,
  project,
  open,
  onClose,
  change = false,
}: {
  use: 'gmail' | 'sheets';
  /** Whose Google Sheets: a project's id, or your own without one. */
  project?: string;
  open: boolean;
  onClose: () => void;
  /** Opens on pasting new keys although some are saved. */
  change?: boolean;
}) {
  const status = useResource<GoogleStatus>('/connections/gmail');
  const feedback = useFeedback();
  const [busy, setBusy] = useState<'keys' | 'connect' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(change);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const client = status.data?.client ?? null;
  const connect = use === 'gmail' ? 'Connect Gmail' : 'Connect Google Sheets';
  const keysNeeded = !client || editing;

  const run = async (name: 'keys' | 'connect', work: () => Promise<void>) => {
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
  const saveKeys = () =>
    run('keys', async () => {
      await apiPost('/connections/gmail/client', {client_id: clientId, client_secret: secret});
      setClientId('');
      setSecret('');
      setEditing(false);
      feedback.toast(`Google keys saved. Press ${connect}.`);
    });
  const problemNotice = problem && <Notice tone="bad">{problem}</Notice>;
  return (
    <SetupWindow
      open={open}
      onOpenChange={next => !next && onClose()}
      title={connect}
      description="Your own Google keys, then one Google sign-in."
      status={setupStatus({
        busy: busy === 'keys' ? 'Checking your Google keys…' : busy === 'connect' ? 'Opening Google…' : null,
        problem,
        waiting: keysNeeded
          ? clientId.trim() && secret.trim()
            ? 'Keys pasted. Press Save keys.'
            : 'Waiting for your Google keys…'
          : `Keys saved. Press ${connect}.`,
      })}
    >
      <SetupStep number={1} title="Make your Google keys" done={!keysNeeded}>
        {keysNeeded && (
          <>
            <ol className="grid list-decimal gap-1.5 pl-4 text-sm text-muted-foreground">
              <li>
                Signed in to Google with the account you want Nocheh to use, open{' '}
                <a className="underline" href={personalPage} target="_blank" rel="noreferrer">
                  Google’s Personal mode page
                </a>
                . Check the account picture at the top right: Personal mode keys work only for the account that made
                them. With another account, Google later says “Error 403: client_user_mismatch”.
              </li>
              <li>Keep the project it offers, and pick Web application as the application type.</li>
              <li>Under Authorized redirect URIs, add this address:</li>
            </ol>
            <CopyLine value={returnAddress()} label="Address" />
            <ol start={4} className="grid list-decimal gap-1.5 pl-4 text-sm text-muted-foreground">
              <li>Press Continue, then copy the Client ID and Client secret. Google shows the secret only once.</li>
              <li>
                Turn on the{' '}
                {use === 'gmail' ? (
                  <GoogleApi api="gmail" />
                ) : (
                  <>
                    {/* Your own sign-in always reads your mail too. */}
                    {!project && (
                      <>
                        <GoogleApi api="gmail" />, the{' '}
                      </>
                    )}
                    <GoogleApi api="sheets" /> and the <GoogleApi api="drive" />
                  </>
                )}{' '}
                for that project.
              </li>
            </ol>
          </>
        )}
      </SetupStep>
      <SetupStep number={2} title="Paste the keys" done={!keysNeeded}>
        {keysNeeded ? (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={event => {
              event.preventDefault();
              void saveKeys();
            }}
          >
            <Input
              aria-label="Client ID"
              autoComplete="off"
              placeholder="Client ID (…apps.googleusercontent.com)"
              value={clientId}
              maxLength={200}
              className="min-w-0 flex-1 basis-64"
              onChange={event => setClientId(event.target.value)}
            />
            <Input
              type="password"
              aria-label="Client secret"
              autoComplete="off"
              placeholder="Client secret"
              value={secret}
              maxLength={256}
              className="min-w-0 flex-1 basis-48"
              onChange={event => setSecret(event.target.value)}
            />
            <Action
              variant="outline"
              type="submit"
              busy={busy === 'keys'}
              disabled={!clientId.trim() || !secret.trim() || !!busy}
            >
              <KeyRound aria-hidden /> Save keys
            </Action>
            {editing && client && (
              <Button variant="ghost" type="button" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <SetupText>Saved for the client {client.split('-')[0]}….</SetupText>
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy}
              onClick={() => {
                setProblem(null);
                setEditing(true);
              }}
            >
              <KeyRound aria-hidden /> Change keys
            </Button>
          </div>
        )}
        {keysNeeded && problemNotice}
      </SetupStep>
      <SetupStep number={3} title="Sign in with Google" last>
        <SetupText>
          Google opens in this tab. Choose your account and allow{' '}
          {use === 'gmail'
            ? 'reading your email.'
            : project
              ? 'your sheets.'
              : 'your email and your sheets: your own Gmail and Google Sheets share one sign-in.'}
        </SetupText>
        <div>
          <Action
            busy={busy === 'connect'}
            disabled={!client || !!busy}
            onClick={() => void run('connect', () => openGoogle(use, {service: use, project}))}
          >
            <ExternalLink aria-hidden /> {connect}
          </Action>
        </div>
        {!keysNeeded && problemNotice}
      </SetupStep>
    </SetupWindow>
  );
}

/** The question before the one sign-in behind your Gmail and your own Google Sheets ends. */
export const disconnectGoogle = {
  title: 'Disconnect Google?',
  body: 'This ends your Gmail and your own Google Sheets here. Nocheh forgets the sign-in and asks Google to end it. Your mail and sheets stay as they are, and your Google keys stay saved. A project’s Google Sheets keep their own sign-in.',
  confirm: 'Disconnect',
  danger: true,
};
