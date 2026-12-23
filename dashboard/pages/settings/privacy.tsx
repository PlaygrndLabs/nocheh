import {useState} from 'react';
import {ArrowRight, ExternalLink} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {apiPost, type ApiError} from '../../lib/api';
import {useSubTab} from '../../lib/navigation';
import {adoptSavedSettings, useSettings, type SettingsView} from '../../lib/settings';
import {operationError} from '../../lib/system-format';
import {Action} from '../../ui/action';
import {SecretInput, Segmented} from '../../ui/form';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow, ToggleCard} from '../../ui/setting';
import {Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {CopyLine, SetupStep, SetupText, SetupWindow, setupStatus} from '../../ui/setup';
import {SubPanel, SubTabs} from '../../ui/page';
import {Unsaved, UnsavedDot} from './telegram';
import {PasswordSettings} from './password';
import {OffRecordSettings} from './off-record';
import {zoneName} from './general';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';

const offsiteKeys = [
  'NOCHEH_OFFSITE',
  'NOCHEH_OFFSITE_PROVIDER',
  'NOCHEH_OFFSITE_ENDPOINT',
  'NOCHEH_OFFSITE_BUCKET',
  'NOCHEH_OFFSITE_REGION',
  'NOCHEH_OFFSITE_ACCESS_KEY_ID',
  'NOCHEH_OFFSITE_SECRET_ACCESS_KEY',
  'NOCHEH_OFFSITE_PASSPHRASE',
  'NOCHEH_OFFSITE_KEEP',
];

export const privacyKeys = [
  'NOCHEH_GUARD_MODE',
  'NOCHEH_OFF_RECORD_TAGS',
  'NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS',
  'NOCHEH_HERMES_JOURNAL_RETENTION_DAYS',
  'NOCHEH_BACKUP_SCHEDULE',
  'NOCHEH_BACKUP_TIME',
  'NOCHEH_BACKUP_KEEP',
  ...offsiteKeys,
];

const keepPresets = ['3', '7', '14', '30'];

type Provider = 'cloudflare' | 'backblaze' | 'other';
type Connected = {
  status: 'connected';
  provider: Exclude<Provider, 'other'>;
  bucket: string;
  account?: string;
  lock_days?: number;
  setup_token_deleted?: boolean;
  settings: SettingsView;
  saved_on: string;
};
type ChooseAccount = {status: 'choose_account'; accounts: {id: string; name: string}[]};

// Cloudflare's token page, already filled in: R2 to make the bucket and its lock, and API tokens to make the
// bucket-only key. Nocheh deletes this setup token once it is done (ADR-0236).
const cloudflareTokenPage =
  'https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=' +
  encodeURIComponent(
    JSON.stringify([
      {key: 'workers_r2', type: 'edit'},
      {key: 'account_api_tokens', type: 'edit'},
    ]),
  ) +
  '&name=' +
  encodeURIComponent('nocheh-offsite-setup');
const cloudflareR2Page = 'https://dash.cloudflare.com/?to=/:account/r2/overview';
const cloudflareTokensPage = 'https://dash.cloudflare.com/?to=/:account/api-tokens';
const backblazeKeysPage = 'https://secure.backblaze.com/app_keys.htm';
const storageKeys = [
  'NOCHEH_OFFSITE_PROVIDER',
  'NOCHEH_OFFSITE_ENDPOINT',
  'NOCHEH_OFFSITE_BUCKET',
  'NOCHEH_OFFSITE_REGION',
  'NOCHEH_OFFSITE_ACCESS_KEY_ID',
  'NOCHEH_OFFSITE_SECRET_ACCESS_KEY',
];

function OutLink({href, children}: {href: string; children: React.ReactNode}) {
  return (
    <a className="link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** Opens System › Backups, where backups and off-site copies are sent, tested and listed. */
function SeeBackups() {
  return (
    <Button asChild size="sm" variant="ghost">
      <a href={href('system', {view: 'backups'})}>
        See backups
        <ArrowRight aria-hidden />
      </a>
    </Button>
  );
}

/** Off-site copies of finished backups, encrypted when there is a passphrase, in the owner's own storage (ADR-0229, ADR-0236). */
function OffsiteSettings() {
  const s = useSettings();
  const feedback = useFeedback();
  const on = s.value('NOCHEH_OFFSITE') === 's3';
  // Cloudflare and Backblaze are saved by Connect, so choosing one only changes what this card shows. Other S3 is
  // saved with Save, together with the fields typed for it.
  const [viewing, setViewing] = useState<Provider | null>(null);
  const provider = (
    s.changed('NOCHEH_OFFSITE_PROVIDER')
      ? s.value('NOCHEH_OFFSITE_PROVIDER')
      : (viewing ?? (s.saved('NOCHEH_OFFSITE_PROVIDER') || 'cloudflare'))
  ) as Provider;
  const configured = (key: string) => !!s.field(key)?.configured;
  const keep = s.value('NOCHEH_OFFSITE_KEEP') || '14';
  const customKeep = !keepPresets.includes(keep);
  // Storage counts as connected once Nocheh saved this provider with every storage setting.
  const connected =
    provider !== 'other' &&
    s.saved('NOCHEH_OFFSITE_PROVIDER') === provider &&
    ['NOCHEH_OFFSITE_ENDPOINT', 'NOCHEH_OFFSITE_BUCKET', 'NOCHEH_OFFSITE_ACCESS_KEY_ID'].every(key => !!s.saved(key)) &&
    configured('NOCHEH_OFFSITE_SECRET_ACCESS_KEY');
  const [token, setToken] = useState('');
  const [keyId, setKeyId] = useState('');
  const [key, setKey] = useState('');
  const [account, setAccount] = useState('');
  const [accounts, setAccounts] = useState<ChooseAccount['accounts'] | null>(null);
  const [askAccount, setAskAccount] = useState(false);
  const [busy, setBusy] = useState(false);
  // A Cloudflare connect that stops after the setup token was accepted leaves that token in place for another try.
  const [problem, setProblem] = useState<{text: string; tokenLeft: boolean} | null>(null);
  const [done, setDone] = useState<Connected | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const showForm = provider !== 'other' && !connected;

  const forgetAccount = () => {
    setAccount('');
    setAccounts(null);
    setAskAccount(false);
  };
  const pick = (value: Provider) => {
    // Leaving Other S3 drops what was typed for it; choosing it is the one storage edit Save writes.
    s.setMany(
      Object.fromEntries(
        storageKeys.map(key => [
          key,
          key === 'NOCHEH_OFFSITE_PROVIDER' && value === 'other' ? 'other' : s.field(key)?.secret ? '' : s.saved(key),
        ]),
      ),
    );
    setViewing(value === 'other' ? null : value);
    forgetAccount();
    setProblem(null);
    setDone(null);
  };
  const connect = async () => {
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const answer = await apiPost<Connected | ChooseAccount>(
        '/offsite/connect',
        provider === 'cloudflare' ? {provider, token, ...(account ? {account} : {})} : {provider, key_id: keyId, key},
      );
      if (answer.status === 'choose_account') {
        setAccounts(answer.accounts);
        setAccount(answer.accounts[0]?.id ?? '');
        return;
      }
      adoptSavedSettings(answer.settings, storageKeys, answer.saved_on);
      setDone(answer);
      setViewing(null);
      setToken('');
      setKey('');
      setKeyId('');
      forgetAccount();
      setSetupOpen(false);
      feedback.toast('Storage connected.');
    } catch (error) {
      const code = (error as ApiError).message;
      if (code === 'offsite_cloudflare_account_needed') setAskAccount(true);
      setProblem({
        text: operationError(code),
        tokenLeft:
          provider === 'cloudflare' &&
          code.startsWith('offsite_') &&
          ![
            'offsite_cloudflare_token_invalid',
            'offsite_cloudflare_token_refused',
            'offsite_cloudflare_account_needed',
          ].includes(code),
      });
    } finally {
      setBusy(false);
    }
  };
  const ready =
    provider === 'cloudflare'
      ? !!token.trim() && (!askAccount || /^[0-9a-f]{32}$/.test(account))
      : !!keyId.trim() && !!key.trim();

  const text = (
    key: string,
    title: string,
    description: string,
    placeholder: string,
    secret = false,
    more?: React.ReactNode,
  ) => (
    <SettingRow
      htmlFor={key}
      title={
        <>
          {title}
          <Unsaved show={s.changed(key)} />
        </>
      }
      description={description}
      more={more}
    >
      {secret ? (
        <SecretInput
          id={key}
          saved={configured(key)}
          placeholder={placeholder}
          value={s.value(key)}
          disabled={s.busy}
          // A secret is kept exactly as typed: trimming on every key would drop the spaces between words.
          onChange={e => s.set(key, e.target.value)}
        />
      ) : (
        <Input
          id={key}
          type="text"
          autoComplete="off"
          placeholder={placeholder}
          value={s.value(key)}
          disabled={s.busy}
          onChange={e => s.set(key, e.target.value.trim())}
        />
      )}
    </SettingRow>
  );
  const connectButton = (
    <Action busy={busy} disabled={!ready || s.busy || busy} onClick={() => void connect()}>
      Connect
    </Action>
  );
  const problemNotice = problem && (
    <Notice tone="bad">
      {problem.text}
      {problem.tokenLeft && (
        <>
          {' '}
          The setup token stays in Cloudflare so you can try again. Once you are done with it, delete
          “nocheh-offsite-setup” in <OutLink href={cloudflareTokensPage}>Cloudflare’s API tokens</OutLink>.
        </>
      )}
    </Notice>
  );
  const status = setupStatus({
    busy:
      busy &&
      (provider === 'cloudflare'
        ? 'Connecting… Nocheh is making the bucket and its key.'
        : 'Connecting… Nocheh is testing the key.'),
    problem,
    waiting:
      provider === 'cloudflare'
        ? accounts || askAccount
          ? 'Choose the account, then press Connect.'
          : token
            ? 'Token pasted. Press Connect.'
            : 'Waiting for the token…'
        : keyId && key
          ? 'Key pasted. Press Connect.'
          : 'Waiting for the key…',
  });
  const setupDialog =
    provider === 'cloudflare' ? (
      <SetupWindow
        open={setupOpen}
        onOpenChange={setSetupOpen}
        title="Connect Cloudflare R2"
        description="One setup token. Nocheh does the rest."
        status={status}
        busy={busy}
      >
        <SetupStep number={1} title="Open Cloudflare and create the token">
          <SetupText>
            The token page opens with the name nocheh-offsite-setup and the right permissions. Press Continue to
            summary, then Create Token, and copy it. First time with R2?{' '}
            <OutLink href={cloudflareR2Page}>Turn on R2</OutLink> first.
          </SetupText>
          <CopyLine value={cloudflareTokenPage} label="Link">
            <span className="font-semibold">dash.cloudflare.com</span>/api-tokens?name=nocheh-offsite-setup
          </CopyLine>
          <div>
            <Button variant="outline" size="sm" asChild>
              <a href={cloudflareTokenPage} target="_blank" rel="noreferrer">
                Open Cloudflare <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </Button>
          </div>
        </SetupStep>
        <SetupStep number={2} title="Paste the token" last>
          <SetupText>
            Nocheh makes the bucket and a key for that bucket only, tests it, then deletes the setup token. The token
            itself is never saved.
          </SetupText>
          <div className="flex gap-2">
            <Input
              id="offsite-cloudflare-token"
              aria-label="Setup token"
              type="password"
              autoComplete="off"
              placeholder="Setup token"
              value={token}
              disabled={s.busy || busy}
              onChange={e => {
                // Another token may reach other accounts.
                setToken(e.target.value.trim());
                forgetAccount();
              }}
            />
            {!accounts && !askAccount && connectButton}
          </div>
          {accounts && (
            <div className="grid gap-1.5">
              <label htmlFor="offsite-cloudflare-account" className="text-sm text-muted-foreground">
                This token reaches more than one account. Pick the one for the copies.
              </label>
              <div className="flex gap-2">
                <NativeSelect
                  id="offsite-cloudflare-account"
                  value={account}
                  disabled={busy}
                  onChange={e => setAccount(e.target.value)}
                >
                  {accounts.map(row => (
                    <NativeSelectOption key={row.id} value={row.id}>
                      {row.name || row.id}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {connectButton}
              </div>
            </div>
          )}
          {askAccount && !accounts && (
            <div className="grid gap-1.5">
              <label htmlFor="offsite-cloudflare-account-id" className="text-sm text-muted-foreground">
                Cloudflare didn’t say which account this token is for. Copy the Account ID from your Cloudflare account
                home.
              </label>
              <div className="flex gap-2">
                <Input
                  id="offsite-cloudflare-account-id"
                  autoComplete="off"
                  placeholder="32 letters and digits"
                  value={account}
                  disabled={busy}
                  onChange={e => setAccount(e.target.value.trim().toLowerCase())}
                />
                {connectButton}
              </div>
            </div>
          )}
          {problemNotice}
        </SetupStep>
      </SetupWindow>
    ) : provider === 'backblaze' ? (
      <SetupWindow
        open={setupOpen}
        onOpenChange={setSetupOpen}
        title="Connect Backblaze B2"
        description="One key for one bucket. Nocheh finds the rest."
        status={status}
        busy={busy}
      >
        <SetupStep number={1} title="Make a bucket and a key in Backblaze">
          <SetupText>
            Create a private bucket and set its Lifecycle Settings to Keep only the last version, so deleted copies free
            their space. Then create an application key with Read and Write access to that bucket only.
          </SetupText>
          <div>
            <Button variant="outline" size="sm" asChild>
              <a href={backblazeKeysPage} target="_blank" rel="noreferrer">
                Open Backblaze <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </Button>
          </div>
        </SetupStep>
        <SetupStep number={2} title="Paste the key" last>
          <SetupText>Nocheh finds the bucket and its address, and tests the key before saving it.</SetupText>
          <Input
            id="offsite-backblaze-key-id"
            aria-label="Key ID"
            autoComplete="off"
            placeholder="keyID"
            value={keyId}
            disabled={s.busy || busy}
            onChange={e => setKeyId(e.target.value.trim())}
          />
          <div className="flex gap-2">
            <Input
              aria-label="Application key"
              type="password"
              autoComplete="off"
              placeholder="applicationKey"
              value={key}
              disabled={s.busy || busy}
              onChange={e => setKey(e.target.value.trim())}
            />
            {connectButton}
          </div>
          {problemNotice}
        </SetupStep>
      </SetupWindow>
    ) : null;
  return (
    <ToggleCard
      id="offsite-enabled"
      title="Off-site copies"
      label="Off-site copies"
      badge={<Unsaved show={s.changed('NOCHEH_OFFSITE')} />}
      description="After each automatic backup, a copy goes to your own storage. With a passphrase, it is encrypted on this machine first."
      offText="Off: backups stay only on this machine."
      checked={on}
      disabled={s.busy}
      onChange={next => s.set('NOCHEH_OFFSITE', next ? 's3' : 'off')}
    >
      {setupDialog}
      <SettingRow
        title={
          <>
            Storage
            <Unsaved show={s.changed('NOCHEH_OFFSITE_PROVIDER')} />
          </>
        }
        description={
          provider === 'cloudflare'
            ? 'Cloudflare R2: free up to 10 GB. Nocheh sets it up from one token.'
            : provider === 'backblaze'
              ? 'Backblaze B2: free up to 10 GB. Nocheh reads the rest from one key.'
              : 'Any other S3-compatible storage. You fill in its address and keys.'
        }
      >
        <div className="flex sm:justify-end">
          <Segmented
            label="Storage"
            size="sm"
            value={provider}
            disabled={s.busy || busy}
            onChange={pick}
            options={[
              {value: 'cloudflare', label: 'Cloudflare'},
              {value: 'backblaze', label: 'Backblaze'},
              {value: 'other', label: 'Other S3'},
            ]}
          />
        </div>
      </SettingRow>
      {((problem && !setupOpen) || done) && (
        <div className="border-t px-4 py-4">
          {problem
            ? problemNotice
            : done && (
                <Notice tone="good" title={'Connected to bucket ' + done.bucket + '.'}>
                  {done.lock_days
                    ? `Each copy is locked for ${done.lock_days} days, so nobody can delete it early, not even with this machine’s key. `
                    : ''}
                  {done.setup_token_deleted === false && (
                    <>
                      Nocheh couldn’t delete the setup token. Delete “nocheh-offsite-setup” in{' '}
                      <OutLink href={cloudflareTokensPage}>Cloudflare’s API tokens</OutLink>.{' '}
                    </>
                  )}
                  {s.saved('NOCHEH_OFFSITE') === 's3'
                    ? 'New copies go there from now on.'
                    : 'Now choose a passphrase below if you want one, and save.'}
                </Notice>
              )}
        </div>
      )}
      {provider !== 'other' && connected && (
        <SettingRow
          title={provider === 'cloudflare' ? 'Cloudflare R2' : 'Backblaze B2'}
          description={
            `Connected. Copies go to bucket ${s.saved('NOCHEH_OFFSITE_BUCKET')}.` +
            (provider === 'cloudflare'
              ? ' Nocheh keeps a key for this bucket only, and each copy is locked for 7 days.'
              : '')
          }
        >
          <div className="flex sm:justify-end">
            <Button
              variant="outline"
              size="sm"
              disabled={s.busy}
              onClick={() => {
                forgetAccount();
                setProblem(null);
                setDone(null);
                // Connecting again happens in the setup window; the connected storage stays until that works.
                setSetupOpen(true);
              }}
            >
              Connect again
            </Button>
          </div>
        </SettingRow>
      )}
      {showForm && (
        <SettingRow
          title={provider === 'cloudflare' ? 'Cloudflare R2' : 'Backblaze B2'}
          description={
            provider === 'cloudflare'
              ? 'Not connected yet. Nocheh makes the bucket and its key from one setup token.'
              : 'Not connected yet. Nocheh reads the bucket and its address from one key.'
          }
        >
          <div className="flex sm:justify-end">
            <Button size="sm" disabled={s.busy} onClick={() => setSetupOpen(true)}>
              {provider === 'cloudflare' ? 'Connect Cloudflare' : 'Connect Backblaze'}
            </Button>
          </div>
        </SettingRow>
      )}
      {provider === 'other' && (
        <>
          {text(
            'NOCHEH_OFFSITE_ENDPOINT',
            'Storage address',
            'The https S3 address of your storage, such as https://s3.eu-central-1.example.com',
            'https://…',
          )}
          {text('NOCHEH_OFFSITE_BUCKET', 'Bucket', 'Make an empty bucket just for these copies.', 'nocheh-backups')}
          {text('NOCHEH_OFFSITE_REGION', 'Region', 'The region your storage names, or auto.', 'auto')}
          {text(
            'NOCHEH_OFFSITE_ACCESS_KEY_ID',
            'Access key ID',
            'From a key that can read and write this bucket only.',
            'Access key ID',
          )}
          {text(
            'NOCHEH_OFFSITE_SECRET_ACCESS_KEY',
            'Secret access key',
            'Kept on this machine and never shown again.',
            'Secret access key',
            true,
          )}
        </>
      )}
      {text(
        'NOCHEH_OFFSITE_PASSPHRASE',
        'Passphrase',
        'Optional. With one, copies are encrypted. Write it down away from this machine: without it, no encrypted copy can be opened, not even by us.',
        'Optional: a phrase you will not forget',
        true,
        <p>
          Any length, without quotes or backslashes; a longer one is harder to guess. Changing it applies to new copies
          only.
        </p>,
      )}
      {!configured('NOCHEH_OFFSITE_PASSPHRASE') && !s.value('NOCHEH_OFFSITE_PASSPHRASE') && (
        <div className="border-t px-4 py-4">
          <Notice tone="warn" title="Copies are not encrypted.">
            Without a passphrase, anyone who gets into this storage account can read your messages and files.
          </Notice>
        </div>
      )}
      <SettingRow
        htmlFor="NOCHEH_OFFSITE_KEEP"
        title={
          <>
            Keep
            <Unsaved show={s.changed('NOCHEH_OFFSITE_KEEP')} />
          </>
        }
        description="Older copies are deleted after each new one. Copies still locked by the storage stay until their lock ends."
      >
        <div className="flex gap-2 sm:justify-end">
          <NativeSelect
            id="NOCHEH_OFFSITE_KEEP"
            aria-label="Off-site copies to keep"
            value={customKeep ? 'custom' : keep}
            disabled={s.busy}
            onChange={e => s.set('NOCHEH_OFFSITE_KEEP', e.target.value === 'custom' ? '10' : e.target.value)}
          >
            <NativeSelectOption value="3">Last 3</NativeSelectOption>
            <NativeSelectOption value="7">Last 7</NativeSelectOption>
            <NativeSelectOption value="14">Last 14</NativeSelectOption>
            <NativeSelectOption value="30">Last 30</NativeSelectOption>
            <NativeSelectOption value="custom">Other…</NativeSelectOption>
          </NativeSelect>
          {customKeep && (
            <Input
              aria-label="Off-site copies to keep, number"
              className="w-20"
              inputMode="numeric"
              value={keep}
              disabled={s.busy}
              onChange={e => s.set('NOCHEH_OFFSITE_KEEP', e.target.value.replace(/\D/g, '').slice(0, 3))}
            />
          )}
        </div>
      </SettingRow>
    </ToggleCard>
  );
}

/** Daily automatic backups: on or off, the time they run at in the owner's time zone (ADR-0312), and how many to keep. */
function BackupSettings() {
  const s = useSettings();
  const on = (s.value('NOCHEH_BACKUP_SCHEDULE') || 'daily') === 'daily';
  const zone = useResource<{time_zone: string}>('/tasks/settings').data?.time_zone;
  const keep = s.value('NOCHEH_BACKUP_KEEP') || '7';
  const customKeep = !keepPresets.includes(keep);
  const changed = (...keys: string[]) => keys.some(key => s.changed(key));
  return (
    <ToggleCard
      id="backup-enabled"
      title="Automatic backups"
      label="Automatic backups"
      badge={<Unsaved show={changed('NOCHEH_BACKUP_SCHEDULE')} />}
      description="A full backup on this machine every day. Saving new messages pauses for a moment while it runs."
      offText={`Off: backups run only when you start them. The newest ${keep} made from the command line are kept.`}
      checked={on}
      disabled={s.busy}
      onChange={next => s.set('NOCHEH_BACKUP_SCHEDULE', next ? 'daily' : 'off')}
    >
      <SettingRow
        htmlFor="NOCHEH_BACKUP_TIME"
        title={
          <>
            Time
            <Unsaved show={changed('NOCHEH_BACKUP_TIME')} />
          </>
        }
        description={
          <>
            Pick a quiet hour in your time zone{zone ? ` (${zoneName(zone)})` : ''}, set in{' '}
            <a className="underline" href={href('settings', {view: 'general'})}>
              Settings › General
            </a>
            . If the machine is off then, the backup runs when it is back.
          </>
        }
      >
        <div className="flex flex-wrap gap-2 sm:justify-end">
          <Input
            id="NOCHEH_BACKUP_TIME"
            type="time"
            className="w-28"
            value={s.value('NOCHEH_BACKUP_TIME') || '04:00'}
            disabled={s.busy}
            onChange={e => e.target.value && s.set('NOCHEH_BACKUP_TIME', e.target.value.slice(0, 5))}
          />
        </div>
      </SettingRow>
      <SettingRow
        htmlFor="NOCHEH_BACKUP_KEEP"
        title={
          <>
            Keep
            <Unsaved show={changed('NOCHEH_BACKUP_KEEP')} />
          </>
        }
        description="Older automatic backups are deleted, and so are older command-line ones, such as those before an update. Backups from Back up now are never deleted."
      >
        <div className="flex gap-2 sm:justify-end">
          <NativeSelect
            id="NOCHEH_BACKUP_KEEP"
            aria-label="Automatic backups to keep"
            value={customKeep ? 'custom' : keep}
            disabled={s.busy}
            onChange={e => s.set('NOCHEH_BACKUP_KEEP', e.target.value === 'custom' ? '10' : e.target.value)}
          >
            <NativeSelectOption value="3">Last 3</NativeSelectOption>
            <NativeSelectOption value="7">Last 7</NativeSelectOption>
            <NativeSelectOption value="14">Last 14</NativeSelectOption>
            <NativeSelectOption value="30">Last 30</NativeSelectOption>
            <NativeSelectOption value="custom">Other…</NativeSelectOption>
          </NativeSelect>
          {customKeep && (
            <Input
              aria-label="Automatic backups to keep, number"
              className="w-20"
              inputMode="numeric"
              value={keep}
              disabled={s.busy}
              onChange={e => s.set('NOCHEH_BACKUP_KEEP', e.target.value.replace(/\D/g, '').slice(0, 3))}
            />
          )}
        </div>
      </SettingRow>
    </ToggleCard>
  );
}

const presets = ['0', '14', '30', '90', '180', '365'];

/** Days to keep something; 0 keeps it forever. */
function Retention({setting, label}: {setting: string; label: string}) {
  const s = useSettings();
  const value = s.value(setting) || '0';
  const custom = !presets.includes(value);
  return (
    <div className="flex gap-2">
      <NativeSelect
        id={setting}
        aria-label={label}
        value={custom ? 'custom' : value}
        disabled={s.busy}
        onChange={e => s.set(setting, e.target.value === 'custom' ? '60' : e.target.value)}
      >
        <NativeSelectOption value="0">Forever</NativeSelectOption>
        <NativeSelectOption value="14">2 weeks</NativeSelectOption>
        <NativeSelectOption value="30">30 days</NativeSelectOption>
        <NativeSelectOption value="90">90 days</NativeSelectOption>
        <NativeSelectOption value="180">6 months</NativeSelectOption>
        <NativeSelectOption value="365">1 year</NativeSelectOption>
        <NativeSelectOption value="custom">Other…</NativeSelectOption>
      </NativeSelect>
      {custom && (
        <Input
          aria-label={label + ' in days'}
          className="w-24"
          inputMode="numeric"
          value={value}
          disabled={s.busy}
          onChange={e => s.set(setting, e.target.value.replace(/\D/g, '').slice(0, 4))}
        />
      )}
    </div>
  );
}

const subTabs = ['password', 'records', 'offsite'] as const;
const subTabNames = {password: 'Password and secrets', records: 'Records and backups', offsite: 'Off-site copies'};
const passwordKeys = ['NOCHEH_GUARD_MODE', 'NOCHEH_OFF_RECORD_TAGS'];
/** The settings on each sub-tab, so a sub-tab can show that it holds an unsaved edit. */
const subTabKeys: Record<(typeof subTabs)[number], string[]> = {
  password: passwordKeys,
  records: privacyKeys.filter(key => !passwordKeys.includes(key) && !offsiteKeys.includes(key)),
  offsite: offsiteKeys,
};

export function PrivacySettings() {
  const s = useSettings();
  const has = (key: string) => !!s.field(key);
  const offsite = has('NOCHEH_OFFSITE');
  const [open, setTab] = useSubTab(subTabs);
  const tab = open === 'offsite' && !offsite ? 'password' : open;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SubTabs
          label="Privacy and data settings"
          value={tab}
          onChange={setTab}
          tabs={subTabs
            .filter(id => id !== 'offsite' || offsite)
            .map(id => ({
              id,
              label: (
                <>
                  {subTabNames[id]}
                  <UnsavedDot show={subTabKeys[id].some(key => s.changed(key))} />
                </>
              ),
            }))}
        />
        {tab !== 'password' && <SeeBackups />}
      </div>
      <SubPanel id="password" current={tab}>
        <PasswordSettings />
        <Section>
          <SectionHeader title="Secret check" description="Protects passwords and keys that appear in your messages." />
          <div className="border-t">
            <SettingRow
              title={
                <>
                  Hide secrets from the assistant
                  <Unsaved show={s.changed('NOCHEH_GUARD_MODE')} />
                </>
              }
              description={
                s.value('NOCHEH_GUARD_MODE') === 'off'
                  ? 'Off: the assistant and memory use your original messages.'
                  : 'On: the assistant and memory use a copy with secrets removed. Originals are always kept unchanged.'
              }
            >
              <div className="flex sm:justify-end">
                <Segmented
                  label="Hide secrets from the assistant"
                  value={s.value('NOCHEH_GUARD_MODE') === 'off' ? 'off' : 'on'}
                  disabled={s.busy}
                  onChange={value => s.set('NOCHEH_GUARD_MODE', value)}
                  options={[
                    {value: 'on', label: 'On', tone: 'good'},
                    {value: 'off', label: 'Off'},
                  ]}
                />
              </div>
            </SettingRow>
          </div>
        </Section>
        {has('NOCHEH_OFF_RECORD_TAGS') && <OffRecordSettings />}
      </SubPanel>
      <SubPanel id="records" current={tab}>
        <Section>
          <SectionHeader
            title="How long to keep records"
            description="Your messages and files are always kept. These are only Nocheh’s own work records."
          />
          <div className="border-t">
            {has('NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS') && (
              <SettingRow
                htmlFor="NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS"
                title={
                  <>
                    Work history
                    <Unsaved show={s.changed('NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS')} />
                  </>
                }
                description="Background work runs and reply timings. Receipts are never deleted."
              >
                <Retention setting="NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS" label="Keep work history" />
              </SettingRow>
            )}
            {has('NOCHEH_HERMES_JOURNAL_RETENTION_DAYS') && (
              <SettingRow
                htmlFor="NOCHEH_HERMES_JOURNAL_RETENTION_DAYS"
                title={
                  <>
                    Delivery logs
                    <Unsaved show={s.changed('NOCHEH_HERMES_JOURNAL_RETENTION_DAYS')} />
                  </>
                }
                description="Logs of replies the assistant finished sending, and the records of everything sent to chat apps. Unfinished replies are never deleted."
              >
                <Retention setting="NOCHEH_HERMES_JOURNAL_RETENTION_DAYS" label="Keep delivery logs" />
              </SettingRow>
            )}
          </div>
        </Section>
        {has('NOCHEH_BACKUP_SCHEDULE') && <BackupSettings />}
      </SubPanel>
      {offsite && (
        <SubPanel id="offsite" current={tab}>
          <OffsiteSettings />
        </SubPanel>
      )}
    </>
  );
}
