/**
 * Settings › WhatsApp (ADR-0333): Nocheh answers on WhatsApp as a linked device of a spare number, like WhatsApp Web.
 * The owner's own number tells Nocheh who the owner is there; the spare phone is linked here with a pairing code, and
 * unlinked here too. The code is shown once and never kept.
 */
import {useEffect, useState} from 'react';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {apiPost, type ApiError} from '../../lib/api';
import {useResource} from '../../lib/resource';
import {useSettings} from '../../lib/settings';
import {dateTime, whatsappReason} from '../../lib/system-format';
import {useFeedback} from '../../ui/overlay';
import {Action} from '../../ui/action';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow, ToggleCard} from '../../ui/setting';
import {Notice} from '../../ui/states';
import {StatusBadge, type Tone} from '../../ui/status';
import {Unsaved} from './telegram';

export const whatsappKeys = ['WHATSAPP_ENABLED', 'WHATSAPP_OWNER_ID', 'WHATSAPP_TYPING', 'WHATSAPP_REACTIONS'];

const changeOwner = './bin/nocheh config set WHATSAPP_OWNER_ID <number>';

/** What GET /whatsapp/link answers: the door's own view of the link, never its keys. */
type Link = {
  state: string;
  error_code: string | null;
  account: string | null;
  account_name: string | null;
  pairing: {code: string; expires_at: string} | null;
  retry_at: string | null;
};

/** A number as the owner reads it: `pn:15550000001` shows as +15550000001. */
export const shownNumber = (id: string | null | undefined): string => (id?.startsWith('pn:') ? '+' + id.slice(3) : '');
/** What the owner typed, as it is saved: digits with the country code, after `pn:`; a leading 00 is the + typed out. */
export const savedNumber = (typed: string): string => {
  const digits = typed.replace(/\D/g, '').replace(/^00/, '');
  return digits ? 'pn:' + digits : '';
};
/** WhatsApp's 8-character code, split in two halves so it is easy to type. */
export const shownCode = (code: string): string => (code.length === 8 ? code.slice(0, 4) + '-' + code.slice(4) : code);

const problems: Record<string, string> = {
  whatsapp_phone_invalid: 'Type the spare phone’s number with its country code, such as +1 555 000 0001.',
  invalid_phone: 'Type the spare phone’s number with its country code, such as +1 555 000 0001.',
  whatsapp_phone_is_owner: 'That is your own number. Link the spare phone, whose number Nocheh will answer from.',
  whatsapp_off: 'Turn WhatsApp on above, save and apply first.',
  whatsapp_disabled: 'Turn WhatsApp on above, save and apply first.',
  whatsapp_already_linked: 'A phone is already linked. Unlink it first.',
  whatsapp_pairing_busy: 'A code is already on its way. Wait a moment.',
  whatsapp_pairing_failed: 'WhatsApp didn’t give a code. Check the number and try again.',
  whatsapp_pairing_cancelled: 'That code was cancelled. Get a new one.',
  whatsapp_door_unavailable: 'Nocheh’s WhatsApp service isn’t answering. Check System › Health and try again.',
  whatsapp_door_unreachable: 'Nocheh’s WhatsApp service isn’t answering. Check System › Health and try again.',
  wait_for_active_jobs: 'Another task, such as a backup or a settings change, is running. Try again when it finishes.',
  job_busy: 'Nocheh is already doing this. Try again in a moment.',
};
const problem = (error: unknown): string =>
  problems[(error as ApiError).message] ?? 'Nocheh couldn’t do this. Try again.';

/** What the link's state means for the owner, in a word and a line. */
export function linkSummary(link: Link | null): {label: string; tone: Tone; detail: string} {
  if (!link) return {label: 'Checking…', tone: 'neutral', detail: ''};
  const who = [link.account_name, shownNumber(link.account)].filter(Boolean).join(' · ');
  switch (link.state) {
    case 'connected':
      return {label: 'Linked', tone: 'good', detail: who ? `Linked as ${who}.` : 'Linked.'};
    case 'recovering':
      return {
        label: 'Reconnecting',
        tone: 'warn',
        detail: (who ? `Linked as ${who}. ` : '') + 'The connection dropped; Nocheh reconnects.',
      };
    case 'starting':
      return {label: 'Connecting', tone: 'info', detail: who ? `Linked as ${who}.` : 'Connecting to WhatsApp.'};
    case 'pairing':
      return {label: 'Waiting for code', tone: 'info', detail: 'Type the code on the spare phone.'};
    case 'unlinked':
      return {label: 'Not linked', tone: 'warn', detail: whatsappReason(link.error_code) || 'No phone is linked yet.'};
    case 'logged_out':
      return {label: 'Logged out', tone: 'bad', detail: 'WhatsApp ended the link. Link the spare phone again.'};
    case 'paused':
      return {
        label: 'Paused',
        tone: 'warn',
        detail: `WhatsApp couldn’t reconnect many times in a row. Paused until ${link.retry_at ? dateTime(link.retry_at) : 'later'}.`,
      };
    case 'failed':
      return {
        label: 'Refused',
        tone: 'bad',
        detail:
          (whatsappReason(link.error_code) || 'WhatsApp refused the connection.') +
          ' Nocheh doesn’t try again by itself.',
      };
    case 'disabled':
      return {
        label: 'Turned off',
        tone: 'neutral',
        detail: 'Turn WhatsApp on, save and apply, then link the spare phone.',
      };
    default:
      return {label: 'Unknown', tone: 'neutral', detail: ''};
  }
}

