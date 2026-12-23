/** A list inside a section: one line per thing, what it is on the left and what to do with it on the right. */
import * as React from 'react';
import {ChevronRight} from 'lucide-react';
import {buttonVariants} from '@/components/ui/button';
import {Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle} from '@/components/ui/item';
import {cn} from '../lib/utils';
import {toneText, type Tone} from './status';

/** `bordered` is for a list that does not fill its section, such as one inside a panel. */
export function List({className, bordered, ...props}: React.ComponentProps<'ul'> & {bordered?: boolean}) {
  return <ul className={cn('divide-y', bordered && 'rounded-lg border', className)} {...props} />;
}

/** A row's name that opens its details: words, not a filled button, so a table of them stays quiet. */
export function RowName({className, ...props}: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      dir="auto"
      className={cn(
        'max-w-full rounded-sm text-left font-medium break-words underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className,
      )}
      {...props}
    />
  );
}

/** Names a value's column where a stacked table has no header to do it; a wide screen shows the header instead. */
export function CellName({children}: {children: React.ReactNode}) {
  return <span className="hidden text-muted-foreground stacked:inline">{children} </span>;
}

/**
 * One line. With `href` the whole line is a link, and `action` names what following it does, as a pill; without, put
 * real buttons in `controls`.
 */
export function ListRow({
  href,
  icon: Icon,
  tone,
  media,
  title,
  detail,
  meta,
  aside,
  action,
  controls,
  className,
}: {
  href?: string;
  icon?: React.ComponentType<{className?: string}>;
  /** Colours the icon, for a line that reports a problem. */
  tone?: Tone;
  /** In place of the icon, such as a state's dot. */
  media?: React.ReactNode;
  title: React.ReactNode;
  detail?: React.ReactNode;
  /** Small words under the detail, such as where it was asked. */
  meta?: React.ReactNode;
  /** Quiet words at the right, such as how long ago. */
  aside?: React.ReactNode;
  action?: string;
  controls?: React.ReactNode;
  className?: string;
}) {
  const body = (
    <>
      {Icon ? (
        <ItemMedia variant="icon" className={tone && toneText[tone]}>
          <Icon />
        </ItemMedia>
      ) : (
        media && <ItemMedia className="mt-0.5">{media}</ItemMedia>
      )}
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="line-clamp-2 w-auto break-words" dir="auto">
          {title}
        </ItemTitle>
        {detail && (
          <ItemDescription className="line-clamp-none text-left text-wrap break-words" dir="auto">
            {detail}
          </ItemDescription>
        )}
        {meta && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">{meta}</div>
        )}
      </ItemContent>
      {(aside || action || controls) && (
        <ItemActions className="shrink-0">
          {aside && <span className="text-xs text-muted-foreground">{aside}</span>}
          {action && (
            <>
              <span className={cn(buttonVariants({variant: 'outline', size: 'sm'}), 'hidden rounded-full sm:flex')}>
                {action}
              </span>
              <ChevronRight className="size-4 text-muted-foreground sm:hidden" aria-hidden />
            </>
          )}
          {controls}
        </ItemActions>
      )}
    </>
  );
  const line = cn('flex-nowrap gap-3 rounded-none px-4 py-3', className);
  return (
    <li>
      <Item asChild={!!href} size="sm" className={line}>
        {href ? <a href={href}>{body}</a> : body}
      </Item>
    </li>
  );
}
