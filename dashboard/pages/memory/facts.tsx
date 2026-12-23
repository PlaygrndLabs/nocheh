/**
 * Memory › Facts: what Nocheh learned from conversations (meanings, situations
 * and conventions), and correcting or retiring any of it.
 */
import {useEffect, useState} from 'react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOptGroup, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Textarea} from '@/components/ui/textarea';
import {HideUnusedCard} from './retire-old-facts';
import {FactsLearningCard} from './facts-learning';
import {Lightbulb} from 'lucide-react';
import {useParam} from '../../lib/navigation';
import {setParams} from '../../lib/routes';
import {refreshResources, useResource} from '../../lib/resource';
import {SearchField} from '../../ui/toolbar';
import {Action} from '../../ui/action';
import {Technical} from '../../ui/details';
import {FormField} from '../../ui/form';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {Drawer, useFeedback} from '../../ui/overlay';
import {
  CONFLICT_TEXT,
  certainty,
  EvidenceLinks,
  useChats,
  useCommand,
  useCursorPages,
  useDebounced,
  when,
} from './shared';

export type Learned = {
  id: string;
  subject: string;
  kind: string;
  scope_kind: 'conversation' | 'project';
  scope_id: string;
  active_revision: number;
  text: string;
  author: string;
  retired: boolean;
  revised_at: string;
  provenance: {
    learning?: {uncertainty?: string; evidence?: {id: string}[]; conflicts?: string[]};
    [key: string]: unknown;
  };
};
type Version = {
  revision: number;
  text: string;
  author: string;
  retired: boolean;
  created_at: string;
  evidence?: {id: string}[];
  provenance?: any;
};
type Project = {id: string; name: string; state: string};

const kindLabel: Record<string, string> = {meaning: 'Meaning', state: 'Situation', convention: 'Convention'};
const authorLabel = (author: string) =>
  author === 'owner' ? 'You' : author === 'participant' ? 'Someone in the chat' : 'Nocheh';
type Show = 'current' | 'revised' | 'unsure' | 'retired';