export function WhatsAppSettings() {
  const s = useSettings();
  const enabled = s.value('WHATSAPP_ENABLED') === 'true';
  // Linking asks the running door, which follows the saved and applied settings, not this form.
  const savedOn = s.saved('WHATSAPP_ENABLED') === 'true';
  const owner = s.value('WHATSAPP_OWNER_ID');
  // Set here the first time; once saved it changes only from the command line (ADR-0244).
  const ownerFixed = !!s.saved('WHATSAPP_OWNER_ID');
  return (
    <>
      {!enabled && (
        <Notice tone="warn" title="WhatsApp is off">
          Nocheh doesn’t receive or answer WhatsApp messages until you turn it on and save.
        </Notice>
      )}
      <ToggleCard
        id="whatsapp-enabled"
        title="WhatsApp"
        label="WhatsApp"
        badge={<Unsaved show={s.changed('WHATSAPP_ENABLED')} />}
        description="Nocheh answers on WhatsApp from a spare number, linked like WhatsApp Web. It only replies; it never writes to anyone first."
        checked={enabled}
        disabled={s.busy}
        onChange={on => s.set('WHATSAPP_ENABLED', on ? 'true' : 'false')}
        // Your number is set before WhatsApp can be turned on, so it stays in view.
        open
      >
        <SettingRow
          title={
            <>
              Your WhatsApp number
              <Unsaved show={s.changed('WHATSAPP_OWNER_ID')} />
            </>
          }
          description={
            ownerFixed ? (
              <>
                Only you can manage Nocheh. To change it, run <code className="text-xs">{changeOwner}</code> on the
                computer that runs Nocheh.
              </>
            ) : (
              'Your own number, with its country code, not the spare phone’s. Only you can manage Nocheh.'
            )
          }
          htmlFor="whatsapp-owner"
        >
          <div className="flex items-center gap-2">
            <span aria-hidden className="text-sm text-muted-foreground">
              +
            </span>
            <Input
              id="whatsapp-owner"
              inputMode="tel"
              autoComplete="off"
              value={shownNumber(owner).slice(1)}
              placeholder="15550000001"
              disabled={s.busy}
              readOnly={ownerFixed}
              onChange={e => s.set('WHATSAPP_OWNER_ID', savedNumber(e.target.value))}
            />
          </div>
        </SettingRow>
        <SettingRow
          title={
            <>
              Show typing while working
              <Unsaved show={s.changed('WHATSAPP_TYPING')} />
            </>
          }
          description="Shows “typing…” in the chat while Nocheh works on a reply."
          htmlFor="whatsapp-typing"
        >
          <div className="flex sm:justify-end">
            <Switch
              id="whatsapp-typing"
              aria-label="Show typing in WhatsApp"
              checked={s.value('WHATSAPP_TYPING') !== 'false'}
              disabled={s.busy}
              onCheckedChange={on => s.set('WHATSAPP_TYPING', on ? 'true' : 'false')}
            />
          </div>
        </SettingRow>
        <SettingRow
          title={
            <>
              React while working
              <Unsaved show={s.changed('WHATSAPP_REACTIONS')} />
            </>
          }
          description="Puts 👀 on the message Nocheh is working on, then 👍 when it answered or 👎 when it failed."
          htmlFor="whatsapp-reactions"
        >
          <div className="flex sm:justify-end">
            <Switch
              id="whatsapp-reactions"
              aria-label="React in WhatsApp"
              checked={s.value('WHATSAPP_REACTIONS') !== 'false'}
              disabled={s.busy}
              onCheckedChange={on => s.set('WHATSAPP_REACTIONS', on ? 'true' : 'false')}
            />
          </div>
        </SettingRow>
      </ToggleCard>
      {savedOn ? (
        <LinkedPhone ownerNumber={s.saved('WHATSAPP_OWNER_ID')} />
      ) : (
        enabled && (
          <Notice title="Link the spare phone after saving">
            Save and apply with WhatsApp on, then link the spare phone here.
          </Notice>
        )
      )}
    </>
  );
}

