/** Everything waiting for the owner's yes or no, newest first. */
import {useState} from 'react';
import {CheckCircle2} from 'lucide-react';
import {useParam} from '../../lib/navigation';
import {refreshResources, useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import type {DecisionKind} from '../../lib/supervision';
import {ChoiceChips} from '../../ui/choice';
import {List, ListRow} from '../../ui/list';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useDecisionLine} from './decision-lines';
import {byNewest, decisionKinds, fromNow, fullTime, kindNames, stateLabel, type DecisionList} from './shared';

const ordinary = new Set(['proposed', 'pending', 'review']);

export function Waiting() {
  const raw = useParam('filter');
  const filter = decisionKinds.includes(raw as DecisionKind) ? (raw as DecisionKind) : null;
  return <WaitingList key={filter ?? 'all'} filter={filter} />;
}

function WaitingList({filter}: {filter: DecisionKind | null}) {
  const [cursors, setCursors] = useState<string[]>(['']);
  const query = new URLSearchParams({limit: '100'});
  if (filter) query.set('kind', filter);
  if (cursors.at(-1)) query.set('after', cursors.at(-1)!);
  const list = useResource<DecisionList>('/decisions?' + query, 15000);
  const line = useDecisionLine();
  const totals = list.data?.totals ?? {};
  const all = decisionKinds.reduce((sum, kind) => sum + (totals[kind] ?? 0), 0);
  const items = [...(list.data?.items ?? [])].sort(byNewest);

  const chips: {value: DecisionKind | 'all'; label: string; count: number}[] = [
    {value: 'all', label: 'All', count: all},
    ...decisionKinds
      .filter(kind => (totals[kind] ?? 0) > 0 || kind === filter)
      .map(kind => ({value: kind, label: kindNames[kind], count: totals[kind] ?? 0})),
  ];

  return (
    <div className="space-y-4">
      {list.data && all > 0 && chips.length > 2 && (
        <ChoiceChips
          size="sm"
          label="Show"
          value={filter ?? 'all'}
          options={chips}
          onChange={value => setParams({filter: value === 'all' ? null : value})}
        />
      )}

      {list.error && <LoadError what="what’s waiting" onRetry={() => void refreshResources()} />}
      {list.data?.state === 'partial' && (
        <Notice tone="warn" title="Some things couldn’t be checked">
          This list may be missing items. It fills in when everything answers again.
        </Notice>
      )}

      <Section>
        {!list.data ? (
          list.error ? (
            <EmptyState title="Waiting items are unavailable">Nocheh didn’t answer. Try again in a moment.</EmptyState>
          ) : (
            <LoadingRows rows={4} />
          )
        ) : items.length === 0 ? (
          filter ? (
            <EmptyState
              icon={CheckCircle2}
              title={`No ${kindNames[filter].toLowerCase()} waiting`}
              action={
                <a className="text-sm link" href={href('inbox')}>
                  Show everything
                </a>
              }
            />
          ) : (
            <EmptyState icon={CheckCircle2} title="Nothing needs you right now">
              When Nocheh wants to send a message, run something, share a fact or reorganize your memory, it asks here
              first.
            </EmptyState>
          )
        ) : (
          <List aria-label="Waiting for you">
            {items.map(item => {
              const {title, summary, where, Icon} = line(item);
              const [label, tone] = stateLabel(item.state);
              return (
                <ListRow
                  key={item.kind + ':' + item.id}
                  href={href('inbox', {filter, kind: item.kind, decision: item.id})}
                  icon={Icon}
                  title={title}
                  detail={summary && <span className="line-clamp-2">{summary}</span>}
                  meta={
                    (where || !ordinary.has(item.state)) && (
                      <>
                        {!ordinary.has(item.state) && <StatusBadge tone={tone}>{label}</StatusBadge>}
                        {where && <span dir="auto">{where}</span>}
                      </>
                    )
                  }
                  aside={<span title={fullTime(item.created_at)}>{fromNow(item.created_at)}</span>}
                  action="Review"
                />
              );
            })}
          </List>
        )}
        {list.data && (
          <Pager
            page={cursors.length - 1}
            hasNext={!!list.data.next_cursor}
            onPage={page =>
              setCursors(current =>
                page < current.length - 1 ? current.slice(0, page + 1) : [...current, list.data!.next_cursor!],
              )
            }
            summary={cursors.length > 1 || list.data.next_cursor ? `${list.data.total} waiting in all` : undefined}
          />
        )}
      </Section>
    </div>
  );
}
