/**
 * Settings › Tasks: the statuses tasks move through, the names of the five
 * priorities and the owner's own columns. Task times follow the owner's time
 * zone in Settings › General. Saved with the Save button at the top, like other settings.
 */
import {useState} from 'react';
import {ArrowDown, ArrowUp, Plus, Trash2, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {apiPost, type ApiError} from '../../lib/api';
import {useDraftSource} from '../../lib/drafts';
import {useParam, useSubTab} from '../../lib/navigation';
import {refreshResources, useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {chatName} from '../../lib/chats-model';
import {useChatDirectory} from '../../lib/chat-directory';
import {Section, SectionHeader} from '../../ui/section';
import {ToggleCard} from '../../ui/setting';
import {LoadError, LoadingRows} from '../../ui/states';
import {Dot, type Tone} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {SubPanel, SubTabs} from '../../ui/page';
import {errorWords} from '../memory/shared';
import {
  archivedScopes,
  liveScopes,
  scopeName,
  type TaskStatus,
  type PropertyType,
  type Scope,
  type StatusCategory,
  type TaskPage,
  type TaskSettings,
} from '../tasks/model';
import {TickLine} from '../../ui/form';

type Saved = TaskSettings & {revision: string};
const colors: {value: Tone; label: string}[] = [
  {value: 'neutral', label: 'Gray'},
  {value: 'info', label: 'Blue'},
  {value: 'accent', label: 'Teal'},
  {value: 'good', label: 'Green'},
  {value: 'warn', label: 'Yellow'},
  {value: 'bad', label: 'Red'},
];
const kinds: {value: StatusCategory; label: string}[] = [
  {value: 'not_started', label: 'Not started'},
  {value: 'active', label: 'In progress'},
  {value: 'done', label: 'Done'},
  {value: 'cancelled', label: 'Dropped'},
];
const types: {value: PropertyType; label: string}[] = [
  {value: 'text', label: 'Text'},
  {value: 'number', label: 'Number'},
  {value: 'select', label: 'Choice'},
  {value: 'multi_select', label: 'Several choices'},
  {value: 'date', label: 'Date'},
  {value: 'checkbox', label: 'Checkbox'},
  {value: 'url', label: 'Link'},
  {value: 'person', label: 'People'},
];
const levels = ['Level 0', 'Level 1', 'Level 2', 'Level 3', 'Level 4'];

/** A short, stable ID for something new, from its name where it has Latin letters. */
function newId(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'item';
  let id = base;
  while (taken.includes(id)) id = base + '-' + Math.random().toString(36).slice(2, 6);
  return id;
}

/** Who sees a column once the owner shares it: each project's list with the chats that see it. Every value already
 * in the column shows there, including what was written before a task joined that list. */
export function shareNotice(name: string, scopes: Scope[], groupName: (space: string) => string): string {
  const seen = scopes.filter(scope => scope.id !== 'personal' && scope.chats?.length);
  const where = seen.map(scope => `${scopeName(scope)} (${(scope.chats ?? []).map(groupName).join(', ')})`).join('; ');
  const values = 'with every value already in it, also what was written before a task joined a project’s list';
  return seen.length
    ? `People in each project’s chats will see ${name} on that project’s tasks, ${values}: ${where}. Chats added to a project later will see it too. It applies when you save.`
    : `No chat sees a project’s list yet. Chats added to a project later will see ${name} on its tasks, ${values}. It applies when you save.`;
}

const moved = <T,>(items: T[], index: number, by: number) => {
  const next = [...items];
  const [item] = next.splice(index, 1);
  next.splice(index + by, 0, item!);
  return next;
};

/** One list of statuses to edit: the owner's statuses, or one project's own stages. */
function StatusList({
  label,
  statuses,
  onChange,
}: {
  label: string;
  statuses: TaskStatus[];
  onChange: (next: TaskStatus[]) => void;
}) {
  const move = moved;
  return (
    <>
      <ul className="divide-y border-t" aria-label={label}>
        {statuses.map((status, index) => (
          <li key={status.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <Dot tone={status.color} />
            <Input
              aria-label={'Status name ' + (index + 1)}
              value={status.name}
              maxLength={40}
              className="w-44"
              dir="auto"
              onChange={event =>
                onChange(statuses.map((item, at) => (at === index ? {...item, name: event.target.value} : item)))
              }
            />
            <NativeSelect
              aria-label={'Kind of ' + (status.name || 'status')}
              value={status.category}
              className="w-36"
              onChange={event =>
                onChange(
                  statuses.map((item, at) =>
                    at === index ? {...item, category: event.target.value as StatusCategory} : item,
                  ),
                )
              }
            >
              {kinds.map(kind => (
                <NativeSelectOption key={kind.value} value={kind.value}>
                  {kind.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label={'Color of ' + (status.name || 'status')}
              value={status.color}
              className="w-28"
              onChange={event =>
                onChange(
                  statuses.map((item, at) => (at === index ? {...item, color: event.target.value as Tone} : item)),
                )
              }
            >
              {colors.map(color => (
                <NativeSelectOption key={color.value} value={color.value}>
                  {color.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <span className="ml-auto flex gap-1">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={'Move ' + status.name + ' up'}
                disabled={!index}
                onClick={() => onChange(move(statuses, index, -1))}
              >
                <ArrowUp aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={'Move ' + status.name + ' down'}
                disabled={index === statuses.length - 1}
                onClick={() => onChange(move(statuses, index, 1))}
              >
                <ArrowDown aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={'Remove ' + status.name}
                disabled={statuses.filter(item => item.category === status.category).length < 2}
                title={
                  statuses.filter(item => item.category === status.category).length < 2
                    ? 'Each kind keeps at least one status.'
                    : undefined
                }
                onClick={() => onChange(statuses.filter((_, at) => at !== index))}
              >
                <Trash2 aria-hidden />
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <div className="border-t px-4 py-3">
        <Button
          variant="outline"
          size="sm"
          disabled={statuses.length >= 20}
          onClick={() =>
            onChange([
              ...statuses,
              {
                id: newId(
                  'status',
                  statuses.map(item => item.id),
                ),
                name: '',
                category: 'active',
                color: 'info',
              },
            ])
          }
        >
          <Plus aria-hidden /> {label === 'Statuses' ? 'Add status' : 'Add stage'}
        </Button>
      </div>
    </>
  );
}

const subTabs = ['statuses', 'priorities', 'columns'] as const;

export function TaskSettingsPanel() {
  const saved = useResource<Saved>('/tasks/settings');
  // The lists and chats a shared column would reach, named before the owner shares it.
  const lists = useResource<TaskPage>('/tasks?limit=1');
  const chats = useChatDirectory(60000);
  const feedback = useFeedback();
  const [tab, setTab] = useSubTab(subTabs);
  const groupName = (space: string) => {
    // What a chat is comes from the chat directory, never from its id (ADR-0252).
    const chat = chats.find(space);
    if (!chat) return 'a group';
    return chat.kind === 'topic' && chat.parent_name ? `${chatName(chat)} · ${chat.parent_name}` : chatName(chat);
  };
  // The notice is written when the box is ticked, so it waits until the lists and the names of their chats are known:
  // before that it would say no chat sees a list, or name a chat as "a group".
  const shareReady =
    !!lists.data && (lists.data.scopes ?? []).every(scope => (scope.chats ?? []).every(space => chats.settled(space)));
  const [draft, setDraft] = useState<TaskSettings | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  // The project whose stages show, in the address, so its own page can link to them.
  const list = useParam('project') ?? '';
  const data = saved.data;
  const value = draft ?? data ?? null;
  const edit = (next: TaskSettings) => {
    setRevision(current => current ?? data?.revision ?? null);
    setDraft(next);
  };
  const reset = () => {
    setDraft(null);
    setRevision(null);
  };
  const dirty =
    !!draft &&
    !!data &&
    JSON.stringify({
      statuses: draft.statuses,
      priorities: draft.priorities,
      properties: draft.properties,
      project_statuses: draft.project_statuses ?? {},
      topic_names: draft.topic_names !== false,
      auto_update: draft.auto_update !== false,
      current_days: draft.current_days ?? 30,
      title_language: draft.title_language ?? '',
    }) !==
      JSON.stringify({
        statuses: data.statuses,
        priorities: data.priorities,
        properties: data.properties,
        project_statuses: data.project_statuses ?? {},
        topic_names: data.topic_names !== false,
        auto_update: data.auto_update !== false,
        current_days: data.current_days ?? 30,
        title_language: data.title_language ?? '',
      });
  useDraftSource({
    id: 'task-settings',
    labels: dirty ? ['Tasks: statuses, priorities and columns'] : [],
    save: async () => {
      if (!draft) return;
      const stages = Object.values(draft.project_statuses ?? {}).flat();
      if ([...draft.statuses, ...stages, ...draft.properties].some(item => !item.name.trim()))
        throw new Error('Give every status, stage and column a name, then save again.');
      try {
        await apiPost('/tasks/settings', {
          revision: revision ?? data?.revision,
          statuses: draft.statuses.map(item => ({...item, name: item.name.trim()})),
          project_statuses: Object.fromEntries(
            Object.entries(draft.project_statuses ?? {}).map(([project, items]) => [
              project,
              items.map(item => ({...item, name: item.name.trim()})),
            ]),
          ),
          priorities: draft.priorities.map(item => ({...item, name: item.name.trim()})),
          topic_names: draft.topic_names !== false,
          auto_update: draft.auto_update !== false,
          current_days: draft.current_days ?? 30,
          title_language: (draft.title_language ?? '').trim(),
          properties: draft.properties.map(item => ({
            ...item,
            name: item.name.trim(),
            options: item.options
              .filter(option => option.name.trim())
              .map(option => ({...option, name: option.name.trim()})),
          })),
        });
        reset();
        await refreshResources();
      } catch (e) {
        throw new Error(
          /conflict|changed/.test((e as ApiError)?.message ?? '')
            ? 'Task settings were changed somewhere else. Your edits are kept; check them and save again.'
            : errorWords(e),
        );
      }
    },
    discard: reset,
  });
  if (saved.error && !data) return <LoadError what="task settings" onRetry={() => void refreshResources()} />;
  if (!value)
    return (
      <Section>
        <LoadingRows rows={4} />
      </Section>
    );
  // Each project can have its own stages (ADR-0392); one list is edited at a time. An archived project is offered only
  // while it has stages of its own.
  const stagesOf = (id: string) => value.project_statuses?.[id];
  const projects = (lists.data?.scopes ?? []).filter(scope => scope.id !== 'personal');
  const offered = [
    ...liveScopes(projects),
    ...archivedScopes(projects).filter(project => stagesOf(project.id) ?? data?.project_statuses?.[project.id]),
  ];
  const chosen = offered.find(project => project.id === list);
  const own = chosen && stagesOf(chosen.id);
  const about = (project: Scope) =>
    [project.state === 'archived' && 'archived', stagesOf(project.id) && 'own stages'].filter(Boolean).join(', ');
  return (
    <div className="space-y-5">
      <SubTabs
        label="Task settings"
        value={tab}
        onChange={setTab}
        tabs={[
          {id: 'statuses', label: 'Statuses'},
          {id: 'priorities', label: 'Priorities'},
          {id: 'columns', label: 'Your columns'},
        ]}
      />
      <SubPanel id="statuses" current={tab}>
        <Section>
          <SectionHeader
            title="Statuses"
            description="The steps a task goes through, in board order. Each belongs to one kind: not started, in progress, done or dropped. Removing a status moves its tasks to the first status of the same kind. A project can have its own stages in place of these."
          />
          <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
            <label htmlFor="status-list" className="text-sm text-muted-foreground">
              Stages for
            </label>
            <NativeSelect
              id="status-list"
              className="w-72"
              value={chosen?.id ?? ''}
              onChange={event => setParams({project: event.target.value || null})}
            >
              <NativeSelectOption value="">Every list (your statuses)</NativeSelectOption>
              {offered.map(project => (
                <NativeSelectOption key={project.id} value={project.id}>
                  {scopeName(project)}
                  {about(project) && ` (${about(project)})`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {chosen && own && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const {[chosen.id]: _dropped, ...rest} = value.project_statuses ?? {};
                  edit({...value, project_statuses: rest});
                }}
              >
                Use your statuses again
              </Button>
            )}
          </div>
          {list && !lists.data && !lists.error ? (
            <LoadingRows rows={4} />
          ) : chosen && !own ? (
            <div className="space-y-3 px-4 py-4">
              <p className="text-sm text-muted-foreground">
                {scopeName(chosen)} uses your statuses. Give it its own stages when its work goes through other steps,
                such as Design, Build, Review and Test. Its tasks then pick from them, in the dashboard, the chats and
                the members’ app.
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  edit({...value, project_statuses: {...value.project_statuses, [chosen.id]: value.statuses}})
                }
              >
                <Plus aria-hidden /> Give {scopeName(chosen)} its own stages
              </Button>
            </div>
          ) : chosen && own ? (
            <StatusList
              label={'Stages of ' + scopeName(chosen)}
              statuses={own}
              onChange={next => edit({...value, project_statuses: {...value.project_statuses, [chosen.id]: next}})}
            />
          ) : (
            <StatusList
              label="Statuses"
              statuses={value.statuses}
              onChange={next => edit({...value, statuses: next})}
            />
          )}
        </Section>
        {/* A tracked topic's stage in its Telegram name (ADR-0394): a rename, never a message. */}
        <ToggleCard
          id="topic-names"
          title="Stage in Telegram topic names"
          label="Show the stage in Telegram topic names"
          description="A topic you track on Tasks › Topics gets its stage at the end of its name, such as “Login page · Review”. Nocheh sends no message for this: Telegram shows its own small “changed the topic name” line. Nocheh must be an admin of the group that can manage topics."
          offText="Off: tracked topics keep their own names."
          checked={value.topic_names !== false}
          onChange={next => edit({...value, topic_names: next})}
        />
        {/* Auto update (ADR-0395): tasks follow what the groups say, and the code of their project does (ADR-0458), as
            Nocheh's own changes, with no message. */}
        <ToggleCard
          id="auto-update"
          title="Update tasks from group messages"
          label="Keep tasks current from group messages"
          description="Nocheh reads each message, edit and reaction in a project’s groups and updates that project’s tasks: the stage, the priority, who a task waits on and what blocks it. Every change is in the task’s history as made by Nocheh, and you can undo it there. A change it is not sure of is left out and kept in Tasks › Updates. When a project’s GitLab or GitHub is connected, it reads each push and pull request too, together with the group’s chat, and decides what they change. Nocheh sends no message for this. Only you, your members and your code move tasks this way."
          offText="Off: tasks change only when someone changes them."
          checked={value.auto_update !== false}
          onChange={next => edit({...value, auto_update: next})}
        >
          {/* The language of the titles it writes (ADR-0427): empty keeps each message's own language. */}
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <label htmlFor="title-language" className="text-sm">
              Write task titles in
            </label>
            <Input
              id="title-language"
              className="w-40"
              maxLength={40}
              placeholder="Each message’s language"
              value={value.title_language ?? ''}
              onChange={event => edit({...value, title_language: event.target.value})}
            />
            <span className="text-sm text-muted-foreground">
              Such as English. Titles of tasks it adds or renames from now on.
            </span>
          </div>
        </ToggleCard>
        {/* The backlog (ADR-0410): a project's quiet open tasks leave its current list by themselves. */}
        <Section>
          <SectionHeader
            title="Backlog"
            description="An open task of a project that nobody touched for this many days moves to the backlog. The group’s task list and the Open tab show the current tasks and only count the backlog. A task comes back by itself when something happens to it. Tasks with the highest priority, or a start or due day that is near, always stay current."
          />
          <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
            <label htmlFor="current-days" className="text-sm">
              Days without a change
            </label>
            <Input
              id="current-days"
              type="number"
              className="w-24"
              min={0}
              max={365}
              step={1}
              value={value.current_days ?? 30}
              onChange={event =>
                edit({
                  ...value,
                  current_days: Math.min(Math.max(Math.trunc(Number(event.target.value) || 0), 0), 365),
                })
              }
            />
            <span className="text-sm text-muted-foreground">0 keeps every open task current.</span>
          </div>
        </Section>
      </SubPanel>

      <SubPanel id="priorities" current={tab}>
        <Section>
          <SectionHeader
            title="Priorities"
            description="Five levels, from level 0 (none) to level 4 (most urgent). Name them as you like."
          />
          <ul className="divide-y border-t" aria-label="Priorities">
            {value.priorities.map((priority, index) => (
              <li key={priority.level} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <span className="w-20 text-xs text-muted-foreground">{levels[priority.level]}</span>
                <Dot tone={priority.color} />
                <Input
                  aria-label={'Priority name ' + levels[priority.level]}
                  value={priority.name}
                  maxLength={40}
                  className="w-44"
                  dir="auto"
                  onChange={event =>
                    edit({
                      ...value,
                      priorities: value.priorities.map((item, at) =>
                        at === index ? {...item, name: event.target.value} : item,
                      ),
                    })
                  }
                />
                <NativeSelect
                  aria-label={'Color of ' + (priority.name || 'priority')}
                  value={priority.color}
                  className="w-28"
                  onChange={event =>
                    edit({
                      ...value,
                      priorities: value.priorities.map((item, at) =>
                        at === index ? {...item, color: event.target.value as Tone} : item,
                      ),
                    })
                  }
                >
                  {colors.map(color => (
                    <NativeSelectOption key={color.value} value={color.value}>
                      {color.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </li>
            ))}
          </ul>
        </Section>
      </SubPanel>

      <SubPanel id="columns" current={tab}>
        <Section>
          <SectionHeader
            title="Your columns"
            description="Extra fields every task can have, like a column in a Notion table: text, a number, choices, a date, a checkbox, a link or people. Removing a column, or one of its choices, clears it from tasks. A column stays private to you unless you let project chats see it."
          />
          {!!value.properties.length && (
            <ul className="divide-y border-t" aria-label="Your columns">
              {value.properties.map((property, index) => {
                const change = (patch: Partial<TaskSettings['properties'][number]>) =>
                  edit({
                    ...value,
                    properties: value.properties.map((item, at) => (at === index ? {...item, ...patch} : item)),
                  });
                const choices = property.type === 'select' || property.type === 'multi_select';
                return (
                  <li key={property.id} className="space-y-2 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label={'Column name ' + (index + 1)}
                        value={property.name}
                        maxLength={40}
                        className="w-44"
                        dir="auto"
                        onChange={event => change({name: event.target.value})}
                      />
                      <NativeSelect
                        aria-label={'Type of ' + (property.name || 'column')}
                        value={property.type}
                        className="w-40"
                        onChange={event => {
                          const type = event.target.value as PropertyType;
                          change({type, options: type === 'select' || type === 'multi_select' ? property.options : []});
                        }}
                      >
                        {types.map(type => (
                          <NativeSelectOption key={type.value} value={type.value}>
                            {type.label}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="ml-auto"
                        aria-label={'Remove column ' + property.name}
                        onClick={() => edit({...value, properties: value.properties.filter((_, at) => at !== index)})}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                    <TickLine
                      checked={!!property.shared}
                      disabled={!property.shared && !shareReady}
                      onChange={async shared => {
                        const name = property.name.trim() ? `“${property.name.trim()}”` : 'this column';
                        if (
                          shared &&
                          !(await feedback.confirm({
                            title: `Let project chats see ${name}?`,
                            body: shareNotice(name, lists.data?.scopes ?? [], groupName),
                            confirm: 'Let them see it',
                          }))
                        )
                          return;
                        change({shared});
                      }}
                    >
                      Project chats can see this column
                    </TickLine>
                    {choices && (
                      <div
                        className="flex flex-wrap items-center gap-1.5"
                        role="group"
                        aria-label={'Choices of ' + property.name}
                      >
                        {property.options.map((option, at) => (
                          <span
                            key={option.id}
                            className="inline-flex items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-1.5"
                          >
                            <Input
                              aria-label={'Choice ' + (at + 1)}
                              value={option.name}
                              maxLength={40}
                              className="h-7 w-28 border-0 px-1 text-xs"
                              dir="auto"
                              onChange={event =>
                                change({
                                  options: property.options.map((item, i) =>
                                    i === at ? {...item, name: event.target.value} : item,
                                  ),
                                })
                              }
                            />
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              className="text-muted-foreground"
                              aria-label={'Remove choice ' + option.name}
                              onClick={() => change({options: property.options.filter((_, i) => i !== at)})}
                            >
                              <X aria-hidden />
                            </Button>
                          </span>
                        ))}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={property.options.length >= 50}
                          onClick={() =>
                            change({
                              options: [
                                ...property.options,
                                {
                                  id: newId(
                                    'choice',
                                    property.options.map(item => item.id),
                                  ),
                                  name: '',
                                  color: 'neutral',
                                },
                              ],
                            })
                          }
                        >
                          <Plus aria-hidden /> Add choice
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="border-t px-4 py-3">
            <Button
              variant="outline"
              size="sm"
              disabled={value.properties.length >= 30}
              onClick={() =>
                edit({
                  ...value,
                  properties: [
                    ...value.properties,
                    {
                      id: newId(
                        'column',
                        value.properties.map(item => item.id),
                      ),
                      name: '',
                      type: 'text',
                      options: [],
                      shared: false,
                    },
                  ],
                })
              }
            >
              <Plus aria-hidden /> Add column
            </Button>
          </div>
        </Section>
      </SubPanel>
    </div>
  );
}
