/**
 * Memory › People: the people Nocheh knows and what it knows about each: what long-term memory learned, then what
 * Nocheh saved itself, with how they relate and which chats may use a fact about them.
 */
import {useState, type ReactNode} from 'react';
import {ChevronRight, Pencil, Share2, UserRound} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Avatar, AvatarFallback} from '@/components/ui/avatar';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Textarea} from '@/components/ui/textarea';
import {factsReasonText, type FactsPage} from '../../lib/memory-sources';
import {useParam} from '../../lib/navigation';
import {OriginalNames, sentAt} from '../../lib/originals';
import {href, setParams} from '../../lib/routes';
import {refreshResources, useResource} from '../../lib/resource';
import {SearchField} from '../../ui/toolbar';
import {Action} from '../../ui/action';
import {Details, Technical} from '../../ui/details';
import {FormField, Segmented} from '../../ui/form';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {Drawer, useFeedback} from '../../ui/overlay';
import {List, RowName} from '../../ui/list';
import {many} from '../../ui/tree';
import {useFactsLearning} from './facts-learning';
import {FactButtons, useFactEditing} from './longterm-facts';
import {
  CONFLICT_TEXT,
  certainty,
  EvidenceLinks,
  useChats,
  useCommand,
  useCursorPages,
  useDebounced,
  useTableRows,
} from './shared';

type Entity = {
  id: string;
  kind: 'person' | 'project';
  name: string;
  state: 'active' | 'merged' | 'rejected';
  project_id: string | null;
  merged_into: string | null;
  revision: number;
  /** The owner set this name, so everyone reads it: groups, members and memory. */
  people_name?: true;
  /** This person is the owner: groups and members hear the owner by this name once the owner sets it. */
  owner?: true;
};
/** The owner's private note about a person: only the owner reads it. */
type PrivateNote = {note: string; revision: number};
type Claim = {
  id: string;
  subject_entity_id: string;
  object_entity_id: string | null;
  predicate: string;
  revision: number;
  content: string;
  relationship_kind: string | null;
  attribution: 'direct' | 'reported' | 'inferred';
  uncertainty: string;
  author: string;
  retired: boolean;
  evidence: {id: string}[];
  created_at: string;
};
type Grant = {
  id: string;
  destination: string;
  fact_id: string;
  fact_revision: number;
  state: string;
  revision: number;
  wording: string | null;
  expires_at: string | null;
  suspended_reason?: string | null;
};

const attributionLabel: Record<string, string> = {
  direct: 'Said by them',
  reported: 'Said by someone else',
  inferred: 'Nocheh’s guess',
};
const relationshipLabel: Record<string, string> = {
  contextual: 'Related',
  participates: 'Takes part in',
  responsible: 'Responsible for',
  depends_on: 'Depends on',
  associated: 'Associated with',
};
const words = (value: string) => value.replace(/_/g, ' ');

/** Names of people and projects by id, for relationships that point at someone else. */
function useNames() {
  const {data} = useResource<{entities: Entity[]}>('/entities?state=all&after=', 60000);
  return (id: string | null | undefined) => data?.entities.find(entity => entity.id === id)?.name ?? null;
}

