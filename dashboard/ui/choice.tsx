/**
 * One choice out of a few: pills in a row that wraps, cards that explain each choice, numbers that switch what a list
 * shows, one choice per line in a sheet, and the heading that opens such a list. The owner's pages, the owner's phone
 * app and the members' app all choose with these; nothing here calls an API.
 */
import * as React from 'react';
import {Check, ChevronDown} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {useChosenInView} from '../lib/in-view';
import {cn} from '../lib/utils';
import {Dot, type Tone} from './status';

/** Pills in a row that wraps, such as a to-do's stage or a page's filter: one is chosen, and it is filled. */
export function ChoiceChips<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  size = 'default',
}: {
  label: string;
  value: T | null;
  /** `count` shows small after the words; an `icon` or a `tone`, as a dot, stands before them. */
  options: {
    value: T;
    label: string;
    count?: number | null;
    icon?: React.ComponentType<{className?: string}>;
    tone?: Tone;
  }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** `sm` for the filters above a table; the default is big enough for a thumb. */
  size?: 'sm' | 'default';
}) {
  const row = useChosenInView(value, options);
  return (
    <ToggleGroup
      ref={row}
      type="single"
      role="radiogroup"
      aria-label={label}
      variant="outline"
      spacing={size === 'sm' ? 1.5 : 2}
      value={value ?? ''}
      disabled={disabled}
      // One is always chosen: a tap on the chosen one leaves it chosen.
      onValueChange={next => next && onChange(next as T)}
      className={cn(
        'flex-wrap',
        // A filter keeps to one line on a phone and scrolls sideways; wrapped, it would push the list off the screen.
        size === 'sm'
          ? 'max-w-full max-sm:-mx-4 max-sm:w-auto max-sm:max-w-none max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none]'
          : 'w-full',
      )}
    >
      {options.map(option => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className={cn(
            'gap-1.5 rounded-full shadow-none data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground',
            size === 'sm' ? 'h-7 shrink-0 px-3 font-normal' : 'h-9 px-3.5',
          )}
        >
          {option.tone && <Dot tone={option.tone} />}
          {option.icon && <option.icon className="size-3.5" />}
          <span className="max-w-[18rem] min-w-0 truncate" dir="auto" title={option.label}>
            {option.label}
          </span>
          {option.count !== undefined && option.count !== null && (
            <span className="text-xs tabular-nums opacity-70">{option.count}</span>
          )}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Pills of which any number can be on, such as the days a task repeats on. */
export function ChoiceToggles<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T[];
  options: {value: T; label: React.ReactNode}[];
  onChange: (value: T[]) => void;
}) {
  return (
    <ToggleGroup
      type="multiple"
      aria-label={label}
      variant="outline"
      size="sm"
      spacing={1}
      value={value}
      onValueChange={next => onChange(next as T[])}
      className="flex-wrap"
    >
      {options.map(option => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className="h-7 px-2 text-xs font-normal shadow-none data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** A few choices side by side that each need a line of explanation, such as how much Nocheh does without asking. */
export function ChoiceCards<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  label: string;
  value: T;
  options: {value: T; title: React.ReactNode; text: React.ReactNode; disabled?: boolean}[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** How many stand beside each other, such as `sm:grid-cols-2`. */
  className?: string;
}) {
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      aria-label={label}
      variant="outline"
      spacing={2}
      value={value}
      disabled={disabled}
      onValueChange={next => next && onChange(next as T)}
      className={cn('grid w-full items-stretch', className)}
    >
      {options.map(option => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className="h-auto flex-col items-start justify-start gap-0.5 rounded-lg px-3 py-2.5 text-left whitespace-normal shadow-none hover:bg-muted/50 hover:text-foreground data-[state=on]:border-primary data-[state=on]:bg-muted/50 data-[state=on]:text-foreground data-[state=on]:ring-1 data-[state=on]:ring-primary"
        >
          <span className="flex flex-wrap items-center gap-2">{option.title}</span>
          <span className="font-normal text-muted-foreground">{option.text}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** One number of a phone page: what it counts, the count, and a few words under it. */
export type Tile<T extends string> = {
  value: T;
  label: string;
  count: number | undefined;
  note?: string;
  tone?: 'bad' | 'good';
};
/** A phone page's numbers, side by side. Each also switches what the list shows: the chosen one is outlined. */
export function ChoiceTiles<T extends string>({
  label,
  value,
  tiles,
  loading,
  onChange,
}: {
  label: string;
  value: T;
  tiles: Tile<T>[];
  loading?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      aria-label={label}
      variant="outline"
      spacing={2}
      value={value}
      onValueChange={next => next && onChange(next as T)}
      className={cn(
        'grid w-full',
        tiles.length === 4 ? 'grid-cols-4' : tiles.length === 3 ? 'grid-cols-3' : 'grid-cols-2',
      )}
    >
      {tiles.map(tile => (
        <ToggleGroupItem
          key={tile.value}
          value={tile.value}
          className={cn(
            'h-auto w-full min-w-0 flex-col items-start justify-start gap-1.5 rounded-xl bg-card p-3 text-left whitespace-normal hover:bg-card hover:text-foreground data-[state=on]:border-primary data-[state=on]:bg-card data-[state=on]:ring-1 data-[state=on]:ring-primary',
            tiles.length === 4 && 'px-2.5 py-2.5',
          )}
        >
          <span className="text-xs font-normal text-muted-foreground">{tile.label}</span>
          {loading ? (
            <Skeleton className="h-6 w-8" />
          ) : (
            <span className="text-2xl leading-none font-semibold tabular-nums">{tile.count ?? 0}</span>
          )}
          {tile.note !== undefined && (
            <span
              className={cn(
                'text-xs leading-tight font-normal text-muted-foreground',
                !loading && tile.tone === 'bad' && 'text-destructive',
                !loading && tile.tone === 'good' && 'text-success',
              )}
            >
              {loading ? '\u00a0' : tile.note}
            </span>
          )}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** One choice of a sheet's list, such as a project: its name, a note beside it, and a tick on the chosen one. */
export function ChoiceRow({
  chosen,
  onChoose,
  icon: Icon,
  children,
  note,
  inside,
}: {
  chosen: boolean;
  onChoose: () => void;
  icon?: React.ComponentType<{className?: string}>;
  children: React.ReactNode;
  note?: React.ReactNode;
  /** How many steps in it stands: 1 for a choice inside the one above it, such as a project's group. */
  inside?: 0 | 1 | 2;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      onClick={onChoose}
      className={cn(
        'flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-sm outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50',
        chosen && 'bg-accent font-medium',
        // A step is the icon and its gap, so a name inside another starts under that one's name.
        inside === 1 && 'pl-10',
        inside === 2 && 'pl-17',
      )}
    >
      {Icon && <Icon className="size-4 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 break-words" dir="auto">
        {children}
      </span>
      {note !== undefined && <span className="font-normal text-muted-foreground tabular-nums">{note}</span>}
      <Check className={cn('size-4 shrink-0', !chosen && 'invisible')} aria-hidden />
    </button>
  );
}

/** A page's heading that is also its main choice, such as which project's list shows. */
export function PickerButton({
  children,
  note,
  onClick,
  label,
}: {
  children: React.ReactNode;
  note?: React.ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <Button
      variant="ghost"
      aria-label={label}
      onClick={onClick}
      className="-ml-2.5 h-10 max-w-full min-w-0 shrink gap-1.5 px-2.5 text-xl font-semibold tracking-tight"
    >
      <span className="truncate" dir="auto">
        {children}
      </span>
      <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
      {note && <span className="ml-1 shrink-0 text-sm font-normal text-muted-foreground">{note}</span>}
    </Button>
  );
}