export function Facts() {
  const project = useParam('project');
  const chat = useParam('chat');
  const entry = useParam('entry');
  const show = (useParam('show') as Show | null) ?? 'current';
  const [query, setQuery] = useState('');
  const chats = useChats();
  const projects = useResource<{projects: Project[]}>('/projects?after=', 60000);
  const scope = project ? {kind: 'project', id: project} : chat ? {kind: 'conversation', id: chat} : null;
  const needle = useDebounced(query.trim());
  const paging = useCursorPages((scope ? scope.kind + scope.id : '') + '|' + show + '|' + needle);
  const params = new URLSearchParams({after: paging.after, show});
  if (needle) params.set('q', needle);
  if (scope) {
    params.set('scope_kind', scope.kind);
    params.set('scope_id', scope.id);
  }
  const list = useResource<{entries: Learned[]; next: string | null}>('/learned?' + params, 30000);
  const projectName = (id: string) => projects.data?.projects.find(p => p.id === id)?.name ?? 'A project';
  const where = (item: Learned) =>
    item.scope_kind === 'project' ? projectName(item.scope_id) : chats.name(item.scope_id);

  // The server searches and filters every entry, not only this page.
  const visible = list.data?.entries ?? [];

  const scopeValue = project ? 'project:' + project : chat ? 'chat:' + chat : '';
  const knownScope =
    !scopeValue ||
    (project ? projects.data?.projects.some(p => p.id === project) : chats.items.some(c => c.space_id === chat));

  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <FormField label="Search" htmlFor="facts-search" className="sm:min-w-56 sm:flex-1">
          <SearchField
            id="facts-search"
            placeholder="Words in a fact"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
        </FormField>
        <FormField label="Learned in" htmlFor="facts-scope" className="sm:w-64">
          <NativeSelect
            id="facts-scope"
            value={scopeValue}
            onChange={event => {
              const [kind, ...rest] = event.target.value.split(':');
              const id = rest.join(':');
              setParams(
                {project: kind === 'project' ? id : null, chat: kind === 'chat' ? id : null, entry: null},
                true,
              );
            }}
          >
            <NativeSelectOption value="">All chats and projects</NativeSelectOption>
            {!knownScope && (
              <NativeSelectOption value={scopeValue}>
                {project ? 'Chosen project' : chats.name(chat)}
              </NativeSelectOption>
            )}
            {!!projects.data?.projects.length && (
              <NativeSelectOptGroup label="Projects">
                {projects.data.projects.map(p => (
                  <NativeSelectOption key={p.id} value={'project:' + p.id}>
                    {p.name}
                    {p.state === 'archived' ? ' (archived)' : ''}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            )}
            {!!chats.items.length && (
              <NativeSelectOptGroup label="Chats">
                {chats.items.map(c => (
                  <NativeSelectOption key={c.space_id} value={'chat:' + c.space_id}>
                    {chats.name(c.space_id)}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            )}
          </NativeSelect>
        </FormField>
        <FormField label="Show" htmlFor="facts-show" className="sm:w-48">
          <NativeSelect
            id="facts-show"
            value={show}
            onChange={event => setParams({show: event.target.value === 'current' ? null : event.target.value}, true)}
          >
            <NativeSelectOption value="current">Current facts</NativeSelectOption>
            <NativeSelectOption value="revised">Only revised</NativeSelectOption>
            <NativeSelectOption value="unsure">Unsure or conflicting</NativeSelectOption>
            <NativeSelectOption value="retired">Retired</NativeSelectOption>
          </NativeSelect>
        </FormField>
      </div>

      <Section>
        {list.error && <LoadError className="m-4" what="learned facts" onRetry={() => void refreshResources()} />}
        {!list.data && !list.error ? (
          <LoadingRows rows={5} />
        ) : list.data && visible.length === 0 ? (
          <EmptyState icon={Lightbulb} title={list.data.entries.length ? 'Nothing matches' : 'Nothing learned yet'}>
            {list.data.entries.length
              ? 'Try other words or another filter.'
              : scope
                ? 'Nothing has been learned in this chat or project yet.'
                : 'Facts appear here as Nocheh learns from chats it is allowed to learn from.'}
          </EmptyState>
        ) : (
          <Table stack aria-label="Facts">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Fact</TableHead>
                <TableHead scope="col">Learned in</TableHead>
                <TableHead scope="col">Kind</TableHead>
                <TableHead scope="col">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map(item => (
                <FactRow key={item.id} item={item} where={where(item)} onOpen={() => setParams({entry: item.id})} />
              ))}
            </TableBody>
          </Table>
        )}
        <Pager
          page={paging.page}
          hasNext={!!list.data?.next}
          onPage={page => paging.go(page, list.data?.next)}
          summary={
            list.data ? `${visible.length} shown` + (needle || show !== 'current' ? ' on this page' : '') : undefined
          }
        />
      </Section>

      {/* Whether new messages are learned here at all (ADR-0422), then Nocheh's rule for long-term memory's facts (ADR-0299). */}
      <div className="mt-5 space-y-5">
        <FactsLearningCard />
        <HideUnusedCard />
      </div>

      <FactDrawer
        id={entry}
        row={list.data?.entries.find(item => item.id === entry) ?? null}
        where={where}
        onClose={() => setParams({entry: null})}
      />
    </>
  );
}

/** How sure a fact is, or what happened to it. `where` and the kind join it in the drawer, which has no columns. */
function FactBadges({item, where, full = true}: {item: Learned; where?: string; full?: boolean}) {
  const learning = item.provenance?.learning ?? {};
  const sure = certainty[learning.uncertainty ?? ''];
  return (
    <div className="flex flex-wrap gap-1.5">
      {where && <StatusBadge title={where}>{where}</StatusBadge>}
      {full && <Badge variant="secondary">{kindLabel[item.kind] ?? 'Fact'}</Badge>}
      {item.retired && <Badge variant="secondary">Retired</Badge>}
      {!item.retired && item.author === 'owner' && <StatusBadge tone="accent">Corrected by you</StatusBadge>}
      {!item.retired && item.author !== 'owner' && item.active_revision > 1 && (
        <StatusBadge tone="accent">Revised</StatusBadge>
      )}
      {!item.retired && item.author !== 'owner' && sure && <StatusBadge tone={sure.tone}>{sure.label}</StatusBadge>}
      {!item.retired && !!learning.conflicts?.length && <StatusBadge tone="warn">Conflicts</StatusBadge>}
    </div>
  );
}

/** One fact as a table row; the whole row opens it. On a phone the cells stack. */
function FactRow({item, where, onOpen}: {item: Learned; where: string; onOpen: () => void}) {
  const cell = 'stacked:w-full';
  return (
    <TableRow onClick={onOpen} className="cursor-pointer">
      <TableCell className={cell}>
        <button type="button" className="block w-full text-left focus-visible:underline focus-visible:outline-none">
          <span className="block text-xs font-medium text-muted-foreground">{item.subject}</span>
          <span
            className={'line-clamp-2 text-sm break-words ' + (item.retired ? 'text-muted-foreground line-through' : '')}
            dir="auto"
          >
            {item.text}
          </span>
        </button>
      </TableCell>
      <TableCell className={cell + ' text-sm text-muted-foreground sm:w-56'}>{where}</TableCell>
      <TableCell className={cell + ' text-sm text-muted-foreground sm:w-28'}>
        {kindLabel[item.kind] ?? 'Fact'}
      </TableCell>
      <TableCell className={cell + ' sm:w-44'}>
        <FactBadges item={item} full={false} />
      </TableCell>
    </TableRow>
  );
}

function FactDrawer({
  id,
  row,
  where,
  onClose,
}: {
  id: string | null;
  row: Learned | null;
  where: (item: Learned) => string;
  onClose: () => void;
}) {
  const detail = useResource<{
    active_revision: number;
    versions: Version[];
    entry: Learned | null;
    next?: number | null;
  }>(id ? '/learned/' + id : null);
  const version = detail.data?.versions.find(v => v.revision === detail.data?.active_revision);
  const learning = version?.provenance?.learning;
  // The list row is enough to start; the detail read is the authority once it arrives.
  const item: Learned | null =
    detail.data?.entry ??
    (version && learning
      ? {
          id: id!,
          subject: learning.subject ?? row?.subject ?? 'Fact',
          kind: learning.kind ?? row?.kind ?? '',
          scope_kind: learning.scope?.kind ?? row?.scope_kind,
          scope_id: learning.scope?.id ?? row?.scope_id,
          text: version.text,
          author: version.author,
          retired: version.retired,
          active_revision: version.revision,
          revised_at: version.created_at,
          provenance: version.provenance,
        }
      : row);
  return (
    <Drawer open={!!id} onOpenChange={open => !open && onClose()} title={item?.subject ?? 'Fact'} wide>
      {detail.error && !item && <LoadError what="this fact" onRetry={() => void refreshResources()} />}
      {detail.error && item && <LoadError what="the latest version" onRetry={() => void refreshResources()} />}
      {!item && !detail.error && <LoadingRows rows={4} />}
      {item && (
        <FactDetail
          key={item.id}
          item={item}
          where={where(item)}
          versions={detail.data?.versions ?? null}
          firstNext={detail.data?.next ?? null}
        />
      )}
    </Drawer>
  );
}

function FactDetail({
  item,
  where,
  versions,
  firstNext,
}: {
  item: Learned;
  where: string;
  versions: Version[] | null;
  firstNext: number | null;
}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [text, setText] = useState(item.text);
  // The revision this draft was started from; a reload moves it forward but keeps the typed text.
  const [base, setBase] = useState(item.active_revision);
  const dirty = text.trim() !== item.text.trim();
  useEffect(() => {
    if (!dirty) setBase(item.active_revision);
  }, [item.active_revision, dirty]);
  // After a reload, adopt the newest revision as the draft's base while keeping the typed text.
  const [adopt, setAdopt] = useState(false);
  useEffect(() => {
    if (!adopt) return;
    setBase(item.active_revision);
    setAdopt(false);
  }, [adopt, item.active_revision]);
  const conflict = base !== item.active_revision || command.error === CONFLICT_TEXT;
  const learning = item.provenance?.learning ?? {};

  const save = async (retired: boolean) => {
    if (retired) {
      const ok = await feedback.confirm({
        title: 'Retire this fact?',
        body: 'Nocheh stops using it. Its history is kept and you can restore it later.',
        confirm: 'Retire',
        danger: true,
      });
      if (!ok) return;
    }
    const result = await command.run<{revision: number}>('/learned/' + item.id + '/correct', {
      expected_revision: base,
      retired,
      ...(retired ? {} : {text: text.trim()}),
    });
    if (result) {
      setBase(result.revision);
      feedback.toast(
        retired ? 'Fact retired.' : item.retired ? 'Fact restored with your wording.' : 'Correction saved.',
      );
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <FactBadges item={item} where={where} />
        <p
          className={'text-sm leading-relaxed break-words ' + (item.retired ? 'text-muted-foreground' : '')}
          dir="auto"
        >
          {item.text}
        </p>
        <p className="text-xs text-muted-foreground">
          {authorLabel(item.author)} · {when(item.revised_at)}
          {item.active_revision > 1 ? ` · version ${item.active_revision}` : ''}
        </p>
      </section>

      {item.active_revision > 1 && <OriginalWording id={item.id} versions={versions} />}

      {!!learning.conflicts?.length && (
        <Notice tone="warn" title="Other facts disagree with this one">
          <ul className="mt-1 space-y-0.5">
            {learning.conflicts.map((other, index) => (
              <li key={other}>
                <a className="link" href={'#memory?view=facts&entry=' + other}>
                  Conflicting fact {learning.conflicts!.length > 1 ? index + 1 : ''}
                </a>
              </li>
            ))}
          </ul>
        </Notice>
      )}

      <form
        className="space-y-3 rounded-xl border p-4"
        onSubmit={event => {
          event.preventDefault();
          void save(false);
        }}
      >
        <FormField
          label={item.retired ? 'Restore with this wording' : 'Correct it'}
          htmlFor="fact-text"
          hint="Your wording replaces what Nocheh learned. The earlier version stays in the history."
        >
          <Textarea
            id="fact-text"
            rows={4}
            maxLength={8000}
            value={text}
            dir="auto"
            onChange={event => {
              setText(event.target.value);
              command.clear();
            }}
          />
        </FormField>
        {conflict ? (
          <Notice
            tone="warn"
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  command.clear();
                  await refreshResources();
                  setAdopt(true);
                }}
              >
                Reload
              </Button>
            }
          >
            {CONFLICT_TEXT}
          </Notice>
        ) : (
          command.error && <Notice tone="bad">{command.error}</Notice>
        )}
        <div className="flex flex-wrap gap-2">
          <Action type="submit" busy={command.busy} disabled={!text.trim() || conflict || (!dirty && !item.retired)}>
            {item.retired ? 'Restore' : 'Save correction'}
          </Action>
          {dirty && (
            <Button variant="ghost" disabled={command.busy} onClick={() => setText(item.text)}>
              Undo changes
            </Button>
          )}
          {!item.retired && (
            <Button
              variant="destructive"
              className="sm:ml-auto"
              disabled={command.busy}
              onClick={() => void save(true)}
            >
              Retire
            </Button>
          )}
        </div>
      </form>

      <section>
        <h3 className="mb-2 text-sm font-semibold">Where it came from</h3>
        <EvidenceLinks sources={learning.evidence} />
      </section>

      <History id={item.id} first={versions} firstNext={firstNext} />
      <Technical value={item.provenance} />
    </div>
  );
}

function OriginalWording({id, versions}: {id: string; versions: Version[] | null}) {
  const inFirst = versions?.find(v => v.revision === 1);
  const original = useResource<{versions: Version[]}>(
    versions && !inFirst ? '/learned/' + id + '/history?before=2' : null,
  );
  const first = inFirst ?? original.data?.versions[0];
  return (
    <section className="rounded-xl bg-muted/70 p-4">
      <h3 className="text-sm font-medium text-muted-foreground">Originally learned as</h3>
      {first ? (
        <p className="mt-1 text-sm break-words" dir="auto">
          {first.text}
        </p>
      ) : original.error ? (
        <p className="mt-1 text-sm text-muted-foreground">Couldn’t load the original wording.</p>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">Loading…</p>
      )}
    </section>
  );
}

function History({id, first, firstNext}: {id: string; first: Version[] | null; firstNext: number | null}) {
  const [before, setBefore] = useState<number[]>([]);
  // The first page comes with the fact itself; only older pages are read separately.
  const older = useResource<{versions: Version[]; next: number | null}>(
    before.length ? '/learned/' + id + '/history?before=' + before.at(-1) : null,
  );
  const versions = before.length ? (older.data?.versions ?? null) : first;
  const next = before.length ? (older.data?.next ?? null) : firstNext;
  const items = versions ?? [];
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">History</h3>
      {older.error && !versions && <p className="text-sm text-muted-foreground">Couldn’t load the history.</p>}
      {!versions && !older.error && <LoadingRows rows={2} />}
      {versions && (
        <ol className="space-y-3 border-l pl-4">
          {items.map(version => (
            <li key={version.revision} className="relative">
              <span
                aria-hidden
                className="absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-background bg-input"
              />
              <p className="text-xs text-muted-foreground">
                Version {version.revision} · {authorLabel(version.author)} · {when(version.created_at)}
                {version.retired ? ' · retired' : ''}
              </p>
              <p className="mt-0.5 text-sm break-words" dir="auto">
                {version.text}
              </p>
            </li>
          ))}
        </ol>
      )}
      {(before.length > 0 || next) && (
        <div className="mt-3 flex gap-2">
          {before.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setBefore(stack => stack.slice(0, -1))}>
              Newer
            </Button>
          )}
          {next && (
            <Button variant="outline" size="sm" onClick={() => setBefore(stack => [...stack, next])}>
              Older
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
