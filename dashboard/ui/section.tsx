/** A page's sections: one card per subject, with its title row, its body and its table rows of actions. */
import * as React from 'react';
import {Card} from '@/components/ui/card';
import {TableCell, TableHead, TableRow} from '@/components/ui/table';
import {cn} from '@/lib/utils';

/** One subject of a page as a card. Lists and tables sit in it edge to edge; words and forms go in a SectionBody. */
export function Section({className, ...props}: React.ComponentProps<'section'>) {
  return (
    <Card asChild className={cn('block gap-0 py-0 shadow-xs', className)}>
      <section {...props} />
    </Card>
  );
}

/** A section's title row. `action` sits on the right; on a phone the description takes the whole width under both. */
export function SectionHeader({
  title,
  description,
  action,
  className,
  id,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        'flex flex-wrap items-start gap-x-4 gap-y-2 px-4 pt-3.5 max-sm:gap-y-1',
        // A SectionBody brings its own space; anything else starts right under the title row, a table with a line.
        '[&:not(:has(+[data-slot=card-content]))]:pb-3 has-[+[data-slot=table-container]]:border-b',
        className,
      )}
    >
      <div className="min-w-0 flex-1 basis-48 max-sm:contents">
        <h2
          id={id}
          data-slot="card-title"
          className="flex min-h-6 items-center gap-2 text-sm font-semibold max-sm:flex-1 max-sm:basis-28"
        >
          {title}
        </h2>
        {description && (
          <p
            data-slot="card-description"
            className="mt-0.5 text-sm text-muted-foreground max-sm:order-last max-sm:mt-0 max-sm:w-full"
          >
            {description}
          </p>
        )}
      </div>
      {action && (
        <div data-slot="card-action" className="flex flex-wrap items-center gap-2">
          {action}
        </div>
      )}
    </div>
  );
}

export function SectionBody({className, ...props}: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('px-4 py-3.5', className)} {...props} />;
}

/** One action as a table row: its name, what it does, and the button that starts it. */
export function ActionRow({
  title,
  detail,
  children,
}: {
  title: React.ReactNode;
  detail: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    // On a phone the name and its button share a line and what it does sits under them.
    <TableRow>
      <TableHead scope="row" className="stacked:flex-1 stacked:basis-32">
        {title}
      </TableHead>
      <TableCell className="space-y-1.5 text-muted-foreground stacked:order-3 stacked:w-full">{detail}</TableCell>
      <TableCell className="text-right whitespace-nowrap">{children}</TableCell>
    </TableRow>
  );
}
