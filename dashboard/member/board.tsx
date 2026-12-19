/**
 * The Board tab: the topics a project tracks (ADR-0393), one line each, under the stage its work is at. A line says
 * who the topic waits on and its priority; with write access its stage changes from the line. Tapping a line opens
 * the task behind it, with its history. One project at a time, the same one as the Tasks tab.
 *
 * A project that tracks no topic shows its open tasks the same way (ADR-0402), so a group without topics has a
 * board too, and a group's "Open board" button always has something to open.
 */
import * as React from 'react';
import {ChevronDown, Flag} from 'lucide-react';
import type {MemberMe, MemberTask, MemberTaskPage} from '../../src/member-app-wire';
import {Button, Skeleton} from '../ui/core';
import {ChoiceRow, LineGroup, PickerButton, TaskLine} from '../ui/phone';
import {memberApi, operationId} from './api';
import type {WordKey} from './i18n';
import {readUi, writeUi} from './launch';
import {MemberTaskDrawer} from './drawer';
import {
  assigneeText,
  emptyBoard,
  groupTitle,
  problem,
  Sheet,
  statusName,
  useToast,
  useWords,
  type Board,
} from './shared';

const pickProject = (me: MemberMe, wanted: string | undefined) =>
  me.projects.some(project => project.id === wanted) ? wanted! : (me.projects[0]?.id ?? null);

