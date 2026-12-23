/** Things that were picked, such as chats, people or tags: each one small, with a cross that takes it out again. */
import * as React from 'react';
import {X} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {cn} from '../lib/utils';

export function ChipList({label, className, ...props}: React.ComponentProps<'ul'> & {label: string}) {
  return <ul aria-label={label} className={cn('flex flex-wrap gap-1.5', className)} {...props} />;
}

/** `remove` names what the cross does, such as "Remove Lumen team". In a ChipList pass `item`, so it is a list item. */
export function Chip({
  children,
  remove,
  onRemove,
  disabled,
  item,
}: {
  children: React.ReactNode;
  remove: string;
  onRemove: () => void;
  disabled?: boolean;
  item?: boolean;
}) {
  const Root = item ? 'li' : 'span';
  return (
    <Badge asChild variant="secondary" className="max-w-full gap-0.5 py-0.5 pr-0.5 pl-2.5 font-normal">
      <Root>
        <span className="truncate" dir="auto">
          {children}
        </span>
        <button
          type="button"
          disabled={disabled}
          aria-label={remove}
          onClick={onRemove}
          className="shrink-0 rounded-full p-0.5 text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </Root>
    </Badge>
  );
}
