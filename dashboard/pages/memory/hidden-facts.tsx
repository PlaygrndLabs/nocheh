/**
 * Memory › Facts › Hidden: facts a clean-up hid (ADR-0298, ADR-0299) or the owner hid or corrected (ADR-0423). They are
 * kept, never deleted, and Bring back makes one visible again, with its group copies. Nocheh's own clean-up is switched
 * here, beside what it hides; Honcho's own is on Long-term memory.
 */
import {useState, type ReactNode} from 'react';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {apiPost} from '../../lib/api';
import {factsReasonText, type FactsReason} from '../../lib/memory-sources';
import {sentAt} from '../../lib/originals';
import {refreshResources, useResource} from '../../lib/resource';
import {Action} from '../../ui/action';
import {Pager} from '../../ui/pager';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {HideUnusedRow} from './retire-old-facts';
import {errorWords, FactsBar, useCursorPages, useTableRows} from './shared';

export type HiddenFact = {
  id: string;
  text: string;
  about: string | null;
  where: 'everywhere' | 'group';
  reason: 'replaced' | 'unused' | 'owner' | 'corrected';
  hidden_at: string | null;
  learned_at: string;
};
type HiddenPage = {facts: HiddenFact[]; next: string | null; reason?: FactsReason};

const why = {
  replaced: 'A newer fact replaced it',
  unused: 'Not used for the days you set',
  owner: 'You hid it',
  corrected: 'You corrected it',
};

export function HiddenFacts({choice}: {choice: ReactNode}) {
  const cursor = useCursorPages('hidden');
  const page = useResource<HiddenPage>('/memory/hidden?' + new URLSearchParams({after: cursor.after}), 60000);
  const feedback = useFeedback();
  const [busy, setBusy] = useState('');
  const {shown: facts, pager} = useTableRows(page.data?.facts ?? [], cursor, page.data?.next, 'hidden');
  const bringBack = async (fact: HiddenFact) => {
    setBusy(fact.id);
    try {
      await apiPost('/memory/hidden/restore', {ids: [fact.id]});
      feedback.toast('Brought back. Replies can use it again.');
      void refreshResources();
    } catch (failure) {
      feedback.toast(errorWords(failure), 'bad');
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <FactsBar choice={choice} />
      <Section>
        <SectionHeader
          title="Hidden facts"
          description="Hidden by a clean-up, or by you. Replies don’t use them. They are kept, so you can bring one back."
        />
        <div className="border-b">
          <HideUnusedRow />
        </div>
        {page.error && !page.data ? (
          <SectionBody>
            <LoadError what="hidden facts" error={page.error} onRetry={() => void refreshResources()} />
          </SectionBody>
        ) : !page.data ? (
          <LoadingRows rows={2} />
        ) : (
          !facts.length && (
            <SectionBody>
              <p className="text-sm text-muted-foreground">
                {page.data.reason ? factsReasonText(page.data.reason, 'list') : 'Nothing is hidden.'}
              </p>
            </SectionBody>
          )
        )}
        {facts.length > 0 && (
          <Table stack aria-label="Hidden facts">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Fact</TableHead>
                <TableHead scope="col">Why hidden</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Bring back</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {facts.map(fact => (
                <TableRow key={fact.id}>
                  <TableCell dir="auto" className="stacked:w-full break-words sm:w-[46%]">
                    {fact.text}
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {[
                        fact.about,
                        fact.where === 'group' ? 'In a group’s memory' : null,
                        'Learned ' + sentAt(fact.learned_at),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </TableCell>
                  <TableCell className="stacked:flex-1 text-xs text-muted-foreground">
                    <p>{why[fact.reason]}</p>
                    {fact.hidden_at && <p>Hidden {sentAt(fact.hidden_at)}</p>}
                  </TableCell>
                  <TableCell className="stacked:ml-auto sm:text-right">
                    <Action
                      variant="outline"
                      size="sm"
                      busy={busy === fact.id}
                      disabled={!!busy}
                      onClick={() => void bringBack(fact)}
                    >
                      Bring back
                    </Action>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pager {...pager} labels={['Newer', 'Older']} />
      </Section>
    </>
  );
}