export function MemberBoard({me, onMe}: {me: MemberMe; onMe: () => void}) {
  const {t} = useWords();
  const toast = useToast();
  const [project, setProject] = React.useState<string | null>(() => pickProject(me, readUi().project));
  const [page, setPage] = React.useState<MemberTaskPage | null>(null);
  /** What the page lists: the project's tracked topics, or its open tasks when it tracks none. */
  const [kind, setKind] = React.useState<'topics' | 'tasks'>('topics');
  const [board, setBoard] = React.useState<Board>(emptyBoard);
  const [failed, setFailed] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const [moving, setMoving] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [picking, setPicking] = React.useState(false);
  const [version, setVersion] = React.useState(0);
  const write = me.mode === 'write';

  // A project that is no longer one of the member's boards falls back to the first.
  React.useEffect(() => {
    if (project !== pickProject(me, project ?? undefined)) setProject(pickProject(me, project ?? undefined));
  }, [me, project]);

  React.useEffect(() => {
    if (!project) return;
    let live = true;
    setFailed(false);
    memberApi
      .tasks({project, topics: true})
      // No tracked topic: the board is the project's open tasks by stage.
      .then(async topics =>
        topics.tasks.length
          ? {value: topics, kind: 'topics' as const}
          : {value: await memberApi.tasks({project, state: 'open'}), kind: 'tasks' as const},
      )
      .then(
        ({value, kind}) => {
          if (!live) return;
          setPage(value);
          setKind(kind);
          setBoard({statuses: value.statuses ?? [], columns: value.columns ?? []});
        },
        error => {
          if (!live) return;
          setPage(null);
          if (problem(error)) setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, [project, version]);

  const refresh = () => setVersion(value => value + 1);
  const showMore = async () => {
    if (!project || !page?.next) return;
    setMore(true);
    try {
      const next = await memberApi.tasks(
        kind === 'topics' ? {project, topics: true, cursor: page.next} : {project, state: 'open', cursor: page.next},
      );
      setPage({...page, tasks: [...page.tasks, ...next.tasks], next: next.next});
    } catch {
      setFailed(true);
    } finally {
      setMore(false);
    }
  };

  if (!project)
    return (
      <section className="mx-auto max-w-2xl space-y-3 p-4">
        <h1 className="text-xl font-semibold">{t('tab_board')}</h1>
        <p className="text-sm text-muted">{t('no_boards')}</p>
      </section>
    );
  const projectName = me.projects.find(item => item.id === project)?.name ?? '';
  const tasks = page?.tasks ?? [];
  /** A topic by its own name in Telegram; the task's title when the chat has none. */
  const topicName = (task: MemberTask) => task.topic?.name?.trim() || task.title;
  const sections = [
    ...board.statuses.map(status => ({
      key: status.id,
      title: status.name as string | null,
      tasks: tasks.filter(task => task.status === status.id),
    })),
    {key: '', title: null, tasks: tasks.filter(task => !board.statuses.some(status => status.id === task.status))},
  ].filter(section => section.tasks.length);
  const moved = tasks.find(task => task.id === moving);
  const move = async (status: string) => {
    if (!moved || status === moved.status) return setMoving(null);
    setBusy(true);
    try {
      await memberApi.update(moved.id, {operation_id: operationId(), expected_version: moved.version, patch: {status}});
      toast(
        t('board_moved', {topic: topicName(moved), stage: board.statuses.find(item => item.id === status)?.name ?? ''}),
      );
      setMoving(null);
    } catch (failure) {
      const found = problem(failure);
      if (found) {
        toast(t(found.word), true);
        if (found.reload) onMe();
      }
    } finally {
      setBusy(false);
      refresh();
    }
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col">
      <header className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2 pb-2.5 pl-4.5">
        {me.projects.length > 1 ? (
          <>
            <h1 className="sr-only">{t('tab_board')}</h1>
            <PickerButton label={t('pick_project', {project: projectName})} onClick={() => setPicking(true)}>
              {projectName}
            </PickerButton>
          </>
        ) : (
          <h1 className="flex h-11 items-center text-xl font-bold tracking-tight">{t('tab_board')}</h1>
        )}
      </header>
      <section aria-label={projectName} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4">
        {failed && <p className="text-sm text-bad">{t('failed')}</p>}
        {!page && !failed && <Skeleton className="h-24 w-full rounded-xl" />}
        {page && !tasks.length && <p className="px-3 py-6 text-center text-sm text-muted">{t('board_empty')}</p>}
        {sections.map(section => (
          <LineGroup key={section.key} title={section.title} count={section.title ? section.tasks.length : undefined}>
            {section.tasks.map(task => {
              const name = topicName(task);
              const waits = assigneeText(task, t);
              const stage = statusName(task, board, t);
              return (
                <TaskLine
                  key={task.id}
                  title={name}
                  meta={[
                    // Who it waits on comes first, then the priority.
                    waits ? t('board_waits_on', {people: waits}) : t('board_waits_on_nobody'),
                    // The priority in words too, not only as a flag's color.
                    task.priority > 0 && task.priority <= 4 ? t(('priority_' + task.priority) as WordKey) : null,
                    // The group a topic is in; a tracked whole group is its own name already.
                    task.group && task.topic?.id !== task.group ? groupTitle(me, task.group, t) : null,
                    task.title !== name ? task.title : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  aside={
                    task.priority > 0 &&
                    task.priority <= 4 && (
                      <Flag
                        className={task.priority >= 3 ? 'size-4 shrink-0 text-warn' : 'size-4 shrink-0 text-muted'}
                        aria-label={t(('priority_' + task.priority) as WordKey)}
                      />
                    )
                  }
                  actions={
                    write && (
                      <button
                        type="button"
                        onClick={() => setMoving(task.id)}
                        aria-label={t('board_change_stage', {topic: name, stage})}
                        className="inline-flex h-9 max-w-36 items-center gap-1.5 rounded-full border border-line-strong bg-surface pr-2 pl-3 text-[13px] font-medium"
                      >
                        <span className="truncate" dir="auto">
                          {stage}
                        </span>
                        <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden />
                      </button>
                    )
                  }
                  onOpen={() => setOpen(task.id)}
                />
              );
            })}
          </LineGroup>
        ))}
        {page?.next && (
          <Button className="w-full" busy={more} onClick={() => void showMore()}>
            {t('show_more')}
          </Button>
        )}
      </section>
      <Sheet open={picking} onClose={() => setPicking(false)} title={t('projects')}>
        <div role="radiogroup" aria-label={t('projects')} className="space-y-0.5">
          {me.projects.map(item => (
            <ChoiceRow
              key={item.id}
              chosen={item.id === project}
              onChoose={() => {
                if (item.id !== project) {
                  setProject(item.id);
                  setPage(null);
                  writeUi({project: item.id});
                }
                setPicking(false);
              }}
            >
              {item.name}
            </ChoiceRow>
          ))}
        </div>
      </Sheet>
      <Sheet
        open={!!moved}
        onClose={() => setMoving(null)}
        title={moved ? t('board_stage_of', {topic: topicName(moved)}) : ''}
      >
        <div role="radiogroup" aria-label={t('board_stage')} className="space-y-0.5">
          {board.statuses.map(item => (
            <ChoiceRow
              key={item.id}
              chosen={item.id === moved?.status}
              onChoose={() => {
                if (!busy) void move(item.id);
              }}
            >
              {item.name}
            </ChoiceRow>
          ))}
        </div>
      </Sheet>
      {open && (
        <MemberTaskDrawer
          key={open}
          id={open}
          me={me}
          board={board}
          onClose={() => setOpen(null)}
          onOpen={setOpen}
          onChanged={refresh}
          onMe={onMe}
        />
      )}
    </div>
  );
}