export function People() {
  const person = useParam('person');
  const [typed, setTyped] = useState('');
  const query = useDebounced(typed.trim());
  const paging = useCursorPages(query);
  const list = useResource<{entities: Entity[]; next: string | null}>(
    '/entities?' + new URLSearchParams({kind: 'person', q: query, after: paging.after, state: 'active'}),
    30000,
  );
  const suggestions = useResource<{suggestions: {id: string}[]; next: string | null}>(
    '/entities/suggestions?after=',
    60000,
  );
  const waiting = suggestions.data?.suggestions.length ?? 0;
  const people = list.data?.entities ?? [];
  const renamed = people.filter(entity => entity.people_name);
  // The owner first, then everyone by name.
  const sorted = [...people].sort((a, b) => Number(!!b.owner) - Number(!!a.owner) || a.name.localeCompare(b.name));
  const {shown, pager} = useTableRows(sorted, paging, list.data?.next, query);

  return (
    <>
      {waiting > 0 && (
        <Notice
          tone="warn"
          title={
            waiting === 1
              ? 'Nocheh isn’t sure about one name'
              : `Nocheh isn’t sure about ${suggestions.data?.next ? 'more than ' + waiting : waiting} names`
          }
          action={
            <a
              href="#inbox?filter=entity"
              className="inline-flex h-8 items-center rounded-lg border border-input bg-card px-2.5 text-sm font-medium text-foreground hover:bg-accent/50"
            >
              Review in Inbox
            </a>
          }
        >
          Confirm whether they are the same person before Nocheh links them.
        </Notice>
      )}
      <RenamedNotice names={renamed.map(entity => entity.name)} />
      <FormField label="Search people" htmlFor="people-search" className="max-w-md">
        <SearchField
          id="people-search"
          placeholder="Name"
          value={typed}
          onChange={event => setTyped(event.target.value)}
        />
      </FormField>
      <Section>
        {list.error && <LoadError className="m-4" what="people" onRetry={() => void refreshResources()} />}
        {!list.data && !list.error ? (
          <LoadingRows rows={4} />
        ) : list.data && people.length === 0 ? (
          <EmptyState icon={UserRound} title={query ? 'No one by that name' : 'No people yet'}>
            {query
              ? 'Try part of the name.'
              : 'People appear here when Nocheh learns about them from chats it may learn from.'}
          </EmptyState>
        ) : (
          <Table aria-label="People">
            <TableHeader className="sr-only">
              <TableRow>
                <TableHead scope="col">Person</TableHead>
                <TableHead scope="col" className="w-8">
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map(entity => (
                <TableRow
                  key={entity.id}
                  onClick={() => setParams({person: entity.id})}
                  className="cursor-pointer transition-colors hover:bg-accent/60"
                >
                  <TableCell className="align-middle">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Avatar aria-hidden className="size-7">
                        <AvatarFallback className="text-xs font-medium">
                          {entity.name.trim().slice(0, 1).toUpperCase() || '?'}
                        </AvatarFallback>
                      </Avatar>
                      <RowName className="min-w-0 truncate">{entity.name}</RowName>
                      {entity.owner && (
                        <StatusBadge tone="accent" title="This is you.">
                          You
                        </StatusBadge>
                      )}
                      {entity.people_name && (
                        <Badge variant="secondary" title="Everyone sees this name.">
                          Name you set
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="w-8 align-middle">
                    <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pager
          {...pager}
          summary={
            !list.data || paging.page > 0
              ? undefined
              : list.data.next
                ? `More than ${people.length} people. Search to find one by name.`
                : many(people.length, 'person', 'people')
          }
        />
      </Section>
      <PersonDrawer id={person} onClose={() => setParams({person: null})} />
    </>
  );
}

function PersonDrawer({id, onClose}: {id: string | null; onClose: () => void}) {
  const detail = useResource<{
    entity: Entity;
    claims: Claim[];
    bindings: unknown[];
    partial: boolean;
    note?: PrivateNote;
  }>(id ? '/entities/' + id : null);
  const entity = detail.data?.entity;
  return (
    <Drawer open={!!id} onOpenChange={open => !open && onClose()} title={entity?.name ?? 'Person'} wide>
      {detail.error && <LoadError what="this person" onRetry={() => void refreshResources()} />}
      {!detail.data && !detail.error && <LoadingRows rows={4} />}
      {detail.data && entity && (
        // Every claim's originals are named with one lookup for the whole panel.
        <OriginalNames ids={detail.data.claims.flatMap(claim => claim.evidence.map(source => source.id))}>
          <PersonDetail key={entity.id} entity={entity} claims={detail.data.claims} data={detail.data} />
        </OriginalNames>
      )}
    </Drawer>
  );
}

function PersonDetail({
  entity,
  claims,
  data,
}: {
  entity: Entity;
  claims: Claim[];
  data: {partial: boolean; bindings: unknown[]; note?: PrivateNote};
}) {
  const names = useNames();
  const grants = useResource<{grants: Grant[]}>('/memory-access/grants?after=', 30000);
  const learning = useFactsLearning();
  const facts = claims.filter(claim => !claim.object_entity_id);
  const relationships = claims.filter(claim => claim.object_entity_id);
  const sharedFor = (claim: Claim) =>
    (grants.data?.grants ?? []).filter(
      grant => grant.fact_id === claim.id && ['active', 'suspended'].includes(grant.state),
    );

  const off = learning.data?.enabled === false;

  return (
    <div className="space-y-6">
      <NameEditor entity={entity} mergedInto={names(entity.merged_into)} />
      {entity.state === 'active' && data.note && (
        <NoteEditor key={data.note.revision} entity={entity} saved={data.note} />
      )}
      {entity.state === 'active' && <PersonLongTermFacts entity={entity} />}

      {claims.length > 0 && (
        <Details
          open={learning.data?.enabled}
          summary={`Saved by Nocheh itself (${[
            facts.length > 0 && many(facts.length, 'fact'),
            relationships.length > 0 && many(relationships.length, 'relationship'),
          ]
            .filter(Boolean)
            .join(', ')})`}
        >
          <div className="space-y-4">
            {off && (
              <p className="text-sm text-muted-foreground">
                Facts learning is off, so this list doesn’t grow. Long-term memory keeps learning.
              </p>
            )}
            {facts.length > 0 && (
              <List bordered aria-label="Saved facts">
                {facts.map(claim => (
                  <ClaimItem key={claim.id + ':' + claim.revision} claim={claim} grants={sharedFor(claim)} shareable />
                ))}
              </List>
            )}
            {relationships.length > 0 && (
              <section>
                <h3 className="mb-2 text-sm font-semibold">Relationships</h3>
                <List bordered>
                  {relationships.map(claim => {
                    const outgoing = claim.subject_entity_id === entity.id;
                    const other = names(outgoing ? claim.object_entity_id : claim.subject_entity_id);
                    return (
                      <ClaimItem
                        key={claim.id + ':' + claim.revision}
                        claim={claim}
                        grants={[]}
                        heading={
                          <>
                            {claim.relationship_kind
                              ? (relationshipLabel[claim.relationship_kind] ?? words(claim.relationship_kind))
                              : words(claim.predicate)}
                            {' · '}
                            {other ?? 'someone else'}
                          </>
                        }
                      />
                    );
                  })}
                </List>
              </section>
            )}
            {data.partial && <Notice>Only the first 200 facts are shown.</Notice>}
            {grants.error && (
              <p className="text-sm text-muted-foreground">Couldn’t check which chats may use these facts.</p>
            )}
          </div>
        </Details>
      )}

      <MergePerson entity={entity} />
      <Technical value={{entity, bindings: data.bindings}} />
    </div>
  );
}

/** How many of a person's newest long-term facts the panel shows; the rest are a link away. */
const PERSON_FACTS = 5;

/** What long-term memory learned about this person, newest first: the facts replies read. Hide and Correct work as on
 *  Memory › Facts (ADR-0423). */
function PersonLongTermFacts({entity}: {entity: Entity}) {
  const page = useResource<FactsPage>(
    '/memory/facts?' + new URLSearchParams({chat: '', person: entity.id, after: ''}),
    60000,
  );
  const editing = useFactEditing();
  const facts = (page.data?.facts ?? []).slice(0, PERSON_FACTS);
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">What long-term memory learned</h3>
      {page.error && !page.data ? (
        <LoadError what="long-term facts" error={page.error} onRetry={() => void refreshResources()} />
      ) : !page.data ? (
        <LoadingRows rows={2} />
      ) : facts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{factsReasonText(page.data.reason, 'list')}</p>
      ) : (
        <ul aria-label="Long-term facts" className="space-y-3">
          {facts.map(fact => (
            <li key={fact.id} className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p dir="auto" className="break-words text-sm">
                  {fact.text}
                </p>
                <p className="text-xs text-muted-foreground">{sentAt(fact.learned_at)}</p>
              </div>
              <FactButtons fact={fact} editing={editing} />
            </li>
          ))}
        </ul>
      )}
      <a className="mt-2 block text-sm link" href={href('memory', {view: 'facts', about: entity.id})}>
        Everything long-term memory learned about {entity.name}
      </a>
      {editing.dialog}
    </section>
  );
}

const SHOWN_NAME =
  'Everyone sees this name: in groups, to members, and in memory. Use the private note for anything only for you.';
const RENAMED_SEEN = 'nocheh.people.renamed-notice';

/** Once: the names the owner set, which everyone now reads (ADR-0274). Dismissed for this browser. */
function RenamedNotice({names}: {names: string[]}) {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(RENAMED_SEEN) === '1';
    } catch {
      return false;
    }
  });
  if (hidden || names.length === 0) return null;
  return (
    <Notice
      tone="info"
      title="Names you set are shown to everyone"
      action={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            try {
              localStorage.setItem(RENAMED_SEEN, '1');
            } catch {
              // Private windows may block storage; the notice just hides for now.
            }
            setHidden(true);
          }}
        >
          Got it
        </Button>
      }
    >
      Groups, members and memory now read these names instead of the person’s Telegram name: {names.join(', ')}. Check
      none of them is private. Move anything private to the person’s private note.
    </Notice>
  );
}

