import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {useSubTab} from '../../lib/navigation';
import {useResource} from '../../lib/resource';
import {useSettings} from '../../lib/settings';
import {href} from '../../lib/routes';
import {LinkButton} from '../../ui/action';
import {SecretInput, Segmented} from '../../ui/form';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow, ToggleCard} from '../../ui/setting';
import {Facts} from '../../ui/stat';
import {Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {SubPanel, SubTabs} from '../../ui/page';
import {FindIdButton, FoundPeople, useFindTelegramId} from './telegram-id';

/** The two pages the mini app's address serves: the owner's at `/` and the members' at `/m/` (ADR-0265); null for an
 * empty or unreadable address. */
export function miniAppAddresses(value: string): {owner: string; members: string} | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const base = url.origin + url.pathname.replace(/\/+$/, '');
    return {owner: base + '/', members: base + '/m/'};
  } catch {
    return null;
  }
}

export const telegramKeys = [
  'TELEGRAM_ENABLED',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_OWNER_ID',
  'TELEGRAM_GROUP_REPLIES',
  'TELEGRAM_BOT_NAMES',
  'TELEGRAM_TOPIC_MEMORY',
  'TELEGRAM_TYPING',
  'TELEGRAM_REACTIONS',
  'TELEGRAM_PROBLEM_NOTICES',
  'NOCHEH_QUIET_HOURS',
  'NOCHEH_DASHBOARD_URL',
  'NOCHEH_MINI_APP_URL',
  'CLOUDFLARE_TUNNEL_TOKEN',
  'NOCHEH_DASHBOARD_OUTSIDE_URL',
  'NOCHEH_ACCESS_TEAM',
  'NOCHEH_ACCESS_AUD',
];

/** The settings on each sub-tab, so a sub-tab can show that it holds an unsaved edit. */
const subTabs = ['connection', 'activity', 'groups', 'miniapp'] as const;
const subTabKeys: Record<(typeof subTabs)[number], string[]> = {
  connection: ['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_OWNER_ID'],
  activity: [
    'TELEGRAM_TYPING',
    'TELEGRAM_REACTIONS',
    'TELEGRAM_PROBLEM_NOTICES',
    'NOCHEH_QUIET_HOURS',
    'NOCHEH_DASHBOARD_URL',
  ],
  groups: ['TELEGRAM_GROUP_REPLIES', 'TELEGRAM_BOT_NAMES', 'TELEGRAM_TOPIC_MEMORY'],
  miniapp: [
    'NOCHEH_MINI_APP_URL',
    'CLOUDFLARE_TUNNEL_TOKEN',
    'NOCHEH_DASHBOARD_OUTSIDE_URL',
    'NOCHEH_ACCESS_TEAM',
    'NOCHEH_ACCESS_AUD',
  ],
};
const subTabNames = {
  connection: 'Connection',
  activity: 'Activity and notices',
  groups: 'In groups',
  miniapp: 'Mini app',
};

const changeOwner = './bin/nocheh config set TELEGRAM_OWNER_ID <id>';

/** Marks a control whose value differs from the saved one. */
export function Unsaved({show}: {show: boolean}) {
  return show ? (
    <StatusBadge tone="warn" className="ml-2 align-middle">
      Not saved
    </StatusBadge>
  ) : null;
}

/** The dot on a tab or sub-tab that holds an unsaved setting. */
export function UnsavedDot({show}: {show: boolean}) {
  return show ? <span aria-label="(unsaved)" className="size-1.5 rounded-full bg-warning" /> : null;
}

/** @BotFather, where a bot's token and its Group Privacy are set, opened in Telegram. */
function BotFather() {
  return (
    <a href="https://t.me/BotFather" target="_blank" rel="noreferrer" className="link">
      @BotFather
    </a>
  );
}

