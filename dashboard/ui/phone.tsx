/**
 * What the two phone apps are laid out with, put together from shadcn/ui parts: a page with its heading, a sheet that
 * rises from the bottom, a card of short lines, one task as a line, one value as a line, and the button that floats
 * over a list. Nothing here calls an API, so the owner's phone app and the members' app are both made of them.
 */
import * as React from 'react';
import {ArrowLeft, ChevronRight, X} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Checkbox} from '@/components/ui/checkbox';
import {Item, ItemActions, ItemContent, ItemMedia} from '@/components/ui/item';
import {
  Sheet as SheetRoot,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {cn} from '../lib/utils';
import {PathLine, type Step} from './item-header';
import {Dot, type Tone} from './status';

/**
 * A page: the steps above what it shows, if any, its heading with what can be done beside it, one line that sums it up,
 * then its cards. A heading that is a choice itself, such as which list shows, goes in `heading`, and `title` is read
 * out.
 */
export function PhonePage({
  title,
  heading,
  back,
  path,
  actions,
  summary,
  className,
  children,
}: {
  title: React.ReactNode;
  heading?: React.ReactNode;
  /** Where the arrow before the heading leads, for a page inside another. */
  back?: {href: string; label: string};
  /** The steps above what it shows, each a link. */
  path?: Step[];
  actions?: React.ReactNode;
  summary?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('mx-auto w-full max-w-xl space-y-4 px-4 pt-3 pb-8', className)}>
      <header className="space-y-1.5">
        {!!path?.length && <PathLine path={path} />}
        <div className="flex min-h-10 items-center gap-1">
          {back && (
            <Button variant="ghost" size="icon-lg" className="-ml-2.5" aria-label={back.label} asChild>
              <a href={back.href}>
                <ArrowLeft aria-hidden />
              </a>
            </Button>
          )}
          <div className="min-w-0 flex-1">
            {heading && <h1 className="sr-only">{title}</h1>}
            {heading ?? <h1 className="text-xl leading-snug font-semibold tracking-tight">{title}</h1>}
          </div>
          {actions && <div className="flex shrink-0 items-center">{actions}</div>}
        </div>
        {summary && <div className="text-[15px] leading-snug text-pretty">{summary}</div>}
      </header>
      {children}
    </div>
  );
}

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
  closeLabel = 'Close',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  header?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  full?: boolean;
  closeLabel?: string;
}) {
  return (
    <SheetRoot open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        aria-describedby={undefined}
        className={cn(
          'mx-auto w-full max-w-xl gap-0 outline-none data-[state=closed]:duration-200 data-[state=open]:duration-300',
          full ? 'h-dvh border-t-0' : 'max-h-[92dvh] rounded-t-2xl',
        )}
      >
        {header ? (
          <>
            <SheetTitle className="sr-only">{title}</SheetTitle>
            {header}
          </>
        ) : (
          <SheetHeader className="flex-row items-start justify-between gap-3 py-2.5 pr-2.5 pl-4">
            <SheetTitle className="min-w-0 py-1.5 text-base leading-snug break-words" dir="auto">
              {title}
            </SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost" size="icon" className="shrink-0 rounded-full" aria-label={closeLabel}>
                <X aria-hidden />
              </Button>
            </SheetClose>
          </SheetHeader>
        )}
        <div
          className={cn(
            'min-h-0 flex-1 overflow-y-auto px-4 pb-4',
            !footer && 'pb-[max(1rem,env(safe-area-inset-bottom))]',
          )}
        >
          {children}
        </div>
        {footer && (
          <SheetFooter className="flex-row flex-wrap justify-end border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {footer}
          </SheetFooter>
        )}
      </SheetContent>
    </SheetRoot>
  );
}

