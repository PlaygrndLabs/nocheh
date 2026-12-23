/**
 * The members' app's own small pieces: the heading over a part of a sheet and the line an empty list shows. What the
 * owner's pages need too is in dashboard/ui. Nothing here calls an API.
 */
import * as React from 'react';
import {cn} from '../lib/utils';

/** A small heading over a part of a sheet, such as Whose turn. */
export function PartTitle({className, ...props}: React.ComponentProps<'h3'>) {
  return <h3 className={cn('text-[13px] font-medium text-muted-foreground', className)} {...props} />;
}

/** What a list says when it holds nothing. */
export function Nothing({children, className}: {children: React.ReactNode; className?: string}) {
  return (
    <p className={cn('px-4 py-8 text-center text-sm text-balance text-muted-foreground', className)}>{children}</p>
  );
}