export function TelegramSettings() {
  const s = useSettings();
  const identities = useResource<any>('/telegram/identities');
  const owner = s.value('TELEGRAM_OWNER_ID');
  // Set here the first time; once saved it changes only from the command line (ADR-0244).
  const ownerFixed = !!s.saved('TELEGRAM_OWNER_ID');
  const known = (identities.data?.groups ?? []).flatMap((g: any) => g.users ?? []).find((u: any) => u.id === owner);
  const enabled = s.value('TELEGRAM_ENABLED') === 'true';
  const token = s.field('TELEGRAM_BOT_TOKEN');
  // Which bot the saved token belongs to, once Nocheh's Telegram service has asked Telegram.
  const monitoring = useResource<any>('/monitoring');
  const bot: string | undefined = monitoring.data?.runtime?.status?.telegram_details?.bot_username;
  // Telegram's own answer for the connected bot: false while Group Privacy is on in BotFather.
  const groupPrivacy =
    monitoring.data?.runtime?.status?.telegram_details?.can_read_all_group_messages === false &&
    !s.changed('TELEGRAM_BOT_TOKEN');
  const finder = useFindTelegramId();
  // Finding the ID reads the bot's messages, which only the saved token and Telegram turned off allow.
  const savedOn = s.saved('TELEGRAM_ENABLED') === 'true';
  const findable = !!token?.configured && !s.changed('TELEGRAM_BOT_TOKEN');
  const tunnel = s.field('CLOUDFLARE_TUNNEL_TOKEN');
  const miniApp = s.value('NOCHEH_MINI_APP_URL');
  const addresses = miniAppAddresses(miniApp);
  const [tab, setTab] = useSubTab(subTabs);
  return (
    <>
      <SubTabs
        label="Telegram settings"
        value={tab}
        onChange={setTab}
        tabs={subTabs.map(id => ({
          id,
          label: (
            <>
              {subTabNames[id]}
              <UnsavedDot show={subTabKeys[id].some(key => s.changed(key))} />
            </>
          ),
        }))}
      />
      {!enabled && (
        <Notice tone="warn" title="Telegram is off">
          Nocheh doesn’t receive or answer Telegram messages until you turn it on and save.
        </Notice>
      )}
      <SubPanel id="connection" current={tab}>
        {groupPrivacy && (
          <Notice tone="warn" title="Group Privacy is on">
            Telegram sends your bot only a few of the messages in groups, so Nocheh can’t read or learn the rest. In{' '}
            <BotFather />, open /mybots › your bot › Bot Settings › Group Privacy and choose Turn off. Then remove the
            bot from each group and add it back yourself: a group sees the change only when the bot joins it again. A
            group where the bot is an admin already gets every message. This note goes away within 10 minutes.
          </Notice>
        )}
        <ToggleCard
          id="telegram-enabled"
          title="Telegram"
          label="Telegram"
          badge={<Unsaved show={s.changed('TELEGRAM_ENABLED')} />}
          description="Nocheh receives and answers messages through your bot."
          checked={enabled}
          disabled={s.busy}
          onChange={on => s.set('TELEGRAM_ENABLED', on ? 'true' : 'false')}
          // The bot token and Find my ID are set up while Telegram is off, so they stay in view.
          open
        >
          <SettingRow
            title={
              <>
                Bot token
                <Unsaved show={s.changed('TELEGRAM_BOT_TOKEN')} />
              </>
            }
            description={
              token?.configured ? (
                <>
                  <Facts rows={[['Bot', bot && !s.changed('TELEGRAM_BOT_TOKEN') ? '@' + bot : '']]} />
                  <span className={bot ? 'mt-1.5 block' : undefined}>
                    A token is saved. Paste a new one only to replace it.
                  </span>
                </>
              ) : (
                <>
                  From <BotFather /> in Telegram. There, also turn off Group Privacy (Bot Settings › Group Privacy), so
                  the bot reads every group message.
                </>
              )
            }
            htmlFor="telegram-token"
          >
            <SecretInput
              id="telegram-token"
              value={s.value('TELEGRAM_BOT_TOKEN')}
              saved={token?.configured}
              placeholder="Paste the bot token"
              disabled={s.busy}
              onChange={e => s.set('TELEGRAM_BOT_TOKEN', e.target.value.trim())}
            />
          </SettingRow>
          <SettingRow
            title={
              <>
                Your Telegram user ID
                <Unsaved show={s.changed('TELEGRAM_OWNER_ID')} />
              </>
            }
            description={
              ownerFixed ? (
                <>
                  {known ? `This is ${known.name}${known.username ? ' (' + known.username + ')' : ''}. ` : ''}Only you
                  can manage Nocheh. To change it, run <code className="text-xs">{changeOwner}</code> on the computer
                  that runs Nocheh.
                </>
              ) : known ? (
                `This is ${known.name}${known.username ? ' (' + known.username + ')' : ''}. Only you can manage Nocheh.`
              ) : savedOn ? (
                'The number for your own Telegram account. To look it up here, turn Telegram off and save. Only you can manage Nocheh.'
              ) : findable ? (
                'The number for your own Telegram account. Send your bot any message in Telegram, then press Find my ID. Only you can manage Nocheh.'
              ) : (
                'The number for your own Telegram account. Save the bot token first, then you can find it here. Only you can manage Nocheh.'
              )
            }
            htmlFor="telegram-owner"
          >
            <div className="flex gap-2">
              <Input
                id="telegram-owner"
                inputMode="numeric"
                value={owner}
                placeholder="123456789"
                disabled={s.busy}
                readOnly={ownerFixed}
                onChange={e => s.set('TELEGRAM_OWNER_ID', e.target.value.trim())}
              />
              {!savedOn && !ownerFixed && (
                <FindIdButton disabled={s.busy || !findable} busy={finder.busy} onClick={() => void finder.find()} />
              )}
            </div>
          </SettingRow>
          {!savedOn && !ownerFixed && (
            <FoundPeople
              found={finder.found}
              problem={finder.problem}
              current={owner}
              saved={s.saved('TELEGRAM_OWNER_ID')}
              telegramOn={enabled}
              disabled={s.busy}
              onUse={id => s.set('TELEGRAM_OWNER_ID', id)}
            />
          )}
        </ToggleCard>
      </SubPanel>
      <SubPanel id="activity" current={tab}>
        <Section>
          <SectionHeader
            title="Activity and notices"
            description="What Nocheh shows while it works, and what it tells you when something fails."
          />
          <div className="border-t">
            <SettingRow
              title={
                <>
                  Show typing while working
                  <Unsaved show={s.changed('TELEGRAM_TYPING')} />
                </>
              }
              description="Shows “typing…” in the chat or topic while Nocheh works on a reply. In a private chat, once a tool starts, a short line says what Nocheh is doing, with a Stop button, until the answer replaces it."
              htmlFor="telegram-typing"
            >
              <div className="flex sm:justify-end">
                <Switch
                  id="telegram-typing"
                  aria-label="Show typing while working"
                  checked={s.value('TELEGRAM_TYPING') !== 'false'}
                  disabled={s.busy}
                  onCheckedChange={on => s.set('TELEGRAM_TYPING', on ? 'true' : 'false')}
                />
              </div>
            </SettingRow>
            <SettingRow
              title={
                <>
                  React while working
                  <Unsaved show={s.changed('TELEGRAM_REACTIONS')} />
                </>
              }
              description="Puts 👀 on the message Nocheh is working on, then 👍 when it answered or 👎 when it failed."
              htmlFor="telegram-reactions"
            >
              <div className="flex sm:justify-end">
                <Switch
                  id="telegram-reactions"
                  aria-label="React while working"
                  checked={s.value('TELEGRAM_REACTIONS') !== 'false'}
                  disabled={s.busy}
                  onCheckedChange={on => s.set('TELEGRAM_REACTIONS', on ? 'true' : 'false')}
                />
              </div>
            </SettingRow>
            <SettingRow
              title={
                <>
                  Tell me about problems
                  <Unsaved show={s.changed('TELEGRAM_PROBLEM_NOTICES')} />
                </>
              }
              description="Off by default. When on, your private chat also gets a message about each new failure or problem, such as failed work or a model that refused. The same problem repeats at most once an hour, and only when it gets worse. Either way, System › Health lists every problem and System in the menu shows their count."
              htmlFor="telegram-problem-notices"
            >
              <div className="flex sm:justify-end">
                <Switch
                  id="telegram-problem-notices"
                  aria-label="Tell me about problems"
                  checked={s.value('TELEGRAM_PROBLEM_NOTICES') === 'true'}
                  disabled={s.busy}
                  onCheckedChange={on => s.set('TELEGRAM_PROBLEM_NOTICES', on ? 'true' : 'false')}
                />
              </div>
            </SettingRow>
            <QuietHoursRow />
            <SettingRow
              title={
                <>
                  Dashboard address
                  <Unsaved show={s.changed('NOCHEH_DASHBOARD_URL')} />
                </>
              }
              description="Where Open under a problem notice and review links go when the mini app is off. Leave empty for this computer’s own address, which opens only on this computer."
              htmlFor="dashboard-url"
            >
              <Input
                id="dashboard-url"
                inputMode="url"
                value={s.value('NOCHEH_DASHBOARD_URL')}
                placeholder="https://nocheh.example.com"
                disabled={s.busy}
                onChange={e => s.set('NOCHEH_DASHBOARD_URL', e.target.value.trim())}
              />
            </SettingRow>
          </div>
        </Section>
      </SubPanel>

      <SubPanel id="groups" current={tab}>
        <Section>
          <SectionHeader
            title="In groups"
            description={
              <>
                Add Nocheh to a group yourself in Telegram, and it is on there at once. If someone else adds it, it
                leaves. Turn it on or off in a group in{' '}
                <a className="link" href={href('chats')}>
                  Chats
                </a>
                , and choose who may talk to it there on the{' '}
                <a className="link" href={href('members')}>
                  Members
                </a>{' '}
                page.
              </>
            }
          />
          <div className="border-t">
            <SettingRow
              title={
                <>
                  When Nocheh answers
                  <Unsaved show={s.changed('TELEGRAM_GROUP_REPLIES')} />
                </>
              }
              description={
                s.value('TELEGRAM_GROUP_REPLIES') === 'all'
                  ? 'It may answer any message from you or a member who can talk there.'
                  : 'Only when someone replies to it, mentions it, or starts a message with one of its names. Every message is still kept.'
              }
            >
              <div className="flex sm:justify-end">
                <Segmented
                  label="When Nocheh answers in groups"
                  value={s.value('TELEGRAM_GROUP_REPLIES') === 'all' ? 'all' : 'addressed'}
                  disabled={s.busy}
                  onChange={value => s.set('TELEGRAM_GROUP_REPLIES', value)}
                  options={[
                    {value: 'addressed', label: 'When called'},
                    {value: 'all', label: 'Every message'},
                  ]}
                />
              </div>
            </SettingRow>
            <SettingRow
              title={
                <>
                  Names that call Nocheh
                  <Unsaved show={s.changed('TELEGRAM_BOT_NAMES')} />
                </>
              }
              description="Separate names with commas. Its Telegram name and @username always work too."
              htmlFor="telegram-names"
            >
              <Input
                id="telegram-names"
                value={s.value('TELEGRAM_BOT_NAMES')}
                placeholder="Nocheh, نوچه"
                disabled={s.busy}
                onChange={e => s.set('TELEGRAM_BOT_NAMES', e.target.value)}
              />
            </SettingRow>
            <SettingRow
              title={
                <>
                  Topic memory
                  <Unsaved show={s.changed('TELEGRAM_TOPIC_MEMORY')} />
                </>
              }
              description={
                s.value('TELEGRAM_TOPIC_MEMORY') === 'topic'
                  ? 'Each topic of a group recalls only its own messages. Assistant notes are shared across the group.'
                  : 'All topics of a group share one memory.'
              }
            >
              <div className="flex sm:justify-end">
                <Segmented
                  label="Topic memory"
                  value={s.value('TELEGRAM_TOPIC_MEMORY') === 'topic' ? 'topic' : 'group'}
                  disabled={s.busy}
                  onChange={value => s.set('TELEGRAM_TOPIC_MEMORY', value)}
                  options={[
                    {value: 'group', label: 'Whole group'},
                    {value: 'topic', label: 'Each topic'},
                  ]}
                />
              </div>
            </SettingRow>
          </div>
        </Section>
      </SubPanel>

      <SubPanel id="miniapp" current={tab}>
        <Section>
          <SectionHeader
            title="Mini app"
            description="Home, Inbox and Tasks on your phone, from the button next to the message box in your private chat with Nocheh. Only your Telegram account can open it, with your Nocheh password; Settings and System stay here. Your members get their own small app at its own address."
          />
          <div className="border-t">
            <SettingRow
              title={
                <>
                  Address
                  <Unsaved show={s.changed('NOCHEH_MINI_APP_URL')} />
                </>
              }
              description={
                miniApp
                  ? 'The public address your Cloudflare tunnel sends to the mini app.'
                  : 'Leave empty to keep the mini app off, for you and your members.'
              }
              htmlFor="mini-app-url"
            >
              <Input
                id="mini-app-url"
                inputMode="url"
                value={miniApp}
                placeholder="https://nocheh.example.com"
                disabled={s.busy}
                onChange={e => s.set('NOCHEH_MINI_APP_URL', e.target.value.trim())}
              />
            </SettingRow>
            {addresses && (
              <SettingRow
                title="Addresses"
                description="Every private chat with Nocheh gets the menu button. Only active members can open the app. Others see a closed page."
              >
                <dl
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm"
                  aria-label="Mini app addresses"
                >
                  <dt className="text-muted-foreground">Yours</dt>
                  <dd className="truncate font-mono" dir="ltr">
                    {addresses.owner}
                  </dd>
                  <dt className="text-muted-foreground">Members’ app</dt>
                  <dd className="truncate font-mono" dir="ltr">
                    {addresses.members}
                  </dd>
                </dl>
              </SettingRow>
            )}
            {addresses && (
              <SettingRow
                title="“Open board” button in groups"
                description="A group’s pinned task list has a button that opens the project’s board on the phone. Telegram opens it only when the bot has a main Mini App. Set it once, and every pinned task list gets the button within 10 minutes."
              >
                <p className="text-sm text-muted-foreground">
                  In <BotFather />, open your bot, then Mini Apps › Main App, turn it on, and give it the Members’ app
                  address above. BotFather’s chat menus name it Bot Settings › Configure Mini App › Enable Mini App. You
                  are passed on to your own page when you press the button, and with your own address there, members are
                  passed on to theirs.
                </p>
              </SettingRow>
            )}
            <SettingRow
              title={
                <>
                  Tunnel token
                  <Unsaved show={s.changed('CLOUDFLARE_TUNNEL_TOKEN')} />
                </>
              }
              description={
                tunnel?.configured
                  ? 'A token is saved. Paste a new one only to replace it.'
                  : 'From Cloudflare Zero Trust, Networks, Tunnels, for the tunnel that points to the mini app.'
              }
              htmlFor="mini-app-tunnel"
            >
              <SecretInput
                id="mini-app-tunnel"
                value={s.value('CLOUDFLARE_TUNNEL_TOKEN')}
                saved={tunnel?.configured}
                placeholder="Paste the tunnel token"
                disabled={s.busy}
                onChange={e => s.set('CLOUDFLARE_TUNNEL_TOKEN', e.target.value.trim())}
              />
            </SettingRow>
            <SettingRow
              title="Password"
              description="Each phone signs in once with your Nocheh password, the same one as this dashboard."
            >
              <div className="flex sm:justify-end">
                <LinkButton href={href('settings', {view: 'privacy'})}>Change in Privacy & data</LinkButton>
              </div>
            </SettingRow>
          </div>
        </Section>
        <OutsideDashboard />
      </SubPanel>
    </>
  );
}

