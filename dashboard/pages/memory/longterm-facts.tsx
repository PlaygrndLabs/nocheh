/**
 * Memory › Facts › In use: what long-term memory learned, newest first, in one chat or about one person, each with where
 * it came from; and how many facts name their exact messages (ADR-0261 step 4). The owner can hide a fact or correct its
 * words (ADR-0423); either keeps the old one under Hidden.
 */
import {useState, type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Textarea} from '@/components/ui/textarea';
import {apiPost} from '../../lib/api';
import {useParam} from '../../lib/navigation';
import {setParams} from '../../lib/routes';
import {refreshResources, useResource} from '../../lib/resource';
import {
  coverageLine,
  factsReasonText,
  factBadge,
  type Fact,
  type FactCoverage,
  type FactsPage,
  type Original,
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
import {PersonPicker, usePersonName} from './person-picker';
import {errorWords, FactsBar, useChats, useCursorPages, useTableRows} from './shared';

export function LongTermFacts({choice}: {choice: ReactNode}) {
  const chat = useParam('chat') ?? '';
  const about = useParam('about') ?? '';
  const chats = useChats();
  const person = usePersonName(about);
  const coverage = useResource<FactCoverage>('/memory/longterm/coverage', 60000);
  const filter = chat + '\u0000' + about;
  const cursor = useCursorPages(filter);
  const page = useResource<FactsPage>(
    '/memory/facts?' + new URLSearchParams({chat, person: about, after: cursor.after}),
    60000,
  );
  const counted = coverage.data?.coverage;
  const editing = useFactEditing();
  const {shown, pager} = useTableRows(page.data?.facts ?? [], cursor, page.data?.next, filter);
  // Storage counts every fact, never one chat's or one person's, so a narrowed list says what it is about instead.
  const title =
    chat || about
      ? `Facts${about ? ' about ' + (person ?? '…') : ''}${chat ? ' from ' + chats.name(chat) : ''}, newest first`
      : counted
        ? `${counted.total.toLocaleString()} ${counted.total === 1 ? 'fact' : 'facts'}, newest first`
        : 'Facts, newest first';
  return (
    <>
      <FactsBar choice={choice}>
        <div className="grid items-end gap-3 sm:grid-cols-2 md:w-130">
          <ChatPicker
            label="In chat"
            value={chat ? [chat] : []}
            onChange={ids => setParams({chat: ids[0] ?? null}, true)}
            noOthersPrivate
            compact
          />
          <PersonPicker
            id="facts-person"
            label="About person"
            value={about}
            onChange={id => setParams({about: id}, true)}
          />
        </div>
      </FactsBar>
      <Section aria-label="Facts in use">
        <SectionHeader title={title} description="Replies use these. Hide a wrong one, or correct its words." />
        {page.error && !page.data ? (
          <SectionBody>
            <LoadError what="facts" error={page.error} onRetry={() => void refreshResources()} />
          </SectionBody>
        ) : !page.data ? (
          <LoadingRows rows={3} />
        ) : (
          !shown.length && (
            <SectionBody>
              <p className="text-sm text-muted-foreground">
                {factsReasonText(page.data.reason, 'list', !!page.data.next)}
              </p>
            </SectionBody>
          )
        )}
        {shown.length > 0 && (
          <Table stack="wide" aria-label="Facts">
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
          {...pager}
          labels={['Newer', 'Older']}
          summary={
            counted && (
              <span title="Exact: the fact names every message it came from. The count is of every fact in use.">
                Sources: {coverageLine(counted)}
              </span>
            )
          }
        />
        {editing.dialog}
      </Section>
    </>
  );
}

/** Hide and Correct for long-term facts (ADR-0423), shared by Memory › Facts and a person on People. */
export type FactEditing = {busy: string; hide: (fact: Fact) => void; correct: (fact: Fact) => void; dialog: ReactNode};

export function useFactEditing(): FactEditing {
  const feedback = useFeedback();
  const [busy, setBusy] = useState('');
  const [correcting, setCorrecting] = useState<Fact | null>(null);
  const hide = async (fact: Fact) => {
    setBusy(fact.id);
    try {
      await apiPost('/memory/facts/hide', {ids: [fact.id]});
      feedback.toast('Hidden. Replies don’t use it. Bring it back from Facts › Hidden.');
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
      description="Write it as it should be. Replies use your words from now on; the old fact is kept under Facts › Hidden."
    >
      {correcting && <CorrectForm key={correcting.id} fact={correcting} onDone={() => setCorrecting(null)} />}
    </Dialog>
  );
  return {busy, hide: fact => void hide(fact), correct: setCorrecting, dialog};
}

/** The Correct and Hide buttons of one fact. */
export function FactButtons({fact, editing}: {fact: Fact; editing: FactEditing}) {
  return (
    <div className="flex gap-2 sm:justify-end stacked:justify-start">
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

/** One fact as a table row: its words, when it was learned and how its source is known, and its originals. Without room
 *  for the columns, as on a phone, the cells stack. */
function FactRow({fact, editing}: {fact: Fact; editing: FactEditing}) {
  const badge = factBadge(fact);
  return (
    <TableRow>
      <TableCell dir="auto" className="stacked:w-full break-words sm:w-[38%]">
        {fact.text}
      </TableCell>
      <TableCell className="space-y-1 text-xs text-muted-foreground stacked:flex stacked:w-full stacked:flex-wrap stacked:gap-x-3 stacked:space-y-0 sm:w-48">
        <p>{sentAt(fact.learned_at)}</p>
        {badge && (
          <p className="flex items-center gap-1.5">
            <Dot tone={badge.tone} />
            {badge.label}
          </p>
        )}
      </TableCell>
      <TableCell className="stacked:w-full">
        <Sources originals={fact.originals} more={fact.more} />
      </TableCell>
      <TableCell className="stacked:w-full sm:w-48">
        <FactButtons fact={fact} editing={editing} />
      </TableCell>
    </TableRow>
  );
}

/** Where a fact came from: the first message, and the others once asked for, so a much repeated fact stays one row. */
function Sources({originals, more}: {originals: Original[]; more: number}) {
  const [all, setAll] = useState(false);
  const rest = originals.length - 1;
  if (all || rest < 1) return <OriginalList originals={originals} more={more} label="Where it came from" />;
  return (
    <>
      <OriginalList originals={originals.slice(0, 1)} label="Where it came from" />
      <Button variant="link" size="xs" className="h-6 px-0 text-muted-foreground" onClick={() => setAll(true)}>
        and {(rest + more).toLocaleString()} more
      </Button>
    </>
  );
}
