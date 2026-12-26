/** Messages › the chat filter, and a message's chat as links to the chat's own page. */
import {Fragment} from 'react';
import {NativeSelect, NativeSelectOptGroup, NativeSelectOption} from '@/components/ui/native-select';
import {useWholeDirectory} from '../../lib/chat-directory';
import type {ImportJob} from '../../lib/messages-format';
import {useParam} from '../../lib/navigation';
import {useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {cn} from '../../lib/utils';
import {
  chatFilter,
  chatOptions,
  chosenChat,
  importNames,
  membersChats,
  useMessagePlace,
  type Place,
} from './chat-names';

/** The chosen chat and what it asks the archive for: null until the chats that name it are loaded. */
export function useChatFilter() {
  const key = useParam('chat') ?? '';
  const chats = useWholeDirectory(60000);
  const scopes = useResource<{scopes?: {scope: string; events: number}[]}>('/scopes', 60000);
  const kept = scopes.data?.scopes ?? [];
  const named = !key || key === membersChats;
  const listed = kept.map(item => item.scope);
  const asked = !!(scopes.data || scopes.error) && (chats.settled(key) || !!chats.directory.error);
  const chosen = named ? {value: key, scope: key} : chosenChat(key, listed, chats.find);
  return {
    value: chosen.value,
    kept,
    chats,
    asks: named || listed.includes(key) || asked ? chatFilter(chosen.scope, chosen.topic) : null,
  };
}

/** Other people's private chats with Nocheh stay under their own heading, so they never show in the main list. */
export function ChatFilter({filter}: {filter: ReturnType<typeof useChatFilter>}) {
  const {value, kept, chats} = filter;
  const imports = importNames(useResource<ImportJob[]>('/jobs', 60000).data);
  const place = useMessagePlace();
  const groups = chatOptions(
    kept,
    {items: chats.items, find: chats.find, byAppId: chats.byAppId, complete: !!chats.directory.data && !chats.more},
    imports,
  );
  const listed = !value || value === membersChats || groups.some(group => group.options.some(o => o.value === value));
  return (
    <>
      <label htmlFor="message-chat" className="sr-only">
        Chat
      </label>
      <NativeSelect
        size="sm"
        id="message-chat"
        value={value}
        onChange={event => setParams({chat: event.target.value || null}, true)}
        className="min-w-0 flex-1 sm:w-52 sm:flex-none"
      >
        <NativeSelectOption value="">Your chats and groups</NativeSelectOption>
        <NativeSelectOption value={membersChats}>Members’ chats</NativeSelectOption>
        {!listed && (
          <NativeSelectOption value={value}>
            {place(value)
              .map(step => step.name)
              .join(' › ')}
          </NativeSelectOption>
        )}
        {groups.map(group => (
          <NativeSelectOptGroup key={group.label} label={group.label}>
            {group.options.map(option => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelectOptGroup>
        ))}
      </NativeSelect>
    </>
  );
}

/** "Aurora planning › Iceland planning", each a link to that chat. An imported chat has no page, so it is only named. */
export function ChatPlace({place, className}: {place: Place; className?: string}) {
  return (
    <span className={cn('inline-flex max-w-full min-w-0 items-baseline gap-1', className)}>
      {place.map((step, index) => (
        <Fragment key={index}>
          {index > 0 && <span className="shrink-0 text-muted-foreground"> › </span>}
          {step.href ? (
            <a
              href={step.href}
              dir="auto"
              title={step.name}
              className="min-w-0 truncate rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {step.name}
            </a>
          ) : (
            <span className="min-w-0 truncate" dir="auto" title={step.name}>
              {step.name}
            </span>
          )}
        </Fragment>
      ))}
    </span>
  );
}
