/** Words written elsewhere, such as a message, a note or a text about to be sent: shown as they are, in a quiet box. */
import * as React from 'react';
import {cn} from '../lib/utils';

/** Long words scroll inside the box. `mono` is for a command or an address. */
export function Quote({className, mono, ...props}: React.ComponentProps<'blockquote'> & {mono?: boolean}) {
  return (
    <blockquote
      dir="auto"
      className={cn(
        'max-h-72 overflow-auto rounded-md bg-muted px-3 py-2.5 text-sm break-words whitespace-pre-wrap',
        mono && 'font-mono',
        className,
      )}
      {...props}
    />
  );
}