/** The dashboard from any browser (ADR-0334): its own address on the mini app's tunnel, behind Cloudflare Access. */
function OutsideDashboard() {
  const s = useSettings();
  const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
  const target = `http://nocheh-dashboard:${(local && location.port) || '8783'}`;
  const row = (key: string, title: string, description: string, id: string, placeholder: string) => (
    <SettingRow
      title={
        <>
          {title}
          <Unsaved show={s.changed(key)} />
        </>
      }
      description={description}
      htmlFor={id}
    >
      <Input
        id={id}
        dir="ltr"
        value={s.value(key)}
        placeholder={placeholder}
        disabled={s.busy}
        onChange={e => s.set(key, e.target.value.trim())}
      />
    </SettingRow>
  );
  return (
    <Section>
      <SectionHeader
        title="Dashboard from anywhere"
        description="Open this dashboard at your own address, at home or outside. Cloudflare Access asks for a code sent to your email before anyone reaches the Nocheh password. Leave empty to keep the dashboard on this computer only."
      />
      <div className="border-t">
        {row(
          'NOCHEH_DASHBOARD_OUTSIDE_URL',
          'Address',
          `A second public hostname on the mini app’s tunnel, with the service ${target}. It needs its own address, apart from the mini app.`,
          'outside-url',
          'https://dashboard.example.com',
        )}
        {row(
          'NOCHEH_ACCESS_TEAM',
          'Access team name',
          'From Cloudflare Zero Trust › Settings: the name before .cloudflareaccess.com.',
          'access-team',
          'your-team',
        )}
        {row(
          'NOCHEH_ACCESS_AUD',
          'Access audience tag',
          'From Zero Trust › Access › Applications: the self-hosted app for this address, Application Audience (AUD) Tag. Allow only your own email in its policy.',
          'access-aud',
          '64 letters and digits',
        )}
      </div>
    </Section>
  );
}

