/** Things that sit inside each other, as the rows of one table: what a thing holds is under it, a step further in. */
import * as React from 'react';
import {ChevronRight} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {cn} from '../lib/utils';

type Folds = {
  isOpen: (id: string, byDefault: boolean) => boolean;
  /** Missing while a search shows every row: there is nothing to fold then. */
  toggle?: (id: string, byDefault: boolean) => void;
};
const FoldContext = React.createContext<Folds>({isOpen: (_, byDefault) => byDefault});
const LevelContext = React.createContext(0);
/** What the rows in a row that can be dragged carry: they go with it (ui/drag.tsx). */
const UnderContext = React.createContext<{'data-under'?: ''}>({});

/** A group with more topics than this starts folded, so one busy group does not fill the page. */
export const FEW_TOPICS = 6;
/** "1 topic", "18 topics": how much a row holds. */
export const many = (count: number, one: string, more = one + 's') => `${count} ${count === 1 ? one : more}`;

const KEY = 'nocheh.tree.v1';
const saved = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
};

/**
 * The table a tree is. `columns` name what stands after the name; a row's `cells` come in the same order. What the owner
 * opened or folded is remembered on this device, for each tree apart; `openAll` shows every row, as a search does.
 */
export function Tree({
  label,
  columns,
  openAll,
  wide,
  lines: list,
  children,
}: {
  label: string;
  columns: [string, ...string[]];
  openAll?: boolean;
  /** Its cells need room, so rows stack on a tablet too, as `stack="wide"` does for a table. */
  wide?: boolean;
  /** Its name for ui/drag.tsx, where its rows can be dragged. */
  lines?: string;
  children: React.ReactNode;
}) {
  const [chosen, setChosen] = React.useState(saved);
  const key = (id: string) => label + ':' + id;
  const isOpen = (id: string, byDefault: boolean) => openAll || (chosen[key(id)] ?? byDefault);
  const toggle = (id: string, byDefault: boolean) => {
    const next = {...saved(), [key(id)]: !isOpen(id, byDefault)};
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {}
    setChosen(next);
  };
  const folds: Folds = {isOpen, toggle: openAll ? undefined : toggle};
  return (
    <Table stack={wide ? 'wide' : true} aria-label={label}>
      <TableHeader>
        <TableRow>
          {columns.map(column => (
            <TableHead key={column} scope="col">
              {column}
            </TableHead>
          ))}
          <TableHead scope="col">
            <span className="sr-only">Change</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody data-lines={list}>
        <FoldContext.Provider value={folds}>
          <LevelContext.Provider value={0}>{children}</LevelContext.Provider>
        </FoldContext.Provider>
      </TableBody>
    </Table>
  );
}

/** Lines only between the things at the top, so what is in one of them reads as one piece. */
const row = (level: number) =>
  cn(
    'border-b-0 stacked:relative stacked:gap-y-0 stacked:px-2.5 stacked:py-0',
    level ? 'has-aria-expanded:bg-transparent has-aria-expanded:hover:bg-muted/50' : 'not-first:border-t!',
  );

/** A thin line down from each thing a row is in, as tall as the row, also where its cells wrap. */
const lines = (level: number) =>
  Array.from({length: level}, (_, index) => (
    <span key={index} aria-hidden className="flex w-6 shrink-0 justify-center stacked:w-4">
      <span className="border-l stacked:absolute stacked:inset-y-0" />
    </span>
  ));

/**
 * One thing. With `children` it can be folded; `holds` says in a word or two what is in it, so a folded row still tells.
 * `name` is its plain name, for the fold button.
 */
