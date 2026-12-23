/**
 * Memory › Long-term › Facts: what long-term memory learned, newest first, in one chat or about one person, each with
 * where it came from; and how many facts name their exact messages (ADR-0261 step 4). The owner can hide a fact or correct
 * its words (ADR-0423); either keeps the old one under Clean up › Hidden facts.
 */
import {useState, type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Textarea} from '@/components/ui/textarea';
import {apiPost} from '../../lib/api';
import {useParam} from '../../lib/navigation';
import {setParams} from '../../lib/routes';
import {refreshResources, useResource} from '../../lib/resource';
import {
  coverageLine,
  factsReasonText,
  personOptions,
  factBadge,
  type Fact,
  type FactCoverage,
  type FactsPage,
  type Person,
} from '../../lib/memory-sources';
import {OriginalList, sentAt} from '../../lib/originals';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {Pager} from '../../ui/pager';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows} from '../../ui/states';
import {Dot} from '../../ui/status';
import {Dialog, useFeedback} from '../../ui/overlay';
import {ChatPicker} from '../chats/chat-picker';
import {errorWords, useCursorPages, useDebounced} from './shared';

const ROWS = 10;
/** How many tables of ROWS one server page of 25 makes. */
const PARTS = 3;

export function LongTermFacts() {
  const chat = useParam('chat') ?? '';
  const about = useParam('about') ?? '';
  const coverage = useResource<FactCoverage>('/memory/longterm/coverage', 60000);
  const [typed, setTyped] = useState('');
  const query = useDebounced(typed.trim());
  const people = useResource<{entities: Person[]}>(
    '/entities?' + new URLSearchParams({kind: 'person', q: query, after: '', state: 'active'}),
    60000,
  );
  // The person chosen (from People, say) is offered by name even when the first page of people doesn't hold them.
  const chosen = useResource<{entity: Person}>(about ? '/entities/' + about : null, 60000);
  const options = personOptions(people.data?.entities ?? [], chosen.data?.entity);
  const cursor = useCursorPages(chat + '\u0000' + about);
  const page = useResource<FactsPage>(
    '/memory/facts?' + new URLSearchParams({chat, person: about, after: cursor.after}),
    60000,
  );
  const counted = coverage.data?.coverage;
  const editing = useFactEditing();
  // The server hands facts 25 at a time; the table shows ROWS of them, so the page stays near one screen.
  const filter = chat + '\u0000' + about;
  const [part, setPart] = useState({filter, page: 0, index: 0});
  const facts = page.data?.facts ?? [];
  const parts = Math.max(1, Math.ceil(facts.length / ROWS));
  const index = part.filter === filter && part.page === cursor.page ? Math.min(part.index, parts - 1) : 0;
  const shown = facts.slice(index * ROWS, (index + 1) * ROWS);
  const turn = (older: boolean) => {
    if (older && index + 1 < parts) return setPart({filter, page: cursor.page, index: index + 1});
    if (!older && index > 0) return setPart({filter, page: cursor.page, index: index - 1});
    const next = cursor.page + (older ? 1 : -1);
    cursor.go(next, page.data?.next);
    // Stepping back lands on the last rows of the page before, which is where the owner came from.
    setPart({filter, page: next, index: older ? 0 : PARTS});
  };
  return (
    <Section>
      <SectionHeader
        title="Facts it learned"
        description="Newest first. Each fact links to the messages it came from. Hide a wrong fact or correct its words; the old one is kept under Clean up › Hidden facts."
      />
      <SectionBody className="space-y-4">
        {counted ? (
          <p className="text-sm" title="Exact: the fact names every message it came from.">
            {coverageLine(counted)}
          </p>
        ) : (
          coverage.data?.reason === 'unavailable' && (
            <p className="text-sm text-muted-foreground">{factsReasonText('unavailable', 'list')}</p>
          )
        )}
        <div className="grid items-start gap-3 sm:grid-cols-3">
          <ChatPicker
            label="In chat"
            value={chat ? [chat] : []}
            onChange={ids => setParams({chat: ids[0] ?? null}, true)}
            noOthersPrivate
            compact
          />
          <FormField label="Find a person" htmlFor="facts-person-search">
            <Input
              id="facts-person-search"
              type="search"
              aria-label="Search people"
              placeholder="Search people by name"
              value={typed}
              onChange={event => setTyped(event.target.value)}
            />
          </FormField>
          <FormField label="About person" htmlFor="facts-person">
            <NativeSelect
              id="facts-person"
              value={about}
              onChange={event => setParams({about: event.target.value}, true)}
            >
              <NativeSelectOption value="">Anyone</NativeSelectOption>
              {options.map(person => (
                <NativeSelectOption key={person.id} value={person.id}>
                  {person.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
        </div>
        {page.error && !page.data ? (
          <LoadError what="facts" error={page.error} onRetry={() => void refreshResources()} />
        ) : !page.data ? (
          <LoadingRows rows={3} />
        ) : (
          !facts.length && (
            <p className="text-sm text-muted-foreground">
              {factsReasonText(page.data.reason, 'list', !!page.data.next)}
            </p>
          )
        )}
      </SectionBody>
      {shown.length > 0 && (
        <Table stack aria-label="Facts">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Fact</TableHead>
              <TableHead scope="col">Learned</TableHead>
              <TableHead scope="col">Where it came from</TableHead>
              <TableHead scope="col">
                <span className="sr-only">Hide or correct</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map(fact => (
              <FactRow key={fact.id} fact={fact} editing={editing} />
            ))}
          </TableBody>
        </Table>
      )}
      <Pager
        page={cursor.page * PARTS + index}
        hasNext={index + 1 < parts || !!page.data?.next}
        onPage={next => turn(next > cursor.page * PARTS + index)}
        labels={['Newer', 'Older']}
      />
      {editing.dialog}
    </Section>
  );
}

/** Hide and Correct for long-term facts (ADR-0423), shared by Long-term › Facts and a person on People. */
export type FactEditing = {busy: string; hide: (fact: Fact) => void; correct: (fact: Fact) => void; dialog: ReactNode};

export function useFactEditing(): FactEditing {
  const feedback = useFeedback();
  const [busy, setBusy] = useState('');
  const [correcting, setCorrecting] = useState<Fact | null>(null);
  const hide = async (fact: Fact) => {
    setBusy(fact.id);
    try {
      await apiPost('/memory/facts/hide', {ids: [fact.id]});
      feedback.toast('Hidden. Replies don’t use it; bring it back from Clean up › Hidden facts.');
      void refreshResources();
    } catch (failure) {
      feedback.toast(errorWords(failure), 'bad');
    } finally {
      setBusy('');
    }
  };
  const dialog = (
    <Dialog
      open={!!correcting}
      onOpenChange={open => !open && setCorrecting(null)}
      title="Correct this fact"
      description="Write it as it should be. Replies use your words from now on; the old fact is kept under Clean up › Hidden facts."
    >
      {correcting && <CorrectForm key={correcting.id} fact={correcting} onDone={() => setCorrecting(null)} />}
    </Dialog>
  );
  return {busy, hide: fact => void hide(fact), correct: setCorrecting, dialog};
}

/** The Correct and Hide buttons of one fact. */
export function FactButtons({fact, editing}: {fact: Fact; editing: FactEditing}) {
  return (
    <div className="flex gap-2 sm:justify-end">
      <Button
        variant="outline"
        size="sm"
        disabled={!!editing.busy}
        onClick={() => editing.correct(fact)}
        aria-label={'Correct: ' + fact.text}
      >
        Correct
      </Button>
      <Action
        variant="outline"
        size="sm"
        busy={editing.busy === fact.id}
        disabled={!!editing.busy}
        onClick={() => editing.hide(fact)}
        aria-label={'Hide: ' + fact.text}
      >
        Hide
      </Action>
    </div>
  );
}

function CorrectForm({fact, onDone}: {fact: Fact; onDone: () => void}) {
  const feedback = useFeedback();
  const [text, setText] = useState(fact.text);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const words = text.trim();
  const save = async () => {
    if (!words || words.length > 2000) return setProblem('Write the fact in 1 to 2000 characters.');
    setBusy(true);
    setProblem('');
    try {
      await apiPost('/memory/facts/correct', {id: fact.id, text: words});
      feedback.toast('Corrected. Replies use your words from now on.');
      void refreshResources();
      onDone();
    } catch (failure) {
      setProblem(errorWords(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <FormField label="Fact" htmlFor="correct-fact-text" error={problem}>
        <Textarea
          id="correct-fact-text"
          dir="auto"
          rows={4}
          value={text}
          onChange={event => {
            setText(event.target.value);
            setProblem('');
          }}
        />
      </FormField>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Action type="submit" busy={busy} disabled={!words || words === fact.text.trim()}>
          Save correction
        </Action>
      </div>
    </form>
  );
}

/** One fact as a table row: its words, when it was learned and how its source is known, and its originals. On a
 *  phone the cells stack. */
function FactRow({fact, editing}: {fact: Fact; editing: FactEditing}) {
  const badge = factBadge(fact);
  return (
    <TableRow>
      <TableCell dir="auto" className="stacked:w-full break-words sm:w-[38%]">
        {fact.text}
      </TableCell>
      <TableCell className="stacked:w-full space-y-1 text-xs text-muted-foreground sm:w-44">
        <p>{sentAt(fact.learned_at)}</p>
        {badge && (
          <p className="flex items-center gap-1.5">
            <Dot tone={badge.tone} />
            {badge.label}
          </p>
        )}
      </TableCell>
      <TableCell className="stacked:w-full">
        <OriginalList originals={fact.originals} more={fact.more} label="Where it came from" />
      </TableCell>
      <TableCell className="stacked:w-full sm:w-48 sm:text-right">
        <FactButtons fact={fact} editing={editing} />
      </TableCell>
    </TableRow>
  );
}
