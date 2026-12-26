/** Settings › Assistant: how much Nocheh may do without asking, its role and skills for your private chat and for groups, the tools every chat may use, limits for each chat and for background jobs, the sealed box for jobs, and its built-in instructions. */
import {useState} from 'react';
import {RotateCcw} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {apiPost, type ApiError} from '../../lib/api';
import {useDraftSource} from '../../lib/drafts';
import {refreshResources, useResource} from '../../lib/resource';
import {useChatDirectory} from '../../lib/chat-directory';
import {chatName, unknownChat} from '../../lib/chats-model';
import {ChoiceCards} from '../../ui/choice';
import {FormField} from '../../ui/form';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows} from '../../ui/states';
import {RoleAndSkills} from '../chats/role-skills';
import {ToolSwitches} from '../chats/tools';
import {BuiltInInstructions} from './instructions';
import {BackgroundJobLimits} from '../system/jobs';
import {useSubTab} from '../../lib/navigation';
import {SubPanel, SubTabs} from '../../ui/page';

/** The one thing in a group that skips the card, whichever is chosen: a group's web pages and outside tools (step 3), unless
 *  they could carry data (ADR-0291). */
const groupTools =
  'In a group, web pages and outside tools run without a card when you ask, or a member with “Web pages and outside tools” on asks, unless the model built an address or input that could carry data; commands still wait, and Notion is never used in a group.';

const freedom = [
  {
    value: 'approval_required',
    title: 'Ask me first',
    text:
      'Every message Nocheh sends for you and every other tool it runs waits for your yes in the Inbox or your private chat. ' +
      groupTools,
  },
  {
    value: 'owner_requests_execute',
    title: 'Do what I ask',
    text:
      'When you ask in your private chat, it acts without a separate yes: commands run, and it opens links you send, links on pages it opened for you and a site you name. A command still asks first when something you did not type yourself reached the conversation, such as a forward, a file, a voice note, a quoted reply, a web page or a search of your chats. A web address it builds itself, such as a search with your words in it, asks once, with a button to always allow that site; another server’s tool asks once, with a button to always allow that tool. Messages to groups always show you a card first. Other requests from groups, schedules and background work still wait. ' +
      groupTools,
  },
];

const names: Record<string, [string, string]> = {
  'agent.reasoning_effort': ['Thinking effort', 'More effort can give better answers but takes longer.'],
  'agent.max_iterations': ['Steps per answer', 'Most tool and thinking steps in one answer.'],
  'agent.run_budget_seconds': ['Time per answer (seconds)', 'Longest time one answer may take.'],
  'memory.memory_char_limit': ['Notes size (characters)', 'Room for the assistant’s general notes.'],
  'memory.user_char_limit': ['Profile size (characters)', 'Room for what it notes about you.'],
  'nocheh.carry_messages': [
    'Messages carried into a new day',
    'Each chat starts a fresh conversation every day at 4 AM; it begins with this many of the last messages.',
  ],
};

const conflict = (error: unknown) => /conflict|changed/.test((error as ApiError)?.message ?? '');

function OwnerFreedom() {
  const {data, error} = useResource<any>('/owner-autonomy');
  const [choice, setChoice] = useState<string | null>(null);
  const saved = data?.mode ?? 'approval_required';
  const selected = choice ?? saved;
  useDraftSource({
    id: 'owner-freedom',
    labels: data && selected !== saved ? ['How much Nocheh does without asking'] : [],
    save: async () => {
      try {
        await apiPost('/owner-autonomy', {
          mode: selected,
          expected_revision: data.revision,
          operation_id: crypto.randomUUID(),
        });
        setChoice(null);
        await refreshResources();
      } catch (e) {
        throw new Error(
          conflict(e)
            ? 'How much Nocheh does without asking was changed somewhere else. Check it and save again.'
            : 'Couldn’t save how much Nocheh does without asking.',
        );
      }
    },
    discard: () => setChoice(null),
  });
  return (
    <Section>
      <SectionHeader title="Acting for you" description="How much Nocheh may do without asking. No restart needed." />
      <SectionBody>
        {error && !data ? (
          <LoadError what="this setting" />
        ) : !data ? (
          <LoadingRows rows={2} />
        ) : (
          <ChoiceCards
            label="Acting for you"
            className="sm:grid-cols-2"
            value={selected}
            onChange={value => setChoice(value === saved ? null : value)}
            options={freedom.map(option => ({
              value: option.value,
              title: (
                <>
                  {option.title}
                  {option.value === saved && selected !== saved && <Badge variant="secondary">Current</Badge>}
                  {option.value === 'approval_required' && (
                    <span className="text-xs font-normal text-muted-foreground">(default)</span>
                  )}
                </>
              ),
              text: option.text,
            }))}
          />
        )}
      </SectionBody>
    </Section>
  );
}

