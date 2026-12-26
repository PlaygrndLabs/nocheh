/**
 * A talk as a chat app shows it (ADR-0524): who said what, each answer tied by a line to what it answers, the days and
 * places between them, and what came with the words, such as pictures, voice messages, to-do lists and reactions.
 * Nothing here calls an API, so the dashboard and both phone apps show a task's messages with it, in the same words.
 */
import * as React from 'react';
import {Circle, CircleCheck, Send} from 'lucide-react';
import {Avatar, AvatarFallback} from '@/components/ui/avatar';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import type {TaskMessage, TaskMessageFile, TaskMessages} from '../../src/task-messages-wire';
import {beginning, chatRows, messageWords, shownOf, textPieces, withAlbums, type ChatRow} from '../lib/chat';
import {cn} from '../lib/utils';
import {Action} from './action';
import {ChatFiles, isPicture, MessageFiles} from './chat-files';

export function Chat({
  chat,
  around,
  loading,
  onAround,
  read,
  save,
  original,
  openLink,
  locale,
  className,
}: {
  chat: TaskMessages;
  /** Whether `chat` holds the talk around the task's own messages too; `loading` while that is being read. */
  around: boolean;
  loading?: boolean;
  onAround: (around: boolean) => void;
  /** Reads a file, and saves one on the device where the page can do that. */
  read: (file: TaskMessageFile) => Promise<Blob>;
  save?: (file: TaskMessageFile) => void;
  /** Where the page shows a message whole, if it does. */
  original?: (message: TaskMessage) => string | undefined;
  /** Opens a message's address in Telegram, for a page that is inside it. */
  openLink?: (address: string) => void;
  locale?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const whole = React.useMemo(() => withAlbums(chat), [chat]);
  const {messages, gap, folded} = shownOf(whole, open || around);
  const rows = chatRows(messages, {
    all: whole.messages,
    ...(gap === undefined ? {} : {gap}),
    ...(locale ? {locale} : {}),
  });
  // Each person's colour, the task's own messages first, so it stays when the talk around them is shown.
  const people = React.useMemo(() => {
    const names = [...whole.messages.filter(({near}) => !near), ...whole.messages].map(({from}) => from);
    return [...new Set(names)].filter(name => name !== null);
  }, [whole]);
  const left = (
    <li key="left" className="flex flex-col items-center gap-1 pt-3">
      {folded > 0 && (
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => setOpen(true)}>
          Show {folded} more {folded === 1 ? 'message' : 'messages'}
        </Button>
      )}
      {whole.more > 0 && (
        <span className="text-xs text-muted-foreground">
          {whole.more} {whole.more === 1 ? 'message is' : 'messages are'} left out here
        </span>
      )}
    </li>
  );
  return (
    <ChatFiles pictures={messages.flatMap(({files}) => files?.filter(isPicture) ?? [])} read={read} save={save}>
      <div className={cn('bg-info/8 px-2.5 pb-3 sm:px-4', className)}>
        <ol aria-label="Messages">
          {rows.map((row, index) => (
            <React.Fragment key={row.key}>
              {index === gap && left}
              <Message
                row={row}
                face={row.message.from === null ? 'bg-muted' : faces[people.indexOf(row.message.from) % faces.length]!}
                original={original?.(row.message)}
                openLink={openLink}
              />
            </React.Fragment>
          ))}
          {gap === rows.length && left}
        </ol>
        <div className="flex justify-center pt-3">
          <Action variant="ghost" size="sm" busy={!!loading} onClick={() => onAround(!around)}>
            {around ? 'Show only this task’s messages' : 'Show the chat around these messages'}
          </Action>
        </div>
      </div>
    </ChatFiles>
  );
}

const faces = [
  'bg-chart-2/30',
  'bg-chart-3/30',
  'bg-chart-1/30',
  'bg-chart-4/30',
  'bg-chart-5/30',
  'bg-teal/30',
] as const;
const who = ({me, from}: TaskMessage) => (me ? 'You' : (from ?? 'Someone'));