/** The spare phone's link: its state, a pairing code to type on it, and Unlink. */
function LinkedPhone({ownerNumber}: {ownerNumber: string}) {
  const {confirm} = useFeedback();
  const [revision, setRevision] = useState(0);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState<'' | 'pair' | 'unlink'>('');
  const [error, setError] = useState('');
  // The code the last Get code returned and when, until the door's own status shows it.
  const [asked, setAsked] = useState<{code: string; expires_at: string; at: number} | null>(null);
  // Every 3 s while a code waits to be typed, so the card turns to Linked as soon as the phone accepts it.
  const link = useResource<Link>('/whatsapp/link', asked ? 3000 : 0, revision);
  const current = link.data;
  // A status read after the code was given that no longer waits for it: linked, expired or cancelled.
  const settled =
    !!asked && !!current && (link.receivedAt ?? 0) > asked.at && !['pairing', 'starting'].includes(current.state);
  useEffect(() => {
    if (settled) setAsked(null);
  }, [settled]);
  const code = current?.state === 'pairing' ? (current.pairing ?? asked) : settled ? null : asked;
  const summary = linkSummary(current ?? null);
  const canPair = !current || ['unlinked', 'logged_out', 'failed', 'pairing'].includes(current.state);
  const canUnlink = !!current && !['unlinked', 'disabled'].includes(current.state);

  const pair = async () => {
    const digits = phone.replace(/\D/g, '').replace(/^00/, '');
    setError('');
    if (!/^[1-9]\d{6,14}$/.test(digits)) return setError(problems.whatsapp_phone_invalid!);
    if ('pn:' + digits === ownerNumber) return setError(problems.whatsapp_phone_is_owner!);
    setBusy('pair');
    try {
      const answer = await apiPost<{state: string; code: string; expires_at: string}>('/whatsapp/pair', {
        phone: digits,
      });
      setAsked({code: answer.code, expires_at: answer.expires_at, at: Date.now()});
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy('');
      setRevision(value => value + 1);
    }
  };
  const unlink = async () => {
    if (
      !(await confirm({
        title: 'Unlink the spare phone?',
        body: 'Nocheh stops receiving and answering WhatsApp messages until you link a phone again. Its keys are deleted.',
        confirm: 'Unlink',
        danger: true,
      }))
    )
      return;
    setBusy('unlink');
    setError('');
    try {
      await apiPost('/whatsapp/unlink', {});
      setAsked(null);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy('');
      setRevision(value => value + 1);
    }
  };

  return (
    <Section aria-labelledby="whatsapp-link-title">
      <SectionHeader
        id="whatsapp-link-title"
        title={
          <>
            Linked phone{' '}
            <StatusBadge tone={summary.tone} className="ml-1 align-middle">
              {summary.label}
            </StatusBadge>
          </>
        }
        description="The spare phone whose number Nocheh answers from. Keep it charged and online now and then."
      />
      <div className="border-t">
        {link.error && !current ? (
          <p role="alert" className="px-4 py-4 text-sm text-destructive">
            {problem({message: link.error})}
          </p>
        ) : (
          summary.detail && <p className="px-4 py-4 text-sm text-muted-foreground">{summary.detail}</p>
        )}
        {code && (
          <div role="status" className="border-t px-4 py-4">
            <p className="text-sm text-muted-foreground">Your code</p>
            <p className="mt-1 font-mono text-3xl font-semibold tracking-widest" aria-label="Pairing code">
              {shownCode(code.code)}
            </p>
            <ol className="mt-3 list-decimal space-y-0.5 pl-4 text-sm">
              <li>On the spare phone, open WhatsApp › Settings › Linked devices.</li>
              <li>Tap Link a device, then Link with phone number instead.</li>
              <li>Type the code. It works until {dateTime(code.expires_at)}.</li>
            </ol>
          </div>
        )}
        {canPair && (
          <SettingRow
            title="Spare phone’s number"
            description="With its country code. Nocheh shows a code to type on that phone."
            htmlFor="whatsapp-spare"
          >
            <div className="flex gap-2">
              <Input
                id="whatsapp-spare"
                inputMode="tel"
                autoComplete="off"
                value={phone}
                placeholder="+1 555 000 0002"
                disabled={!!busy}
                onChange={e => setPhone(e.target.value)}
              />
              <Action
                variant="outline"
                disabled={!!busy || !phone.trim()}
                busy={busy === 'pair'}
                onClick={() => void pair()}
              >
                {code ? 'New code' : 'Get code'}
              </Action>
            </div>
          </SettingRow>
        )}
        {canUnlink && (
          <SettingRow title="Unlink" description="Removes the link and deletes its keys. Link a phone again any time.">
            <div className="flex sm:justify-end">
              <Action variant="destructive" disabled={!!busy} busy={busy === 'unlink'} onClick={() => void unlink()}>
                Unlink
              </Action>
            </div>
          </SettingRow>
        )}
        {error && (
          <p role="alert" className="border-t px-4 py-3 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </Section>
  );
}
