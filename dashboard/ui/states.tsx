/** What a page says instead of its content: a message, that it is loading, that nothing is there, or that it failed. */
import * as React from 'react';
import {AlertTriangle, CheckCircle2, Info, RefreshCw, XCircle} from 'lucide-react';
import {Alert, AlertDescription, AlertTitle} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle} from '@/components/ui/empty';
import {Skeleton} from '@/components/ui/skeleton';
import {cn} from '@/lib/utils';

const notices = {
  info: {Icon: Info, className: '[&>svg]:text-info'},
  good: {Icon: CheckCircle2, className: '[&>svg]:text-success'},
  warn: {Icon: AlertTriangle, className: 'border-warning/30 bg-warning/5 [&>svg]:text-warning'},
  bad: {Icon: XCircle, className: 'border-destructive/30 bg-destructive/5 [&>svg]:text-destructive'},
};

/** An inline message inside a page: what happened and, when useful, what to do. */
export function Notice({
  tone = 'info',
  title,
  action,
  className,
  children,
}: {
  tone?: keyof typeof notices;
  title?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const {Icon, className: toned} = notices[tone];
  return (
    <Alert
      role={tone === 'bad' ? 'alert' : 'status'}
      className={cn('w-auto', action && 'sm:has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr_auto]', toned, className)}
    >
      <Icon aria-hidden />
      {title && <AlertTitle className="line-clamp-none">{title}</AlertTitle>}
      {children && <AlertDescription className="block">{children}</AlertDescription>}
      {action && (
        <div
          className={cn(
            'col-start-2 mt-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:row-start-1 sm:mt-0 sm:self-center',
            title && children && 'sm:row-span-2',
          )}
        >
          {action}
        </div>
      )}
    </Alert>
  );
}

/** Placeholder rows while a list loads. */
export function LoadingRows({rows = 3}: {rows?: number}) {
  return (
    <div className="space-y-2.5 p-4" aria-busy="true" aria-label="Loading">
      {Array.from({length: rows}, (_, index) => (
        <Skeleton key={index} className="h-9 w-full" />
      ))}
    </div>
  );
}

/** What a list says when it holds nothing, with what would fill it. */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  icon?: React.ComponentType<{className?: string}>;
  title: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <Empty className={cn('gap-4 px-6 py-10 md:p-10', className)}>
      <EmptyHeader className="gap-1.5">
        {Icon && (
          <EmptyMedia variant="icon" className="text-muted-foreground">
            <Icon className="size-5" />
          </EmptyMedia>
        )}
        <EmptyTitle className="text-sm">{title}</EmptyTitle>
        {children && <EmptyDescription>{children}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** A request that failed: says so plainly and offers a retry. Never shown as "nothing here". */
export function LoadError({
  what,
  error,
  onRetry,
  className,
}: {
  what: string;
  /** The API error code. An agent that lacks the feature gets its own message and no retry (ADR-0234). */
  error?: string;
  onRetry?: () => void;
  className?: string;
}) {
  if (error === 'agent_capability_unavailable')
    return (
      <Notice className={className} title="The connected agent can’t do this">
        It doesn’t offer {what}.
      </Notice>
    );
  return (
    <Notice
      tone="warn"
      className={className}
      title={`Couldn’t load ${what}`}
      action={
        onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden /> Try again
          </Button>
        )
      }
    >
      The service may be restarting. Values shown may be out of date.
    </Notice>
  );
}