/** One message: what stands over it, its line to the one it answers, who sent it, and its bubble. */
function Message({
  row,
  face,
  original,
  openLink,
}: {
  row: ChatRow;
  face: string;
  original: string | undefined;
  openLink: ((address: string) => void) | undefined;
}) {
  const {message, place, day, under, more, again} = row;
  const line = 'absolute border-muted-foreground';
  return (
    <li data-near={message.near}>
      {(place || day) && (
        <div className="space-y-0.5 pt-4 pb-1 text-center text-xs text-muted-foreground">
          {place && (
            <p className="font-medium wrap-anywhere">
              <bdi>{place}</bdi>
            </p>
          )}
          {day && <p>{day}</p>}
        </div>
      )}
      <div className="flex">
        {under && (
          // The lines are one shape, so that they are not darker where they meet.
          <span aria-hidden className="relative w-7.5 shrink-0 opacity-40">
            {more && <span className={cn(line, 'inset-y-0 left-3.25 border-l-2')} />}
            <span className={cn(line, 'top-0 left-3.25 h-6 w-3.5 rounded-bl-xl border-b-2 border-l-2')} />
          </span>
        )}
        <div className={cn('flex min-w-0 gap-2', again ? 'pt-1' : 'pt-2.5')}>
          <span aria-hidden className="flex w-7 shrink-0 flex-col">
            {(!again || under || more) && (
              <Avatar className="size-7">
                <AvatarFallback className={cn('text-xs font-semibold text-foreground', face)}>
                  {[...(message.from ?? '?').trim()][0]?.toUpperCase()}
                </AvatarFallback>
              </Avatar>
            )}
            {more && !under && <span className="ml-3.25 flex-1 border-l-2 border-muted-foreground opacity-40" />}
          </span>
          <Bubble row={row} original={original} openLink={openLink} />
        </div>
      </div>
    </li>
  );
}