/** A card for one part of a page, such as one stage's tasks: its title with a count beside it, then its lines. */
export function SectionCard({
  title,
  count,
  tone,
  action,
  label,
  className,
  children,
}: {
  title?: React.ReactNode;
  count?: number;
  /** A dot before the title, in a stage's colour. */
  tone?: Tone;
  action?: React.ReactNode;
  /** Makes it a place on the page that a screen reader can go to. */
  label?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Card asChild className={cn('block gap-0 overflow-hidden py-0 shadow-xs', className)}>
      <section aria-label={label}>
        {title && (
          <div className="flex min-h-11 items-center gap-2 border-b px-4 py-2 has-[+ul:empty]:border-b-0">
            {tone && <Dot tone={tone} />}
            <h2 className="min-w-0 text-sm font-semibold break-words" dir="auto">
              {title}
            </h2>
            {count !== undefined && (
              <Badge variant="secondary" className="tabular-nums">
                {count}
              </Badge>
            )}
            {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
          </div>
        )}
        {children}
      </section>
    </Card>
  );
}

/**
 * One task as a line: a tick, its title, one line of details under it, and on the right what matters most, such as its
 * due day. Tapping the line opens the task.
 */
export function TaskLine({
  title,
  meta,
  aside,
  actions,
  done,
  faded,
  tick,
  line,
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
  /** The tick; none for a task that can't be finished from here, such as one in the trash. */
  tick?: {label: string; busy?: boolean; onTick: () => void};
  /** What a line that can be dragged carries (ui/drag.tsx). */
  line?: Record<`data-${string}`, string>;
  onOpen: () => void;
}) {
  return (
    <Item
      asChild
      size="sm"
      className={cn(
        'flex-nowrap gap-1 rounded-none border-x-0 border-t-0 border-border py-1 pr-2 last:border-b-0',
        tick ? 'pl-1.5' : 'pl-4',
      )}
    >
      <li {...line}>
        {tick && (
          <ItemMedia className="size-9">
            <Checkbox
              checked={!!done}
              disabled={tick.busy}
              onCheckedChange={tick.onTick}
              aria-label={tick.label}
              className="relative size-5 rounded-full after:absolute after:-inset-2.5"
            />
          </ItemMedia>
        )}
        <ItemContent className="min-w-0">
          <button
            type="button"
            onClick={onOpen}
            className="flex min-h-11 min-w-0 items-center gap-2 rounded-sm py-1.5 pr-1 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span className="min-w-0 flex-1 space-y-0.5">
              <span
                className={cn(
                  'line-clamp-3 text-[15px] leading-snug font-medium break-words',
                  faded && 'font-normal text-muted-foreground line-through',
                )}
                dir="auto"
              >
                {title}
              </span>
              {meta && (
                // Every detail stays readable: the line wraps instead of cutting off who the task waits on.
                <span className="line-clamp-3 text-xs break-words text-muted-foreground" dir="auto">
                  {meta}
                </span>
              )}
            </span>
            {aside && <span className="flex shrink-0 items-center gap-2">{aside}</span>}
          </button>
        </ItemContent>
        {actions && <ItemActions className="shrink-0 gap-1">{actions}</ItemActions>}
      </li>
    </Item>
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
  const line = 'relative flex min-h-12 w-full min-w-0 items-center gap-3 py-2 pr-3 pl-4 text-start text-sm';
  const inner = (
    <>
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 font-medium" dir="auto">
        {children}
      </span>
      {control}
      {(control || onOpen) && !after && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
    </>
  );
  return (
    <li className="flex items-center border-b last:border-b-0">
      {control ? (
        <label className={cn(line, 'has-[:focus-visible]:bg-accent')}>{inner}</label>
      ) : onOpen ? (
        <button type="button" onClick={onOpen} className={cn(line, 'outline-none focus-visible:bg-accent')}>
          {inner}
        </button>
      ) : (
        <div className={line}>{inner}</div>
      )}
      {after}
    </li>
  );
}

/** The class that lays a native picker over its line or button, invisible but tappable. */
export const overlayControl = 'absolute inset-0 size-full cursor-pointer opacity-0';

/** The page's main action, floating over the end of its list. The page around it is `relative`. */
export function FloatingAction({children, ...props}: React.ComponentProps<typeof Button>) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <Button
        size="lg"
        className="pointer-events-auto h-12 rounded-full px-6 text-[15px] shadow-lg [&_svg]:size-5"
        {...props}
      >
        {children}
      </Button>
    </div>
  );
}
