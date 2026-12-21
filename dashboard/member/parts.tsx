/**
 * The members' app's own pieces, each put together from shadcn/ui parts (dashboard/components/ui, ADR-0454): a button
 * that shows it is working, a form field with its label, tap-sized choices, one choice per row in a sheet, the heading
 * that picks a project, a section card with its count, and the line an empty list shows. Nothing here calls an API.
 */
import * as React from 'react';
import {Check, ChevronDown} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Field, FieldDescription, FieldError, FieldLabel} from '@/components/ui/field';
import {Spinner} from '@/components/ui/spinner';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {cn} from '../lib/utils';

/** A shadcn Button that says it is working: a spinner, and no second tap until the answer is in. */
export function Action({busy, disabled, children, ...props}: React.ComponentProps<typeof Button> & {busy?: boolean}) {
  return (
    <Button type="button" {...props} disabled={busy || disabled} aria-busy={busy || undefined}>
      {busy && <Spinner role="presentation" aria-label={undefined} aria-hidden />}
      {children}
    </Button>
  );
}

/** One form field: its label, the control, and under it what went wrong or a hint. */
export function FormField({
  label,
  htmlFor,
  hint,
  error,
  className,
  children,
}: {
  label: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Field
      data-invalid={error ? true : undefined}
      // A select fills its field as an input does.
      className={cn('gap-2 [&_[data-slot=native-select-wrapper]]:w-full', className)}
    >
      <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
      {children}
      {error ? (
        <FieldError>{error}</FieldError>
      ) : (
        hint && <FieldDescription className="text-xs">{hint}</FieldDescription>
      )}
    </Field>
  );
}

/** A small heading over a part of a sheet, such as Whose turn. */
export function PartTitle({className, ...props}: React.ComponentProps<'h3'>) {
  return <h3 className={cn('text-[13px] font-medium text-muted-foreground', className)} {...props} />;
}

/** Tap-sized choices in a row that wraps, such as a to-do's stage: one is chosen, and it is filled. */
export function ChoiceChips<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T | null;
  options: {value: T; label: React.ReactNode}[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      aria-label={label}
      variant="outline"
      spacing={2}
      value={value ?? ''}
      disabled={disabled}
      // One is always chosen: a tap on the chosen one leaves it chosen.
      onValueChange={next => next && onChange(next as T)}
      className="w-full flex-wrap"
    >
      {options.map(option => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className="h-9 rounded-full px-3.5 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
        >
          <span className="max-w-[12rem] truncate" dir="auto">
            {option.label}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** One choice of a sheet's list, such as a project: its name, and a tick on the chosen one. */
export function ChoiceRow({
  chosen,
  onChoose,
  children,
}: {
  chosen: boolean;
  onChoose: () => void;
  children: React.ReactNode;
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
      )}
    >
      <span className="min-w-0 flex-1 truncate" dir="auto">
        {children}
      </span>
      <Check className={cn('size-4 shrink-0', !chosen && 'invisible')} aria-hidden />
    </button>
  );
}

/** A page's heading that is also its main choice, such as which project's list shows. */
export function PickerButton({
  children,
  onClick,
  label,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <Button
      variant="ghost"
      aria-label={label}
      onClick={onClick}
      className="-ml-2.5 h-10 max-w-full gap-1.5 px-2.5 text-xl font-semibold tracking-tight"
    >
      <span className="truncate" dir="auto">
        {children}
      </span>
      <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
    </Button>
  );
}

/** A card for one part of a page, such as the to-do list: its title with a count beside it, then its rows. */
export function SectionCard({
  title,
  count,
  action,
  className,
  children,
}: {
  title: React.ReactNode;
  count?: number;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className={cn('gap-0 overflow-hidden py-0 shadow-xs', className)}>
      <div className="flex min-h-11 items-center gap-2 border-b px-4 py-2">
        <h2 className="text-sm font-semibold" dir="auto">
          {title}
        </h2>
        {count !== undefined && (
          <Badge variant="secondary" className="tabular-nums">
            {count}
          </Badge>
        )}
        {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
      </div>
      {children}
    </Card>
  );
}

/** What a list says when it holds nothing. */
export function Nothing({children, className}: {children: React.ReactNode; className?: string}) {
  return (
    <p className={cn('px-4 py-8 text-center text-sm text-balance text-muted-foreground', className)}>{children}</p>
  );
}
