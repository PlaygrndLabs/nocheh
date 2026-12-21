/** The Groups tab: each group the member is in now and Nocheh serves, by its Telegram title, and its task board. */
import {ChevronRight, UsersRound} from 'lucide-react';
import type {MemberMe} from '../../src/member-app-wire';
import {cn} from '../lib/utils';
import {Card} from '@/components/ui/card';
import {Item, ItemContent, ItemDescription, ItemMedia, ItemTitle} from '@/components/ui/item';
import {useWords} from './shared';

export function MemberGroups({me, onOpen}: {me: MemberMe; onOpen: (project: string, group: string) => void}) {
  const {t} = useWords();
  const projectName = (id: string | null) => me.projects.find(project => project.id === id)?.name ?? '';
  return (
    <section className="mx-auto max-w-2xl space-y-3 p-4">
      <h1 className="text-xl font-semibold tracking-tight">{t('tab_groups')}</h1>
      {!me.groups.length ? (
        <p className="text-sm text-muted-foreground">{t('groups_none')}</p>
      ) : (
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          <ul className="divide-y" aria-label={t('tab_groups')}>
            {me.groups.map(group => {
              const title = group.title?.trim() || t('unnamed_group');
              const open = group.board === 'open' && !!group.project;
              const count = group.open_count ?? 0;
              const line =
                group.board === 'none'
                  ? t('board_none')
                  : group.board === 'closed'
                    ? t('board_closed')
                    : [
                        projectName(group.project),
                        count === 0
                          ? t('open_count_zero')
                          : count === 1
                            ? t('open_count_one')
                            : t('open_count_many', {count}),
                      ]
                        .filter(Boolean)
                        .join(' · ');
              return (
                <li key={group.id}>
                  <Item size="sm" className={cn('relative flex-nowrap rounded-none', open && 'hover:bg-accent/50')}>
                    <ItemMedia variant="icon">
                      <UsersRound aria-hidden />
                    </ItemMedia>
                    <ItemContent className="min-w-0 gap-0.5">
                      <ItemTitle className="block w-full truncate" dir="auto">
                        {open ? (
                          // The whole line is the button: it reaches to the line's edges.
                          <button
                            type="button"
                            className="outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
                            onClick={() => onOpen(group.project!, group.id)}
                          >
                            {title}
                          </button>
                        ) : (
                          title
                        )}
                      </ItemTitle>
                      <ItemDescription className="text-[13px]" dir="auto">
                        {line}
                      </ItemDescription>
                    </ItemContent>
                    {open && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                  </Item>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </section>
  );
}
