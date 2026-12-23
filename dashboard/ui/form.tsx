/** Form pieces: a labelled field, a secret's field, and a small set of exclusive choices. */
import * as React from 'react';
import {Checkbox} from '@/components/ui/checkbox';
import {Field, FieldDescription, FieldError, FieldLabel} from '@/components/ui/field';
import {Input} from '@/components/ui/input';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {cn} from '@/lib/utils';
import {Dot, type Tone} from './status';

/** One form field: its label, the control, and under it what went wrong or a hint. */
export function FormField({
  label,
  hint,
  error,
  htmlFor,
  aside,
  className,
  labelHidden,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  htmlFor?: string;
  /** Small words at the right of the label, such as "optional". */
  aside?: React.ReactNode;
  className?: string;
  /** The field sits under a column heading that names it, so its own label shows only on a phone. */
  labelHidden?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Field data-setting-row data-invalid={error ? true : undefined} className={cn('gap-1.5', className)}>
      <div className={cn('flex items-baseline justify-between gap-2', labelHidden && 'sm:sr-only sm:w-px!')}>
        <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
        {aside && <span className="text-xs text-muted-foreground">{aside}</span>}
      </div>
      {children}
      {error ? (
        <FieldError className="text-xs">{error}</FieldError>
      ) : (
        hint && <FieldDescription className="mt-0! text-xs">{hint}</FieldDescription>
      )}
    </Field>
  );
}

/**
 * A password-style field for a secret. Once one is saved and nothing new is typed, it shows masked dots and a
 * green "Saved" mark, so a saved secret never looks empty.
 */
export function SecretInput({
  saved,
  placeholder,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, 'type'> & {saved?: boolean}) {
  const showSaved = !!saved && !props.value;
  return (
    <div className="relative">
      <Input
        type="password"
        autoComplete="off"
        placeholder={showSaved ? '••••••••••••' : placeholder}
        className={cn(showSaved && 'pr-20 placeholder:text-foreground', className)}
        {...props}
      />
      {showSaved && (
        <span className="pointer-events-none absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-1.5 text-xs text-muted-foreground">
          <Dot tone="good" className="size-1.5" />
          Saved
        </span>
      )}
    </div>
  );
}

/** One thing to tick, such as a group that takes part. The whole line can be pressed; `hint` explains it underneath. */
export function TickLine({
  checked,
  onChange,
  disabled,
  hint,
  aside,
  className,
  children,
}: {
  /** Leave it out for a tick that only reports what it changes to. */
  checked?: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  hint?: React.ReactNode;
  /** Quiet words at the right, such as a group's state. */
  aside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label
      className={cn('flex items-start gap-2.5 text-sm', disabled ? 'cursor-not-allowed' : 'cursor-pointer', className)}
    >
      <Checkbox
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onCheckedChange={next => onChange(next === true)}
      />
      <span className="min-w-0 flex-1">
        {children}
        {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
      </span>
      {aside && <span className="shrink-0 text-xs text-muted-foreground">{aside}</span>}
    </label>
  );
}

/** A small set of exclusive choices shown side by side; one is always chosen. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  size = 'md',
  full,
}: {
  value: T;
  /** A tone shows as a dot beside the chosen option, for example green for On. */
  options: {value: T; label: React.ReactNode; tone?: Tone}[];
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  /** Takes the whole width with equal, taller options: the main switch of a phone page. */
  full?: boolean;
}) {
  // The group reads an empty value as nothing chosen, but a filter's "All" is a choice whose value may be empty.
  const name = (item: T) => item || 'empty-value';
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      aria-label={label}
      spacing={0.5}
      value={name(value)}
      disabled={disabled}
      onValueChange={next => {
        const chosen = options.find(option => name(option.value) === next);
        if (chosen) onChange(chosen.value);
      }}
      className={cn('max-w-full rounded-lg bg-muted p-[3px]', full && 'w-full')}
    >
      {options.map(option => (
        <ToggleGroupItem
          key={option.value}
          value={name(option.value)}
          className={cn(
            'min-w-0 gap-1.5 border border-transparent px-2.5 text-muted-foreground hover:bg-transparent hover:text-foreground',
            'data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm dark:data-[state=on]:border-input dark:data-[state=on]:bg-input/30',
            // A long choice takes a second line on a phone, so the last one never leaves its window.
            'max-sm:shrink max-sm:whitespace-normal',
            full ? 'h-auto min-h-9 flex-auto px-2' : size === 'sm' ? 'h-auto min-h-6 text-xs' : 'h-auto min-h-[30px]',
          )}
        >
          {value === option.value && option.tone && <Dot tone={option.tone} />}
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