type Prefs = {
  scope?: string;
  revision: string;
  schema: Record<string, {min?: number; max?: number; choices?: string[]}>;
  values: Record<string, any>;
  origins: Record<string, string>;
};

type LimitEdits = {revision: string | null; changes: Record<string, any>};

function Limits() {
  const profiles = useResource<any>('/memory/profiles');
  const chats = useChatDirectory();
  const [scope, setScope] = useState('');
  const path = scope ? '/memory/preferences?scope=' + encodeURIComponent(scope) : '/policy';
  const prefs = useResource<Prefs>(path);
  // Unsaved edits of each chat, by its scope, so choosing another chat keeps them; '' holds the defaults.
  const [edits, setEdits] = useState<Record<string, LimitEdits>>({});
  const changes = edits[scope]?.changes ?? {};
  // Named from the chat directory; a chat it doesn't know is never named by its id (ADR-0252).
  const chatLabel = (id: string, owner: boolean) =>
    owner ? 'Your private chat' : chatName(chats.find(id) ?? unknownChat(id));
  const data = prefs.data && (!scope || prefs.data.scope === scope) ? prefs.data : null;
  const put = (at: string, next: LimitEdits | null) =>
    setEdits(({[at]: _old, ...rest}) => (next && Object.keys(next.changes).length ? {...rest, [at]: next} : rest));
  const edit = (key: string, value: any) => {
    const next = {...changes};
    if (value !== null && value === data?.values[key] && data?.origins[key] === (scope ? 'profile' : 'global'))
      delete next[key];
    else next[key] = value;
    put(scope, {revision: edits[scope]?.revision ?? data?.revision ?? null, changes: next});
  };
  const where = (at: string) =>
    at ? chatLabel(at, (profiles.data?.profiles ?? []).find((p: any) => p.scope === at)?.owner) : 'every chat';
  // A chat's saved version also covers the defaults, so the defaults are saved last.
  const edited = Object.keys(edits).sort((a, b) => Number(!a) - Number(!b));
  useDraftSource({
    id: 'assistant-limits',
    labels: edited.flatMap(at =>
      Object.keys(edits[at]!.changes).map(key => (names[key]?.[0] ?? key) + ' (' + where(at) + ')'),
    ),
    save: async () => {
      try {
        for (const at of edited) {
          await apiPost(at ? '/memory/preferences' : '/policy', {...(at ? {scope: at} : {}), ...edits[at]});
          put(at, null);
          await refreshResources();
        }
      } catch (e) {
        throw new Error(
          conflict(e)
            ? 'Assistant limits were changed somewhere else. Your edits are kept; check them and save again.'
            : 'Couldn’t save the assistant limits. Check the values are within range.',
        );
      }
    },
    discard: () => setEdits({}),
  });

  return (
    <Section>
      <SectionHeader
        title="Assistant limits"
        description="Defaults apply to every chat; a chat can have its own values. No restart needed."
        action={
          <NativeSelect aria-label="Which chat" value={scope} onChange={e => setScope(e.target.value)} className="w-72">
            <NativeSelectOption value="">
              Defaults for every chat
              {edits[''] && ' (edited)'}
            </NativeSelectOption>
            {(profiles.data?.profiles ?? []).map((p: any) => (
              <NativeSelectOption key={p.scope} value={p.scope}>
                {chatLabel(p.scope, p.owner)}
                {edits[p.scope] && ' (edited)'}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        }
      />
      <div className="border-t">
        {prefs.error && !data ? (
          <LoadError what="assistant limits" error={prefs.error} className="m-5" />
        ) : !data ? (
          <LoadingRows rows={3} />
        ) : (
          <div className="grid gap-x-6 gap-y-5 px-4 py-5 sm:grid-cols-2">
            {Object.entries(data.schema).map(([key, spec]) => {
              const reset = changes[key] === null;
              const value = reset ? '' : (changes[key] ?? data.values[key] ?? '');
              const own = scope ? data.origins[key] === 'profile' : data.origins[key] !== 'default';
              const [title, hint] = names[key] ?? [key, ''];
              return (
                <FormField
                  key={key}
                  label={title}
                  htmlFor={'pref-' + key}
                  aside={
                    reset
                      ? 'Reset when saved'
                      : own
                        ? scope
                          ? 'Set for this chat'
                          : 'Changed'
                        : scope
                          ? 'Default'
                          : 'Built-in'
                  }
                  hint={hint}
                >
                  <div className="flex gap-2">
                    {spec.choices ? (
                      <NativeSelect id={'pref-' + key} value={value} onChange={e => edit(key, e.target.value)}>
                        {reset && <NativeSelectOption value="">Default</NativeSelectOption>}
                        {spec.choices.map(choice => (
                          <NativeSelectOption key={choice} value={choice}>
                            {choice[0]!.toUpperCase() + choice.slice(1)}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    ) : (
                      <Input
                        id={'pref-' + key}
                        type="number"
                        min={spec.min}
                        max={spec.max}
                        step={1}
                        value={value}
                        placeholder={reset ? 'Default' : undefined}
                        onChange={e => edit(key, e.target.value === '' ? null : Number(e.target.value))}
                      />
                    )}
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label={`Reset ${title} to ${scope ? 'the default' : 'the built-in value'}`}
                      title={scope ? 'Use the default' : 'Use the built-in value'}
                      disabled={reset || (!own && changes[key] === undefined)}
                      onClick={() => edit(key, null)}
                    >
                      <RotateCcw aria-hidden />
                    </Button>
                  </div>
                </FormField>
              );
            })}
          </div>
        )}
      </div>
    </Section>
  );
}

const tabs = [
  {id: 'role', label: 'Acting and role'},
  {id: 'tools', label: 'Tools and limits'},
  {id: 'jobs', label: 'Background jobs'},
  {id: 'instructions', label: 'Built-in instructions'},
] as const;
const tabIds = tabs.map(tab => tab.id);

export function AssistantSettings() {
  // Four short screens instead of one long one. Every panel stays on the page, so an edit in one is kept, and saved
  // from the top, while another is shown.
  const [tab, setTab] = useSubTab(tabIds);
  return (
    <>
      <SubTabs label="Assistant settings" tabs={[...tabs]} value={tab} onChange={setTab} />
      <SubPanel id="role" current={tab}>
        <OwnerFreedom />
        <div className="grid items-start gap-5 xl:grid-cols-2">
          <RoleAndSkills
            scope="default"
            title="Role and skills in your private chat"
            where="your private chat"
            description="Your private chat starts from these. Nocheh never uses them in a group. The role on your chat’s page in Chats replaces this one."
          />
          <RoleAndSkills
            scope="default:groups"
            title="Role and skills in groups"
            where="groups"
            description="Every group and topic starts from these. People in the group read the answers Nocheh writes with them. A project’s or a group’s own role replaces this one."
          />
        </div>
      </SubPanel>
      <SubPanel id="tools" current={tab}>
        <ToolSwitches
          space="*"
          title="Tools in every chat"
          where="every chat"
          description="What Nocheh may use in every chat. A chat or topic can set its own on its page in Chats. No restart needed."
        />
        <Limits />
      </SubPanel>
      <SubPanel id="jobs" current={tab}>
        <BackgroundJobLimits />
      </SubPanel>
      <SubPanel id="instructions" current={tab}>
        <BuiltInInstructions />
      </SubPanel>
    </>
  );
}