/** The owner's private note about a person: only the owner reads it, and Nocheh uses it only in the owner's private chat. */
function NoteEditor({entity, saved}: {entity: Entity; saved: PrivateNote}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [note, setNote] = useState(saved.note);
  return (
    <form
      className="space-y-2"
      onSubmit={async event => {
        event.preventDefault();
        if (
          await command.run('/entities/' + entity.id + '/note', {
            note: note.trim(),
            expected_revision: saved.revision,
          })
        )
          feedback.toast(note.trim() ? 'Note saved.' : 'Note cleared.');
      }}
    >
      <FormField
        label="Private note"
        htmlFor="person-note"
        hint="Only you see this. Nocheh uses it only in your private chat, never in groups, with members or in memory."
        error={command.error}
      >
        <Textarea
          id="person-note"
          value={note}
          maxLength={4000}
          rows={3}
          onChange={event => setNote(event.target.value)}
        />
      </FormField>
      <Action
        variant="outline"
        type="submit"
        size="sm"
        busy={command.busy}
        disabled={note.trim() === saved.note.trim()}
      >
        Save note
      </Action>
    </form>
  );
}

function NameEditor({entity, mergedInto}: {entity: Entity; mergedInto: string | null}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(entity.name);
  if (entity.state === 'merged')
    return (
      <Notice
        tone="info"
        title={`Merged into ${mergedInto ?? 'another person'}`}
        action={
          <Action
            variant="outline"
            size="sm"
            busy={command.busy}
            onClick={async () => {
              if (await command.run('/entities/' + entity.id + '/unmerge', {expected_revision: entity.revision}))
                feedback.toast('Merge undone.');
            }}
          >
            Undo merge
          </Action>
        }
      >
        {command.error || 'Facts about this name are shown under that person.'}
      </Notice>
    );
  if (!editing)
    return (
      <div className="space-y-1">
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          <Pencil aria-hidden /> Rename
        </Button>
        {/* Where the name comes from, and for the owner that others hear it (ADR-0318, ADR-0328). */}
        <p className="text-sm text-muted-foreground">
          {entity.people_name ? SHOWN_NAME : 'From Telegram.' + (entity.owner ? ' Others hear this name.' : '')}
        </p>
      </div>
    );
  return (
    <form
      className="space-y-2"
      onSubmit={async event => {
        event.preventDefault();
        if (
          await command.run('/entities/' + entity.id + '/rename', {
            name: name.trim(),
            expected_revision: entity.revision,
          })
        ) {
          setEditing(false);
          feedback.toast('Name saved.');
        }
      }}
    >
      <FormField label="Name" htmlFor="person-name" hint={SHOWN_NAME} error={command.error}>
        <Input
          id="person-name"
          value={name}
          maxLength={200}
          onChange={event => setName(event.target.value)}
          autoFocus
        />
      </FormField>
      <div className="flex gap-2">
        <Action
          type="submit"
          size="sm"
          busy={command.busy}
          // A name Nocheh took from Telegram can be kept as it is: saving it makes it the name everyone reads.
          disabled={!name.trim() || (name.trim() === entity.name && !!entity.people_name)}
        >
          Save name
        </Action>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setEditing(false);
            setName(entity.name);
            command.clear();
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ClaimItem({
  claim,
  grants,
  heading,
  shareable,
}: {
  claim: Claim;
  grants: Grant[];
  heading?: ReactNode;
  shareable?: boolean;
}) {
  const [mode, setMode] = useState<'view' | 'edit' | 'share'>('view');
  const sure = certainty[claim.uncertainty];
  return (
    <li className="px-4 py-3">
      {heading && <p className="mb-1 text-sm font-medium text-muted-foreground">{heading}</p>}
      <p className="text-sm break-words" dir="auto">
        {claim.content}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {claim.author === 'owner' ? (
          <StatusBadge tone="accent">Corrected by you</StatusBadge>
        ) : (
          sure && <StatusBadge tone={sure.tone}>{sure.label}</StatusBadge>
        )}
        <Badge variant="secondary">{attributionLabel[claim.attribution] ?? words(claim.attribution)}</Badge>
      </div>
      <EvidenceLinks sources={claim.evidence} className="mt-2" />
      {mode === 'view' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setMode('edit')}>
            <Pencil aria-hidden /> Correct
          </Button>
          {shareable && (
            <Button variant="outline" size="sm" onClick={() => setMode('share')}>
              <Share2 aria-hidden /> Let a chat use it
            </Button>
          )}
        </div>
      )}
      {mode === 'edit' && <ClaimEditor claim={claim} shared={grants.length > 0} onDone={() => setMode('view')} />}
      {mode === 'share' && <ShareForm claim={claim} onDone={() => setMode('view')} />}
      {grants.length > 0 && mode === 'view' && <GrantList grants={grants} />}
      {claim.revision > 1 && mode === 'view' && <ClaimHistory claim={claim} />}
    </li>
  );
}

