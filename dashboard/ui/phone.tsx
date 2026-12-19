/**
 * Building blocks for the phone apps: sheets that rise from the bottom, groups of short task lines and tap-sized
 * choices. Nothing here calls an API, so the owner's mini app and the members' app can both be made of them.
 */
import * as React from 'react';
import {Dialog as DialogPrimitive} from 'radix-ui';
import {Check, ChevronDown, ChevronRight, X} from 'lucide-react';
import {cn} from '../lib/utils';
import {Button, Dot, type Tone} from './core';

/**
 * A panel over the page. It rises from the bottom for a short choice or form; `full` covers the screen for one item,
 * such as a task. `header` replaces the title row, and the title is still read out.
 */
export function Sheet({
  open,
  onOpenChange,
  title,
  header,
  children,
  footer,
  full,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  header?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  full?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-xl flex-col focus:outline-none',
            full
              ? 'top-0 bg-bg'
              : 'max-h-[88dvh] rounded-t-2xl border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] shadow-xl',
          )}
        >
          {header ? (
            <>
              <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
              {header}
            </>
          ) : (
            <div className="flex items-center justify-between gap-3 py-1.5 pr-1.5 pl-4">
              <DialogPrimitive.Title className="text-[15px] font-semibold">{title}</DialogPrimitive.Title>
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" className="size-11" aria-label="Close">
                  <X aria-hidden />
                </Button>
              </DialogPrimitive.Close>
            </div>
          )}
          <div className={cn('min-h-0 flex-1 overflow-y-auto', full ? 'px-3 pb-4' : 'px-4 pb-4')}>{children}</div>
          {footer && (
            <div
              className={cn(
                'flex gap-2 border-t border-line px-3 pt-2.5',
                full ? 'bg-bg pb-[max(0.75rem,env(safe-area-inset-bottom))]' : 'pb-3',
              )}
            >
              {footer}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** A page's heading that is also its main choice, such as which list is shown: big text, a chevron, a small count. */
export function PickerButton({
  children,
  note,
  onClick,
  label,
}: {
  children: React.ReactNode;
  note?: React.ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="flex h-11 min-w-0 items-center gap-1.5">
      <span className="truncate text-xl font-bold tracking-tight" dir="auto">
        {children}
      </span>
      <ChevronDown className="size-[18px] shrink-0 text-muted" aria-hidden />
      {note && <span className="ml-1 shrink-0 text-[13px] text-muted">{note}</span>}
    </button>
  );
}

/** One choice in a sheet's list, such as a task list: its name, a count, and a tick on the chosen one. */
export function ChoiceRow({
  chosen,
  onChoose,
  children,
  note,
}: {
  chosen: boolean;
  onChoose: () => void;
  children: React.ReactNode;
  note?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      onClick={onChoose}
      className={cn(
        'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px]',
        chosen ? 'bg-accent-soft font-semibold text-accent-text' : 'hover:bg-subtle',
      )}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2 truncate" dir="auto">
        {children}
      </span>
      {note !== undefined && <span className="text-[13px] font-normal text-muted">{note}</span>}
      <Check className={cn('size-4 shrink-0', !chosen && 'invisible')} aria-hidden />
    </button>
  );
}

/** Tap-sized choices in a row that wraps, such as a task's stage: the chosen one is filled. */
export function ChoiceChips<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T | null;
  options: {value: T; label: React.ReactNode; tone?: Tone}[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            'inline-flex h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors disabled:opacity-60',
            value === option.value
              ? 'border-accent bg-accent text-on-accent'
              : 'border-line-strong bg-surface text-fg hover:bg-subtle',
          )}
        >
          {option.tone && value !== option.value && <Dot tone={option.tone} />}
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Lines that belong together under one small heading, such as the tasks of one stage. */
export function LineGroup({
  title,
  count,
  tone,
  children,
}: {
  title?: string | null;
  count?: number;
  tone?: Tone;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title ?? undefined} className="space-y-1.5">
      {title && (
        <h2 className="flex items-center gap-2 px-1.5 text-[13px] font-semibold text-muted">
          {tone && <Dot tone={tone} />}
          <span dir="auto">{title}</span>
          {count !== undefined && <span className="font-normal">{count}</span>}
        </h2>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        {children}
      </ul>
    </section>
  );
}

/**
 * One task as a short line: a tick box, its title, one line of details under it, and on the right what matters most,
 * such as its due day. Tapping the line opens the task.
 */
export function TaskLine({
  title,
  meta,
  aside,
  actions,
  done,
  faded,
  tick,
  onOpen,
}: {
  title: string;
  meta?: React.ReactNode;
  aside?: React.ReactNode;
  /** Buttons that are not part of opening the task, such as Restore. */
  actions?: React.ReactNode;
  done?: boolean;
  /** Finished or removed: the title is struck through. */
  faded?: boolean;
  /** The tick box; none for a task that can't be finished from here, such as one in the trash. */
  tick?: {label: string; busy?: boolean; onTick: () => void};
  onOpen: () => void;
}) {
  return (
    <li className="flex min-h-[54px] items-center">
      {tick ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={!!done}
          aria-label={tick.label}
          disabled={tick.busy}
          onClick={tick.onTick}
          className="flex size-11 shrink-0 items-center justify-center disabled:opacity-50"
        >
          <span
            className={cn(
              'flex size-[21px] items-center justify-center rounded-md border-[1.75px] border-line-strong bg-surface',
              done && 'border-accent bg-accent text-on-accent',
            )}
          >
            {done && <Check className="size-3.5" aria-hidden />}
          </span>
        </button>
      ) : (
        <span className="w-3.5 shrink-0" />
      )}
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch py-2 pr-3 text-left"
      >
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'line-clamp-2 text-[15px] leading-snug font-medium break-words',
              faded && 'text-muted line-through',
            )}
            dir="auto"
          >
            {title}
          </span>
          {meta && (
            // Every detail stays readable: the line wraps instead of cutting off who the task waits on.
            <span className="line-clamp-3 block text-[12.5px] break-words text-muted" dir="auto">
              {meta}
            </span>
          )}
        </span>
        {aside}
      </button>
      {actions && <span className="flex shrink-0 items-center gap-1 pr-2">{actions}</span>}
    </li>
  );
}

/**
 * One line of a card that opens or changes something: a name on the left, its value on the right. `control` is a
 * native picker laid over the whole line, so a tap anywhere opens it.
 */
export function ValueRow({
  label,
  children,
  onOpen,
  control,
  after,
}: {
  label: string;
  children: React.ReactNode;
  onOpen?: () => void;
  control?: React.ReactNode;
  after?: React.ReactNode;
}) {
  const inner = (
    <>
      <span className="w-[5.5rem] shrink-0 text-[13.5px] text-muted">{label}</span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-sm font-medium" dir="auto">
        {children}
      </span>
    </>
  );
  const line = 'relative flex min-h-12 w-full items-center gap-3 py-1.5 pr-2.5 pl-3.5 text-left';
  return (
    <li className="flex items-center">
      {control ? (
        <label className={line}>
          {inner}
          {control}
          {!after && <ChevronRight className="size-4 shrink-0 text-line-strong" aria-hidden />}
        </label>
      ) : (
        <button type="button" onClick={onOpen} className={line}>
          {inner}
          <ChevronRight className="size-4 shrink-0 text-line-strong" aria-hidden />
        </button>
      )}
      {after}
    </li>
  );
}

/** The class that lays a native picker over its ValueRow, invisible but tappable. */
export const overlayControl = 'absolute inset-0 size-full cursor-pointer opacity-0';
