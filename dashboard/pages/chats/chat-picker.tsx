/**
 * Choose one or more chats by name or Telegram ID; optionally groups and their topics only, or whole groups only, as a
 * project takes (a topic always follows its group's project, ADR-0247). What a chat is comes from the chat directory
 * (ADR-0252): a chat is chosen from the list, never typed as an id.
 */
import {useDeferredValue, useId, useState, type ReactNode} from 'react';
import {Check} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {useResource} from '../../lib/resource';
import {useChatDirectory} from '../../lib/chat-directory';
import {
  chatName,
  currentAppId,
  isGroupChat,
  kindLabel,
  unknownChat,
  type Chat,
  type Directory,
} from '../../lib/chats-model';
import {cn} from '../../lib/utils';
import {otherPrivate} from '../messages/chat-names';
import {Chip, ChipList} from '../../ui/chip';

export function ChatPicker({
  label,
  value,
  onChange,
  multiple,
  exclude = [],
  disabled,
  hint,
  groupsOnly,
  wholeGroups,
  noOthersPrivate,
  compact,
  onPick,
  detail,
}: {
  label: string;
  value: string[];
  onChange: (ids: string[]) => void;
  multiple?: boolean;
  exclude?: string[];
  disabled?: boolean;
  hint?: string;
  groupsOnly?: boolean;
  wholeGroups?: boolean;
  /** Leave out other people's private chats (and their topics), which long-term memory never learns from. */
  noOthersPrivate?: boolean;
  /** The list of chats opens under the search box while it is in use, instead of always taking room on the page. */
  compact?: boolean;
  /** Act on a chat as soon as it is picked, instead of keeping it as a choice: the list closes and the search clears. */
  onPick?: (space: string) => void;
  /** What a row says on its right; by default what kind of chat it is, and nothing where only whole groups are listed. */
  detail?: (chat: Chat) => ReactNode;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const deferred = useDeferredValue(query.trim());
  const resource = useResource<Directory>(
    '/conversations?limit=100' + (deferred ? '&q=' + encodeURIComponent(deferred) : ''),
  );
  const all = useChatDirectory();
  const find = (space: string | null | undefined): Chat | null =>
    (space && resource.data?.items.find(row => row.space_id === space)) || all.find(space);
  const allowed = (chat: Chat) =>
    (!noOthersPrivate || !otherPrivate(chat, find)) &&
    ((!groupsOnly && !wholeGroups) || (isGroupChat(chat, find) && (!wholeGroups || chat.kind === 'group')));
  const rows = (resource.data?.items ?? []).filter(row => !exclude.includes(row.space_id) && allowed(row));
  const display = (chat: Chat) =>
    chat.kind === 'topic' && chat.parent_name ? `${chatName(chat)} · ${chat.parent_name}` : chatName(chat);
  // A chosen chat the directory is still looking up is shown as loading, never as unknown.
  const chip = (space: string) => {
    const chat = find(space);
    return chat ? display(chat) : all.settled(space) ? display(unknownChat(space)) : 'Loading…';
  };
  const toggle = (space: string) => {
    if (onPick) {
      setOpen(false);
      setQuery('');
      onPick(space);
      return;
    }
    if (value.includes(space)) onChange(value.filter(item => item !== space));
    else onChange(multiple ? [...value, space] : [space]);
    if (!multiple) setOpen(false);
  };
  // A search that found only chats this picker can't take says why.
  const refused = (resource.data?.items ?? []).filter(row => !exclude.includes(row.space_id) && !allowed(row));

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {value.length > 0 && (
        <ChipList label={'Chosen: ' + label}>
          {value.map(space => (
            <Chip key={space} item disabled={disabled} remove={'Remove ' + chip(space)} onRemove={() => toggle(space)}>
              {chip(space)}
            </Chip>
          ))}
        </ChipList>
      )}
      <div
        className="relative"
        onBlur={event => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          // The browser would clear the search box by itself, and that change would open the list again.
          event.preventDefault();
          setQuery('');
          setOpen(false);
        }}
      >
        <Input
          id={id}
          type="search"
          value={query}
          disabled={disabled}
          placeholder="Search by name or Telegram ID"
          onFocus={() => setOpen(true)}
          onChange={event => {
            setQuery(event.target.value);
            setOpen(true);
          }}
        />
        {(!compact || open) && (
          <div
            className={cn(
              'max-h-48 overflow-y-auto rounded-lg border',
              compact && 'absolute inset-x-0 top-full z-20 mt-1 bg-card shadow-lg',
            )}
          >
            {resource.error && !resource.data ? (
              <p className="px-3 py-2 text-sm text-warning">Chats couldn’t be loaded. Try again shortly.</p>
            ) : !resource.data ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">Loading…</p>
            ) : (
              <ul role="listbox" aria-label={label} aria-multiselectable={multiple || undefined}>
                {rows.map(row => {
                  const chosen = value.includes(row.space_id);
                  return (
                    <li key={row.space_id} role="option" aria-selected={chosen}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => toggle(row.space_id)}
                        className={cn(
                          'flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent/50',
                          chosen && 'bg-accent',
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate" dir="auto">
                          {display(row)}
                          {/* A chat with no name is told apart by its Telegram ID, which the search finds too. */}
                          {!row.name?.trim() && currentAppId(row) && (
                            <span className="ml-2 text-xs text-muted-foreground">{currentAppId(row)}</span>
                          )}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {detail ? detail(row) : wholeGroups ? null : kindLabel(row)}
                        </span>
                        {!onPick && (
                          <Check className={cn('size-4 shrink-0 text-primary', !chosen && 'invisible')} aria-hidden />
                        )}
                      </button>
                    </li>
                  );
                })}
                {!rows.length && (
                  <li className="px-3 py-2 text-sm text-muted-foreground">
                    {deferred && refused.length && wholeGroups
                      ? 'Only whole groups can be chosen here. A topic follows its group, and a private chat never joins.'
                      : deferred && refused.length && groupsOnly
                        ? 'Only groups and topics can be chosen here, never a private chat.'
                        : deferred && refused.length && noOthersPrivate
                          ? 'Other people’s private chats aren’t learned from, so they aren’t listed here.'
                          : 'No chats match. Search by name or Telegram ID.'}
                  </li>
                )}
              </ul>
            )}
          </div>
        )}
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
