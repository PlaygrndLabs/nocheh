import * as React from 'react';
import {cn} from '@/lib/utils';

/**
 * With `stack` each row becomes a small block on a phone: its cells follow each other and wrap, and the header is only
 * read out. A table with many columns takes `stack="wide"` and does so wherever it gets narrower than 58rem, as on a
 * tablet. A cell says how it sits there with the `stacked:` variant, such as `stacked:w-full` for a line of its own.
 */
function Table({className, stack, ...props}: React.ComponentProps<'table'> & {stack?: boolean | 'wide'}) {
  return (
    <div
      data-slot="table-container"
      className={cn('relative w-full overflow-x-auto', stack === 'wide' && '@container/table')}
    >
      <table
        data-slot="table"
        data-stack={stack === 'wide' ? 'wide' : stack || undefined}
        className={cn('w-full caption-bottom text-sm stacked:block', className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({className, ...props}: React.ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={cn('[&_tr]:border-b stacked:sr-only', className)} {...props} />;
}

function TableBody({className, ...props}: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot="table-body"
      className={cn('last:[&_tr:last-child]:border-0 stacked:block', className)}
      {...props}
    />
  );
}

function TableFooter({className, ...props}: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn('border-t bg-muted/50 font-medium [&>tr]:last:border-b-0', className)}
      {...props}
    />
  );
}

function TableRow({className, ...props}: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted',
        'stacked:flex stacked:flex-wrap stacked:items-center stacked:gap-x-3 stacked:gap-y-0.5 stacked:px-4 stacked:py-2.5',
        className,
      )}
      {...props}
    />
  );
}

function TableHead({className, ...props}: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'h-9 px-4 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground',
        props.scope === 'row' && 'h-auto py-2.5 text-sm whitespace-normal text-foreground',
        'stacked:block stacked:h-auto stacked:p-0',
        className,
      )}
      {...props}
    />
  );
}

function TableCell({className, ...props}: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn('px-4 py-2.5 align-middle stacked:block stacked:p-0', className)}
      {...props}
    />
  );
}

function TableCaption({className, ...props}: React.ComponentProps<'caption'>) {
  return (
    <caption data-slot="table-caption" className={cn('mt-4 text-sm text-muted-foreground', className)} {...props} />
  );
}

export {Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption};
