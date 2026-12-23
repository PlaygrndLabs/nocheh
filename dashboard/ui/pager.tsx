/** Previous and next page controls. */
import * as React from 'react';
import {ChevronLeft, ChevronRight} from 'lucide-react';
import {Button} from '@/components/ui/button';

/** Hidden when everything fits on one page; a summary still shows. */
export function Pager({
  page,
  hasNext,
  onPage,
  summary,
  labels = ['Previous', 'Next'],
}: {
  page: number;
  hasNext: boolean;
  onPage: (page: number) => void;
  summary?: React.ReactNode;
  /** The two buttons' words, such as Newer and Older for a log. */
  labels?: [string, string];
}) {
  if (page === 0 && !hasNext)
    return summary ? <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">{summary}</p> : null;
  return (
    <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5">
      <p className="text-xs text-muted-foreground">{summary}</p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page === 0} onClick={() => onPage(page - 1)}>
          <ChevronLeft aria-hidden /> {labels[0]}
        </Button>
        <Button variant="outline" size="sm" disabled={!hasNext} onClick={() => onPage(page + 1)}>
          {labels[1]} <ChevronRight aria-hidden />
        </Button>
      </div>
    </div>
  );
}
