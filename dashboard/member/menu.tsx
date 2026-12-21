/**
 * The member's round button, on the list's heading row, and the menu it opens: the places behind the one list (ADR-0452)
 * and who is signed in. A shadcn dropdown menu (ADR-0454).
 */
import * as React from 'react';
import {Hash, Menu, Settings as SettingsIcon, Trash2, UsersRound} from 'lucide-react';
import type {MemberMe} from '../../src/member-app-wire';
import {Avatar, AvatarFallback} from '@/components/ui/avatar';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type {WordKey} from './i18n';
import {useWords} from './shared';

/** Where the member is: the list, or one place behind the menu. */
export type Place = 'list' | 'board' | 'groups' | 'trash' | 'settings';
const places: {id: Exclude<Place, 'list'>; word: WordKey; Icon: React.ComponentType<{className?: string}>}[] = [
  {id: 'board', word: 'tab_board', Icon: Hash},
  {id: 'groups', word: 'tab_groups', Icon: UsersRound},
  {id: 'trash', word: 'filter_trash', Icon: Trash2},
  {id: 'settings', word: 'tab_settings', Icon: SettingsIcon},
];

export function MemberMenu({me, onGo}: {me: MemberMe; onGo: (place: Exclude<Place, 'list'>) => void}) {
  const {t} = useWords();
  const name = me.name?.trim() || '';
  const letter = [...name][0]?.toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-lg" aria-label={t('menu')} className="shrink-0 rounded-full">
          <Avatar>
            <AvatarFallback className="bg-primary font-medium text-primary-foreground">
              {letter ? <span aria-hidden>{letter}</span> : <Menu className="size-4" aria-hidden />}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {name && (
          <>
            <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground" dir="auto">
              {t('signed_in_as', {name})}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        {places.map(({id, word, Icon}) => (
          <DropdownMenuItem key={id} className="min-h-10 gap-3" onSelect={() => onGo(id)}>
            <Icon className="size-4 text-muted-foreground" />
            {t(word)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