/** Quiet hours (ADR-0297): messages Nocheh starts on its own arrive without sound in these hours. */
function QuietHoursRow() {
  const s = useSettings();
  const value = s.value('NOCHEH_QUIET_HOURS');
  const [start, end] = /^\d\d:\d\d-\d\d:\d\d$/.test(value) ? value.split('-') : ['23:00', '07:00'];
  const on = value !== '';
  const set = (from: string, to: string) => s.set('NOCHEH_QUIET_HOURS', `${from}-${to}`);
  return (
    <SettingRow
      title={
        <>
          Quiet hours
          <Unsaved show={s.changed('NOCHEH_QUIET_HOURS')} />
        </>
      }
      description="Off by default. When on, notices, cards and job reports that Nocheh starts on its own arrive without sound in these hours, in each person's own time zone. Reminders and schedules set for that time still ring. Groups are not affected."
      htmlFor="quiet-hours"
    >
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {on && (
          <>
            <Input
              id="quiet-hours-start"
              type="time"
              aria-label="Quiet hours start"
              className="w-[7.85rem] px-2 sm:w-28 sm:px-3"
              value={start}
              disabled={s.busy}
              onChange={e => e.target.value && set(e.target.value, end!)}
            />
            <span className="text-sm text-muted-foreground">to</span>
            <Input
              id="quiet-hours-end"
              type="time"
              aria-label="Quiet hours end"
              className="w-[7.85rem] px-2 sm:w-28 sm:px-3"
              value={end}
              disabled={s.busy}
              onChange={e => e.target.value && set(start!, e.target.value)}
            />
          </>
        )}
        <Switch
          id="quiet-hours"
          aria-label="Quiet hours"
          checked={on}
          disabled={s.busy}
          onCheckedChange={next => s.set('NOCHEH_QUIET_HOURS', next ? '23:00-07:00' : '')}
        />
      </div>
    </SettingRow>
  );
}
