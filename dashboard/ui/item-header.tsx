/** The top of one thing's own page: where it sits, what it is, and the way to its neighbours. */
import * as React from 'react';
import {ChevronRight} from 'lucide-react';

/** How the open thing's own header tells its page what is open, for the browser's tab and history. */
export const OpenItemContext = React.createContext<(name: string) => void>(() => {});

/** A step above the thing: the page it is listed on, or what holds it. */
export type Step = {label: React.ReactNode; href: string};

/** The steps above a thing, from the outside in, each a link. */
export function PathLine({path}: {path: Step[]}) {
  return (
    <nav aria-label="Where this is">
      <ol className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-sm text-muted-foreground">
        {path.map((step, index) => (
          <li key={index} className="flex min-w-0 items-center gap-1">
            <a
              href={step.href}
              dir="auto"
              className="max-w-56 truncate rounded-sm underline-offset-4 pointer-coarse:py-2 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {step.label}
            </a>
            <ChevronRight aria-hidden className="size-3.5 shrink-0" />
          </li>
        ))}
      </ol>
    </nav>
  );
}

/**
 * `path` goes from the outside in, each step a link: "All chats › Aurora field guide › Aurora planning". The thing itself
 * is the title under it, and names the browser's tab too. `aside` is on the right: other things of the same kind, and
 * what can be done with this one.
 */
export function ItemHeader({
  path,
  title,
  badges,
  aside,
  children,
}: {
  path: Step[];
  title: React.ReactNode;
  badges?: React.ReactNode;
  aside?: React.ReactNode;
  /** Quiet lines under the title. */
  children?: React.ReactNode;
}) {
  const setOpenItem = React.useContext(OpenItemContext);
  const name = typeof title === 'string' ? title : '';
  React.useEffect(() => {
    setOpenItem(name);
    return () => setOpenItem('');
  }, [setOpenItem, name]);
  return (
    <div className="space-y-1">
      <PathLine path={path} />
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <header className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="min-w-0 text-lg font-semibold break-words" dir="auto">
              {title}
            </h2>
            {badges}
          </div>
          {children}
        </header>
        {aside && <div className="flex flex-wrap items-center gap-2">{aside}</div>}
      </div>
    </div>
  );
}