export function TreeRow({
  id,
  name,
  icon: Icon,
  lead,
  title,
  holds,
  detail,
  cells = [],
  below,
  actions,
  open: byDefault = true,
  quiet,
  line,
  children,
}: {
  id: string;
  name: string;
  icon?: React.ComponentType<{className?: string}>;
  /** In place of the icon, such as the box that ticks a task off. */
  lead?: React.ReactNode;
  title: React.ReactNode;
  holds?: React.ReactNode;
  /** A quiet line under the name. */
  detail?: React.ReactNode;
  cells?: React.ReactNode[];
  /** Where rows stack, the cells stand under the name, in line with it, and the actions stay beside it. */
  below?: boolean;
  actions?: React.ReactNode;
  open?: boolean;
  /** Something that is not in use, such as an archived project. */
  quiet?: boolean;
  /** What a row that can be dragged carries (ui/drag.tsx). */
  line?: Record<`data-${string}`, string>;
  children?: React.ReactNode;
}) {
  const level = React.useContext(LevelContext);
  const under = React.useContext(UnderContext);
  const folds = React.useContext(FoldContext);
  const folder = React.Children.toArray(children).length > 0;
  const open = folder && folds.isOpen(id, byDefault);
  return (
    <>
      <TableRow
        {...under}
        {...line}
        className={cn(
          row(level),
          quiet && 'text-muted-foreground',
          below && 'stacked:pb-1 stacked:pl-[calc(var(--in)+0.625rem)]',
        )}
        style={below ? ({'--in': `${1.5 * level + 3.125}rem`} as React.CSSProperties) : undefined}
      >
        <TableCell
          className={cn(
            'w-full max-w-0 py-0 pl-3 stacked:w-auto stacked:max-w-none stacked:min-w-0 stacked:flex-1',
            below ? 'stacked:-ml-(--in) stacked:basis-[calc(100%+var(--in)-5rem)]' : 'stacked:basis-36',
          )}
        >
          <div className="flex items-stretch gap-2">
            {lines(level)}
            <span className="flex w-6 shrink-0 items-center stacked:w-4 stacked:justify-center">
              {folder && folds.toggle && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground"
                  aria-expanded={open}
                  aria-label={`${open ? 'Hide' : 'Show'} what is in ${name}`}
                  onClick={() => folds.toggle?.(id, byDefault)}
                >
                  <ChevronRight aria-hidden className={cn('size-4 transition-transform', open && 'rotate-90')} />
                </Button>
              )}
            </span>
            <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 py-1">
              {lead}
              {Icon && <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  {title}
                  {holds && <span className="text-xs whitespace-nowrap text-muted-foreground">{holds}</span>}
                </div>
                {detail && (
                  <p className="truncate text-xs text-muted-foreground" dir="auto">
                    {detail}
                  </p>
                )}
              </div>
            </div>
          </div>
        </TableCell>
        {cells.map((cell, index) => (
          <TableCell
            key={index}
            className={cn(
              'min-w-28 py-0 whitespace-nowrap stacked:min-w-0 stacked:empty:hidden',
              below && 'stacked:order-1 stacked:text-xs',
            )}
          >
            {cell}
          </TableCell>
        ))}
        <TableCell className="py-0 pl-0 stacked:empty:hidden">
          {actions && <div className="-mr-2 flex items-center justify-end">{actions}</div>}
        </TableCell>
      </TableRow>
      {open && (
        <UnderContext.Provider value={line ? {'data-under': ''} : under}>
          <LevelContext.Provider value={level + 1}>{children}</LevelContext.Provider>
        </UnderContext.Provider>
      )}
    </>
  );
}

/** A row's name, as the link to the thing itself. */
export function TreeLink({strong, className, ...props}: React.ComponentProps<'a'> & {strong?: boolean}) {
  return (
    <a
      dir="auto"
      className={cn(
        'min-w-0 rounded-sm break-words underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50',
        strong && 'font-medium',
        className,
      )}
      {...props}
    />
  );
}

/** A line inside a tree that is no thing of its own, such as what an empty project says. */
export function TreeNote({children, columns}: {children: React.ReactNode; columns: number}) {
  const level = React.useContext(LevelContext);
  const under = React.useContext(UnderContext);
  return (
    <TableRow {...under} className={cn(row(level), 'hover:bg-transparent')}>
      <TableCell colSpan={columns + 1} className="py-0 pl-3 stacked:w-full">
        <div className="flex items-stretch gap-2">
          {lines(level)}
          <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm text-muted-foreground">
            {children}
          </div>
        </div>
      </TableCell>
    </TableRow>
  );
}
