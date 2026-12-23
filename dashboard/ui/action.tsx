/** Buttons that do more than shadcn's own: one that shows it is working, and a link that looks like a button. */
import * as React from 'react';
import {Button} from '@/components/ui/button';
import {Spinner} from '@/components/ui/spinner';

type ButtonProps = React.ComponentProps<typeof Button>;

/** A Button that says it is working: a spinner, and no second press until the answer is in. */
export function Action({busy, disabled, children, ...props}: ButtonProps & {busy?: boolean}) {
  return (
    <Button {...props} disabled={busy || disabled} aria-busy={busy || undefined}>
      {busy && <Spinner role="presentation" aria-label={undefined} aria-hidden />}
      {children}
    </Button>
  );
}

/** A link that looks like a button. */
export function LinkButton({
  href,
  external,
  variant = 'outline',
  size = 'sm',
  className,
  children,
}: {
  href: string;
  external?: boolean;
  children: React.ReactNode;
} & Pick<ButtonProps, 'variant' | 'size' | 'className'>) {
  return (
    <Button asChild variant={variant} size={size} className={className}>
      <a href={href} {...(external ? {target: '_blank', rel: 'noreferrer'} : {})}>
        {children}
      </a>
    </Button>
  );
}