function Bubble({
  row: {message, time, under, again, quote},
  original,
  openLink,
}: {
  row: ChatRow;
  original: string | undefined;
  openLink: ((address: string) => void) | undefined;
}) {
  const {me, near, forwarded, text, links, list, ticks, files = [], reactions = [], edited, link} = message;
  return (
    <div
      className={cn(
        'group/bubble max-w-136 overflow-hidden rounded-2xl border',
        // Words under a picture go on for as long as the picture is wide.
        files.some(isPicture) ? 'w-min min-w-[min(100%,15rem)]' : 'min-w-0',
        near ? 'border-dashed border-muted-foreground/40 text-muted-foreground' : 'bg-card shadow-xs',
      )}
    >
      <div className={cn('space-y-1 px-3 pt-1.5 pb-1', me && !near && 'bg-success/12')}>
        <p className={cn('text-xs font-semibold', again && 'sr-only')}>
          <bdi>{who(message)}</bdi>
          {under && <span className="sr-only">, in the thread above</span>}
        </p>
        {quote && (
          <blockquote className="max-w-80 border-l-2 border-info bg-info/8 px-2 py-1 text-xs">
            <p className="font-medium">
              <span className="sr-only">In answer to </span>
              <bdi>{who(quote)}</bdi>
            </p>
            <p dir="auto" className="line-clamp-2 text-muted-foreground wrap-anywhere">
              {messageWords(quote)}
            </p>
          </blockquote>
        )}
        {forwarded && (
          <p className="text-xs text-muted-foreground">
            Forwarded from <bdi>{forwarded.from ?? 'someone'}</bdi>
          </p>
        )}
        {!!files.length && <MessageFiles files={files} />}
        {files.map(file => file.words && <Words key={file.id} text={file.words} className="italic" />)}
        {text && <Words text={text} />}
        {links?.map(address => (
          <a key={address} className="link block truncate text-xs" href={address} target="_blank" rel="noreferrer">
            {address.replace(/^https?:\/\/(?:www\.)?/, '')}
          </a>
        ))}
        {list && <TodoList {...list} />}
        {ticks && <Ticks {...ticks} />}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {reactions.map(({emoji, by}, index) => {
            const names = by.map(name => name ?? 'someone').join(', ');
            return (
              <span key={index} title={names} className="rounded-full bg-info/12 px-2 py-0.5 text-xs">
                {emoji} {by.length > 2 ? <span aria-label={names}>{by.length}</span> : <bdi>{names}</bdi>}
              </span>
            );
          })}
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            {link && (
              <a
                className={cn(
                  'relative opacity-0 transition-opacity after:absolute after:-inset-2 hover:text-foreground',
                  'group-hover/bubble:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-70',
                )}
                href={link}
                target="_blank"
                rel="noreferrer"
                aria-label="Open in Telegram"
                title="Open in Telegram"
                onClick={event => {
                  if (!openLink) return;
                  event.preventDefault();
                  openLink(link);
                }}
              >
                <Send className="size-3.5" aria-hidden />
              </a>
            )}
            {edited && <span>edited</span>}
            {original ? (
              <a className="underline-offset-4 hover:underline" href={original} title="Open the message">
                {time}
              </a>
            ) : (
              time
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

/** What somebody wrote or said: each line in its own direction, addresses as links, only the beginning of a long one. */
function Words({text, className}: {text: string; className?: string}) {
  const [all, setAll] = React.useState(false);
  const start = all ? null : beginning(text);
  return (
    <div className={cn('text-sm', className)}>
      <p dir="auto" className="wrap-anywhere whitespace-pre-wrap [unicode-bidi:plaintext]">
        {textPieces(start ?? text).map((piece, index) =>
          piece.href ? (
            <a key={index} className="link" href={piece.href} target="_blank" rel="noreferrer">
              {piece.text}
            </a>
          ) : (
            piece.text
          ),
        )}
        {start !== null && ' …'}
      </p>
      {start !== null && (
        <button type="button" className="link text-xs font-medium" onClick={() => setAll(true)}>
          Show all
        </button>
      )}
    </div>
  );
}

/** A to-do list as it stood in the message. */
function TodoList({title, items}: NonNullable<TaskMessage['list']>) {
  return (
    <div className="space-y-1 text-sm">
      {title && (
        <p dir="auto" className="font-medium wrap-anywhere">
          {title}
        </p>
      )}
      <ul className="space-y-1">
        {items.map(({text, done, by}, index) => {
          const Icon = done ? CircleCheck : Circle;
          return (
            <li key={index} className="flex items-start gap-2">
              <Icon
                role="img"
                aria-label={done ? 'Done' : 'Open'}
                className={cn('mt-0.5 size-4 shrink-0', done ? 'text-success' : 'text-muted-foreground')}
              />
              <span className="min-w-0 wrap-anywhere">
                <bdi>{text}</bdi>
                {by && (
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    · <bdi>{by}</bdi>
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What somebody changed in a to-do list. */
function Ticks({title, done, undone, added}: NonNullable<TaskMessage['ticks']>) {
  const changes = [
    ['Ticked', done],
    ['Opened again', undone],
    ['Added', added],
  ] as const;
  return (
    <div className="text-sm">
      {title && (
        <p dir="auto" className="text-xs text-muted-foreground wrap-anywhere">
          {title}
        </p>
      )}
      {changes.map(
        ([what, items]) =>
          !!items.length && (
            <p key={what} className="wrap-anywhere">
              {what}: <bdi>{items.join(', ')}</bdi>
            </p>
          ),
      )}
    </div>
  );
}

/** The place of a chat that is still being read. */
export function ChatSkeleton({className}: {className?: string}) {
  return (
    <div aria-busy="true" aria-label="Loading the chat" className={cn('space-y-2.5 bg-info/8 p-4', className)}>
      {['w-3/5', 'w-2/5', 'w-1/2'].map(width => (
        <div key={width} className="flex gap-2">
          <Skeleton className="size-7 shrink-0 rounded-full" />
          <Skeleton className={cn('h-14 rounded-2xl', width)} />
        </div>
      ))}
    </div>
  );
}
