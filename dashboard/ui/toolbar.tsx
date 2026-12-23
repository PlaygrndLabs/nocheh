/** What stands above a table: the filters on the left, the search and the other choices on the right. */
import * as React from 'react';
import {Search, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {cn} from '../lib/utils';

export function Toolbar({className, ...props}: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between', className)}
      {...props}
    />
  );
}

/**
 * A search box. `label` names it for a screen reader; leave it out when a visible label does. `onClear` puts a button in
 * the box that empties a search which runs only when it is sent.
 */
export function SearchField({
  label,
  size = 'default',
  onClear,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, 'size' | 'type'> & {
  label?: string;
  size?: 'sm' | 'default';
  onClear?: () => void;
}) {
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        type="search"
        aria-label={label}
        className={cn(
          'pl-9',
          size === 'sm' && 'h-8 text-sm',
          onClear && 'pr-9 [&::-webkit-search-cancel-button]:hidden',
        )}
        {...props}
      />
      {onClear && props.value && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Clear search"
          className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground"
          onClick={onClear}
        >
          <X aria-hidden />
        </Button>
      )}
    </div>
  );
}
