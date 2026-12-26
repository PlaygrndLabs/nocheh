/** Extra detail that stays folded until it is asked for. */
import * as React from 'react';
import {ChevronRight} from 'lucide-react';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';

/**
 * Collapsible extra detail, closed by default. What was typed inside stays while it is folded. `open` may turn on later,
 * once the page knows; turning it off leaves the fold as it is. With `onOpenChange` the one who shows it keeps whether
 * it is open.
 */
export function Details({
  summary,
  children,
  className,
  open = false,
  onOpenChange,
}: {
  summary: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [shown, setShown] = React.useState(open);
  React.useEffect(() => {
    if (open) setShown(true);
  }, [open]);
  return (
    <Collapsible
      {...(onOpenChange ? {open, onOpenChange} : {open: shown, onOpenChange: setShown})}
      className={className}
    >
      <CollapsibleTrigger className="group/details flex items-center gap-1 rounded-sm text-left text-sm font-medium text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 transition-transform group-data-[state=open]/details:rotate-90"
        />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent forceMount className="pt-2.5 data-[state=closed]:hidden">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Raw data for the curious, behind a disclosure. */
export function Technical({value, summary = 'Technical details'}: {value: unknown; summary?: string}) {
  return (
    <Details summary={summary}>
      <pre className="max-h-80 overflow-auto rounded-lg bg-muted p-3 text-xs">{JSON.stringify(value, null, 2)}</pre>
    </Details>
  );
}
