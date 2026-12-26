/**
 * Your Gmail (ADR-0272): the owner's own Gmail, read only, used only in the owner's private chat. It is on as soon as
 * you are signed in to Google. The sign-in and its keys are shared with your own Google Sheets, so the keys are changed
 * here and Disconnect, here or there, ends both. Every control acts at once.
 */
import {useState} from 'react';
import {ExternalLink, KeyRound, Unplug} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {apiPost} from '../../lib/api';
import {refreshResources, useResource} from '../../lib/resource';
import {Action} from '../../ui/action';
import {Section} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Facts} from '../../ui/stat';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {when} from '../memory/shared';
import {disconnectGoogle, GoogleKeysWindow, googleWords, openGoogle, type GoogleStatus} from './google';
import type {SheetsList} from './sheets';

export function GmailConnection() {
  const status = useResource<GoogleStatus>('/connections/gmail');
  // Signing in again asks for the sheets too when they are in use; Google forgets that with the sign-in.
  const sheets = useResource<SheetsList>('/sheets');
  const feedback = useFeedback();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [keys, setKeys] = useState<'set up' | 'change' | null>(null);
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
  const disconnect = async () => {
    if (!(await feedback.confirm(disconnectGoogle))) return;
    await run('disconnect', async () => {
      await apiPost('/connections/gmail/disconnect', {});
      feedback.toast('Google disconnected.');
    });
  };

  if (status.error && !status.data) return <LoadError what="Gmail" onRetry={() => void refreshResources()} />;
  if (!status.data)
    return (
      <Section>
        <LoadingRows rows={2} />
      </Section>
    );
  const data = status.data;
  const both = sheets.data?.access === 'all' || !!sheets.data?.sheets.length;
  return (
    <Section>
      {problem && (
        <div className="px-4 pt-4">
          <Notice tone="bad">{problem}</Notice>
        </div>
      )}
      {data.connected || data.reconnect ? (
        <>
          <SettingRow
            title="Google sign-in"
            description={
              data.connected ? (
                <>
                  <Facts
                    rows={[
                      ['Account', data.email],
                      ['Signed in', data.connected_at ? when(new Date(data.connected_at * 1000).toISOString()) : ''],
                    ]}
                  />
                  <span className="mt-1.5 block">Your own Google Sheets use this sign-in too.</span>
                </>
              ) : (
                'Google ended the sign-in. Connect again to keep using it.'
              )
            }
          >
            <div className="flex flex-wrap gap-2 sm:justify-end">
              <Action
                variant={data.connected ? 'outline' : 'default'}
                busy={busy === 'connect'}
                disabled={!!busy}
                onClick={() => void run('connect', () => openGoogle(both ? 'sheets' : 'gmail', {service: 'gmail'}))}
              >
                <ExternalLink aria-hidden /> Connect again
              </Action>
              <Action variant="ghost" busy={busy === 'disconnect'} disabled={!!busy} onClick={() => void disconnect()}>
                <Unplug aria-hidden /> Disconnect
              </Action>
            </div>
          </SettingRow>
          <SettingRow
            title="Google keys"
            description={`Saved for the client ${(data.client ?? '').split('-')[0]}…. Keys from another Google project sign you out here.`}
          >
            <div className="flex sm:justify-end">
              <Button variant="outline" disabled={!!busy} onClick={() => setKeys('change')}>
                <KeyRound aria-hidden /> Change keys
              </Button>
            </div>
          </SettingRow>
        </>
      ) : (
        <SettingRow
          title="Google sign-in"
          description={
            data.client
              ? 'Your Google keys are saved. Sign in with Google to finish.'
              : 'Make your Google keys, paste them here, then sign in with Google. Google lets only you sign in to a project you make in Personal mode, with no review and no sign-in that runs out.'
          }
        >
          <div className="flex sm:justify-end">
            <Button onClick={() => setKeys('set up')}>{data.client ? 'Connect Gmail' : 'Set up Gmail'}</Button>
          </div>
        </SettingRow>
      )}
      {/* Made afresh for each opening, so a second one never starts where the first was left. */}
      {keys && <GoogleKeysWindow use="gmail" open change={keys === 'change'} onClose={() => setKeys(null)} />}
    </Section>
  );
}