type ClaimVersion = {revision: number; content: string; author: string; retired: boolean; created_at: string};

/** Earlier wordings of a fact, read only when the owner opens them. */
function ClaimHistory({claim}: {claim: Claim}) {
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState<number[]>([claim.revision]);
  const page = useResource<{versions: ClaimVersion[]; next: number | null}>(
    open ? '/entities/claims/' + claim.id + '/history?before=' + before.at(-1) : null,
  );
  if (!open)
    return (
      <Button size="sm" variant="ghost" className="mt-2" onClick={() => setOpen(true)}>
        Earlier versions
      </Button>
    );
  const versions = page.data?.versions;
  return (
    <section className="mt-3 border-t pt-3">
      <h4 className="mb-2 text-sm font-medium text-muted-foreground">Earlier versions</h4>
      {page.error && !versions && <p className="text-sm text-muted-foreground">Couldn’t load earlier versions.</p>}
      {!versions && !page.error && <LoadingRows rows={2} />}
      {versions && !versions.length && (
        <p className="text-sm text-muted-foreground">No earlier versions you can see.</p>
      )}
      {versions && versions.length > 0 && (
        <ol className="space-y-2">
          {versions.map(version => (
            <li key={version.revision}>
              <p className="text-xs text-muted-foreground">
                Version {version.revision} · {version.author === 'owner' ? 'You' : 'Nocheh'} ·{' '}
                {new Date(version.created_at).toLocaleString()}
                {version.retired ? ' · retired' : ''}
              </p>
              <p className="mt-0.5 text-sm break-words" dir="auto">
                {version.content}
              </p>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-2 flex gap-2">
        {before.length > 1 && (
          <Button variant="outline" size="sm" onClick={() => setBefore(stack => stack.slice(0, -1))}>
            Newer
          </Button>
        )}
        {page.data?.next && (
          <Button variant="outline" size="sm" onClick={() => setBefore(stack => [...stack, page.data!.next!])}>
            Older
          </Button>
        )}
      </div>
    </section>
  );
}

/** Where a fact came from and who can read it without a share; readers null means only the owner (ADR-0242). */
type Audience = {
  claim_id: string;
  revision: number;
  sources: (string | null)[];
  private_sources: string[];
  owner_private: boolean;
  confirm_required: boolean;
  readers: {space: string; group: string | null} | null;
};

/** Plain names for the chats a fact came from, with the owner's own chat (or one of its topics) as "your private
 * chat". */
function useSourceNames() {
  const chats = useChats();
  return (spaces: (string | null)[]) =>
    spaces
      .map(space =>
        !space ? 'a chat Nocheh can’t place' : chats.find(space)?.owner ? 'your private chat' : chats.name(space),
      )
      .join(', ');
}

function ClaimEditor({claim, shared, onDone}: {claim: Claim; shared: boolean; onDone: () => void}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [content, setContent] = useState(claim.content);
  const [attribution, setAttribution] = useState(claim.attribution);
  const [uncertainty, setUncertainty] = useState(claim.uncertainty);
  const [kind, setKind] = useState(claim.relationship_kind ?? 'associated');
  const audience = useResource<Audience>('/entities/claims/' + claim.id + '/audience');
  const chats = useChats();
  const readers = audience.data?.readers;
  const save = async (retired: boolean) => {
    if (
      retired &&
      !(await feedback.confirm({
        title: 'Retire this?',
        body: 'Nocheh stops using it. Chats that were allowed to use it lose access.',
        confirm: 'Retire',
        danger: true,
      }))
    )
      return;
    const result = await command.run('/entities/claims/' + claim.id + '/correct', {
      content: content.trim(),
      attribution,
      uncertainty,
      retired,
      expected_revision: claim.revision,
      ...(claim.object_entity_id ? {relationship_kind: kind} : {}),
    });
    if (result) {
      feedback.toast(retired ? 'Retired.' : 'Correction saved.');
      onDone();
    }
  };
  const id = 'claim-' + claim.id.slice(0, 8);
  return (
    <form
      className="mt-3 space-y-3 border-t pt-3"
      onSubmit={event => {
        event.preventDefault();
        void save(false);
      }}
    >
      <FormField label="Wording" htmlFor={id + '-text'}>
        <Textarea
          id={id + '-text'}
          rows={3}
          maxLength={8000}
          value={content}
          dir="auto"
          onChange={event => setContent(event.target.value)}
        />
      </FormField>
      {audience.data && (
        <p className="text-xs text-muted-foreground">
          {'Who can read the new wording: ' +
            (readers ? 'everyone in ' + chats.name(readers.group ?? readers.space) : 'only you') +
            '.'}
          {shared && ' Chats you shared it with pause until you approve the new wording.'}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Who said it" htmlFor={id + '-who'}>
          <NativeSelect
            id={id + '-who'}
            value={attribution}
            onChange={event => setAttribution(event.target.value as Claim['attribution'])}
          >
            <NativeSelectOption value="direct">They said it themselves</NativeSelectOption>
            <NativeSelectOption value="reported">Someone else said it</NativeSelectOption>
            <NativeSelectOption value="inferred">Nocheh guessed it</NativeSelectOption>
          </NativeSelect>
        </FormField>
        <FormField label="How sure" htmlFor={id + '-sure'}>
          <NativeSelect id={id + '-sure'} value={uncertainty} onChange={event => setUncertainty(event.target.value)}>
            <NativeSelectOption value="explicit">Stated clearly</NativeSelectOption>
            <NativeSelectOption value="supported">Likely</NativeSelectOption>
            <NativeSelectOption value="uncertain">Unsure</NativeSelectOption>
          </NativeSelect>
        </FormField>
        {claim.object_entity_id && (
          <FormField label="Relationship" htmlFor={id + '-kind'}>
            <NativeSelect id={id + '-kind'} value={kind} onChange={event => setKind(event.target.value)}>
              {Object.entries(relationshipLabel).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
        )}
      </div>
      {command.error && (
        <Notice
          tone={command.error === CONFLICT_TEXT ? 'warn' : 'bad'}
          action={
            command.error === CONFLICT_TEXT && (
              <Button variant="outline" size="sm" onClick={() => void refreshResources()}>
                Reload
              </Button>
            )
          }
        >
          {command.error}
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Action type="submit" size="sm" busy={command.busy} disabled={!content.trim()}>
          Save correction
        </Action>
        <Button size="sm" variant="ghost" disabled={command.busy} onClick={onDone}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="destructive"
          className="ml-auto"
          disabled={command.busy}
          onClick={() => void save(true)}
        >
          Retire
        </Button>
      </div>
    </form>
  );
}

function ShareForm({claim, onDone}: {claim: Claim; onDone: () => void}) {
  const feedback = useFeedback();
  const command = useCommand();
  const chats = useChats();
  const [destination, setDestination] = useState('');
  const [wording, setWording] = useState(claim.content);
  const [length, setLength] = useState<'always' | 'until'>('always');
  const [until, setUntil] = useState('');
  const audience = useResource<Audience>('/entities/claims/' + claim.id + '/audience');
  const sourceNames = useSourceNames();
  const id = 'share-' + claim.id.slice(0, 8);
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  // Only a group or topic can be shared into. Every member of a group can read all of its topics, so the whole group sees it.
  const groups = chats.items.filter(chat => chats.isGroup(chat.space_id));
  const seers = destination ? (chats.parentOf(destination) ?? destination) : '';
  const confirm = !!audience.data?.confirm_required;
  return (
    <form
      className="mt-3 space-y-3 border-t pt-3"
      onSubmit={async event => {
        event.preventDefault();
        if (
          confirm &&
          !(await feedback.confirm({
            title: 'Share something from a private chat?',
            body: `This fact comes from ${sourceNames(audience.data?.private_sources.length ? audience.data.private_sources : (audience.data?.sources ?? []))}. Everyone in ${chats.name(seers)} will see the wording below.`,
            confirm: 'Share it',
          }))
        )
          return;
        const result = await command.run('/memory-access/grants', {
          fact_id: claim.id,
          fact_revision: claim.revision,
          destination,
          wording: wording.trim(),
          ...(length === 'until' && until ? {expires_at: new Date(until + 'T23:59:59').toISOString()} : {}),
          ...(confirm ? {private_evidence_confirmed: true} : {}),
        });
        if (result) {
          feedback.toast(`${chats.name(destination)} may now use this.`);
          onDone();
        }
      }}
    >
      <p className="text-sm text-muted-foreground">
        Only the wording below is shared. The original messages stay private.
      </p>
      {audience.data && (
        <p className="text-sm">
          <span className="text-muted-foreground">Came from: </span>
          {sourceNames(audience.data.sources)}
        </p>
      )}
      <FormField
        label="Chat"
        htmlFor={id + '-chat'}
        hint={destination ? 'Who will see it: everyone in ' + chats.name(seers) + '.' : 'Groups and topics only.'}
      >
        <NativeSelect id={id + '-chat'} value={destination} onChange={event => setDestination(event.target.value)}>
          <NativeSelectOption value="">Choose a group or topic…</NativeSelectOption>
          {groups.map(chat => (
            <NativeSelectOption key={chat.space_id} value={chat.space_id}>
              {chats.name(chat.space_id)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="Wording the chat may use" htmlFor={id + '-text'}>
        <Textarea
          id={id + '-text'}
          rows={3}
          maxLength={12000}
          value={wording}
          dir="auto"
          onChange={event => setWording(event.target.value)}
        />
      </FormField>
      <div className="flex flex-wrap items-end gap-3">
        <Segmented
          label="How long"
          size="sm"
          value={length}
          onChange={setLength}
          options={[
            {value: 'always', label: 'Until I stop it'},
            {value: 'until', label: 'Until a date'},
          ]}
        />
        {length === 'until' && (
          <Input
            type="date"
            aria-label="Last day"
            className="w-44"
            min={tomorrow}
            value={until}
            onChange={event => setUntil(event.target.value)}
          />
        )}
      </div>
      {command.error && <Notice tone="bad">{command.error}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Action
          type="submit"
          size="sm"
          busy={command.busy}
          disabled={
            !destination || !wording.trim() || (length === 'until' && !until) || (!audience.data && !audience.error)
          }
        >
          Share
        </Action>
        <Button size="sm" variant="ghost" disabled={command.busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function GrantList({grants}: {grants: Grant[]}) {
  const feedback = useFeedback();
  const command = useCommand();
  const chats = useChats();
  return (
    <div className="mt-3 border-t pt-3">
      <ul className="space-y-2">
        {grants.map(grant => (
          <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="min-w-0">
              {chats.name(grant.destination)}
              <span className="text-muted-foreground">
                {grant.state === 'suspended'
                  ? grant.suspended_reason === 'private_evidence_unconfirmed'
                    ? ' · paused: it came from a private chat, share it again to confirm'
                    : ' · paused until you approve the new wording'
                  : grant.expires_at
                    ? ' · until ' + new Date(grant.expires_at).toLocaleDateString()
                    : ' · until you stop it'}
              </span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={command.busy}
              onClick={async () => {
                const ok = await feedback.confirm({
                  title: `Stop sharing with ${chats.name(grant.destination)}?`,
                  body: 'The chat can no longer use this fact. Messages already sent stay sent.',
                  confirm: 'Stop sharing',
                  danger: true,
                });
                if (
                  ok &&
                  (await command.run('/memory-access/grants/' + grant.id + '/revoke', {
                    expected_revision: grant.revision,
                  }))
                )
                  feedback.toast('Sharing stopped.');
              }}
            >
              Stop sharing
            </Button>
          </li>
        ))}
      </ul>
      {command.error && <p className="mt-2 text-xs text-destructive">{command.error}</p>}
    </div>
  );
}

function MergePerson({entity}: {entity: Entity}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [target, setTarget] = useState('');
  const people = useResource<{entities: Entity[]}>('/entities?kind=person&q=&after=&state=active', 60000);
  if (entity.state !== 'active') return null;
  const others = (people.data?.entities ?? []).filter(person => person.id !== entity.id);
  if (!others.length) return null;
  return (
    <Details summary="Same person as someone else?">
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Merge two names that are really one person. You can undo it later.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <FormField label="Merge into" htmlFor="merge-target" className="min-w-48 flex-1">
            <NativeSelect id="merge-target" value={target} onChange={event => setTarget(event.target.value)}>
              <NativeSelectOption value="">Choose a person…</NativeSelectOption>
              {others.map(person => (
                <NativeSelectOption key={person.id} value={person.id}>
                  {person.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
          <Action
            variant="destructive"
            busy={command.busy}
            disabled={!target}
            onClick={async () => {
              const into = others.find(person => person.id === target)?.name ?? 'that person';
              const ok = await feedback.confirm({
                title: `Merge ${entity.name} into ${into}?`,
                body: 'Nocheh will treat both names as one person.',
                confirm: 'Merge',
                danger: true,
              });
              if (
                ok &&
                (await command.run('/entities/' + entity.id + '/merge', {
                  target_id: target,
                  expected_revision: entity.revision,
                }))
              )
                feedback.toast('Merged.');
            }}
          >
            Merge
          </Action>
        </div>
        {command.error && <p className="text-xs text-destructive">{command.error}</p>}
      </div>
    </Details>
  );
}
