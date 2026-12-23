/** How something is doing, as a colour: a dot, or a badge that says it in a word. */
import * as React from 'react';
import {Badge} from '@/components/ui/badge';
import {cn} from '@/lib/utils';

/** What a state means to the owner. The colour never says it alone: a word is always beside it. */
export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'info' | 'accent';

const dots: Record<Tone, string> = {
  neutral: 'bg-muted-foreground/50',
  good: 'bg-success',
  warn: 'bg-warning',
  bad: 'bg-destructive',
  info: 'bg-info',
  accent: 'bg-teal',
};
/** The tone for an icon; words keep the text colours. */
export const toneText: Record<Tone, string> = {
  neutral: 'text-muted-foreground',
  good: 'text-success',
  warn: 'text-warning',
  bad: 'text-destructive',
  info: 'text-info',
  accent: 'text-teal',
};
const fills: Record<Tone, string> = {
  neutral: 'bg-secondary text-muted-foreground',
  good: 'bg-success/10 text-success',
  warn: 'bg-warning/10 text-warning',
  bad: 'bg-destructive/10 text-destructive',
  info: 'bg-info/10 text-info',
  accent: 'bg-teal/10 text-teal',
};

export function Dot({tone = 'neutral', className}: {tone?: Tone; className?: string}) {
  return <span aria-hidden className={cn('inline-block size-2 shrink-0 rounded-full', dots[tone], className)} />;
}

/** A state in a word. With `dot` it is quiet, for a column of states; without, its soft fill stands out in a line. */
export function StatusBadge({
  tone = 'neutral',
  dot,
  className,
  children,
  ...props
}: React.ComponentProps<'span'> & {tone?: Tone; dot?: boolean}) {
  return (
    <Badge
      variant="outline"
      className={cn(
        'max-w-full shrink gap-1.5',
        dot ? 'text-muted-foreground' : cn('border-transparent', fills[tone]),
        className,
      )}
      {...props}
    >
      {dot && <Dot tone={tone} className="size-1.5" />}
      {typeof children === 'string' ? <span className="truncate">{children}</span> : children}
    </Badge>
  );
}
