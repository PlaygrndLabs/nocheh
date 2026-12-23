/** Numbers and facts at a glance. */
import * as React from 'react';
import {Card} from '@/components/ui/card';
import {Progress} from '@/components/ui/progress';
import {cn} from '@/lib/utils';
import type {Tone} from './status';

/** A key number with a label. `tone` colours the value when it means something; `href` makes the tile a link. */
export function Stat({
  label,
  value,
  hint,
  tone,
  href,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: Tone;
  href?: string;
}) {
  const body = (
    <>
      <p className="truncate text-sm text-muted-foreground">{label}</p>
      <p
        className={cn(
          'text-2xl font-semibold tracking-tight tabular-nums',
          tone === 'bad' && 'text-destructive',
          tone === 'warn' && 'text-warning',
          tone === 'good' && 'text-success',
        )}
      >
        {value}
      </p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </>
  );
  const className = 'gap-0.5 px-4 py-3 shadow-xs';
  return href ? (
    <Card asChild className={cn(className, 'transition-colors hover:bg-accent/50')}>
      <a href={href}>{body}</a>
    </Card>
  ) : (
    <Card className={className}>{body}</Card>
  );
}

/** Labelled facts inside a row's description, such as which account a connection is signed in to. Empty values are left out. */
export function Facts({rows}: {rows: [string, React.ReactNode][]}) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (!shown.length) return null;
  return (
    <span className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
      {shown.map(([label, value]) => (
        <React.Fragment key={label}>
          <span className="text-muted-foreground">{label}</span>
          <span className="font-medium break-words text-foreground">{value}</span>
        </React.Fragment>
      ))}
    </span>
  );
}

/**
 * A thin bar for how much of something is done or used. `label` is read out; `caption` shows it under the bar as well.
 * Without a label the bar only draws a number that stands beside it.
 */
export function Meter({
  value,
  max = 100,
  label,
  caption,
  tone = 'neutral',
  color,
  className,
}: {
  value: number;
  max?: number;
  label?: string;
  caption?: boolean;
  tone?: Tone;
  /** A chart colour, where the bar stands for one of the chart's kinds. */
  color?: string;
  className?: string;
}) {
  const bar = (
    <Progress
      aria-label={label}
      aria-hidden={label ? undefined : true}
      value={Math.max(0, Math.min(max, value))}
      max={max > 0 ? max : 1}
      className={cn(
        'h-1.5 bg-muted',
        tone === 'bad' && '[&>*]:bg-destructive',
        tone === 'warn' && '[&>*]:bg-warning',
        color && '[&>*]:bg-(--bar)',
        className,
      )}
      style={color ? ({'--bar': color} as React.CSSProperties) : undefined}
    />
  );
  if (!caption) return bar;
  return (
    <div>
      {bar}
      <p className="mt-1.5 text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
