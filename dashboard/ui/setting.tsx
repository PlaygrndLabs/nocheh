/** Settings: one row per setting, and a card for one thing that is on or off. */
import * as React from 'react';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {cn} from '@/lib/utils';
import {Details} from './details';
import {Section} from './section';

/** One row of a settings card: what it is on the left, its control on the right. `more` is rarely needed detail, folded. */
export function SettingRow({
  title,
  description,
  more,
  htmlFor,
  children,
  className,
  stack,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  more?: React.ReactNode;
  htmlFor?: string;
  children: React.ReactNode;
  className?: string;
  stack?: boolean;
}) {
  return (
    <div
      data-setting-row
      className={cn(
        'flex flex-col gap-3 border-t px-4 py-3.5 first:border-t-0',
        !stack && 'sm:flex-row sm:items-center sm:justify-between sm:gap-6',
        // A switch alone is small enough to stay beside its words on a phone.
        !stack &&
          'not-has-[[data-slot=input]]:has-[[data-slot=switch]]:flex-row not-has-[[data-slot=input]]:has-[[data-slot=switch]]:items-center',
        className,
      )}
    >
      <div className="min-w-0 flex-1 sm:max-w-2xl">
        <Label htmlFor={htmlFor} className="leading-5">
          {title}
        </Label>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        {more && (
          <Details summary="More" className="mt-1">
            <div className="space-y-1 text-sm text-muted-foreground">{more}</div>
          </Details>
        )}
      </div>
      <div className={cn('min-w-0', !stack && 'shrink-0 not-has-[[data-slot=switch]]:sm:w-72')}>{children}</div>
    </div>
  );
}

/**
 * A card for one thing that is on or off, such as a connection or off-site copies. Its switch comes first, at the
 * top right, and the card's other settings show under it only while it is on. `open` shows them while it is off too,
 * for a setup that has to happen before it can be turned on. `offText` says what off means.
 */
export function ToggleCard({
  id,
  title,
  label,
  description,
  offText,
  badge,
  checked,
  onChange,
  disabled,
  open,
  className,
  children,
}: {
  /** The switch's id; the title's is this with `-title`. */
  id: string;
  title: React.ReactNode;
  /** The switch's name for screen readers and tests, such as "Use Notion". */
  label: string;
  description?: React.ReactNode;
  offText?: React.ReactNode;
  /** Beside the title: a status badge or a Not saved mark. */
  badge?: React.ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  open?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const shown = (checked || open) && !!children;
  return (
    <Section aria-labelledby={id + '-title'} className={className}>
      <div data-setting-row className="flex items-start justify-between gap-4 px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 id={id + '-title'} className="text-sm font-semibold">
              {title}
            </h2>
            {badge}
          </div>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          {!checked && offText && <p className="mt-0.5 text-sm text-muted-foreground">{offText}</p>}
        </div>
        <Switch
          id={id}
          aria-label={label}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
          className="mt-0.5"
        />
      </div>
      {shown && <div className="border-t">{children}</div>}
    </Section>
  );
}
