/** The dashboard's sign-in page. */
import * as React from 'react';
import {LockKeyhole} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {Action} from '../ui/action';
import {FormField} from '../ui/form';
import {LogoMark, Wordmark} from '../ui/logo';

function minutes(until: number): string {
  const left = Math.max(1, Math.ceil((until - Date.now()) / 60000));
  return left >= 120 ? `${Math.round(left / 60)} hours` : `${left} ${left === 1 ? 'minute' : 'minutes'}`;
}

/**
 * The dashboard's sign-in. On the first visit it creates the owner's Nocheh
 * password, which the mini app uses too; after that it asks for it.
 */
export function Login({mode}: {mode: 'create' | 'sign_in'}) {
  const [password, setPassword] = React.useState('');
  const [repeat, setRepeat] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const create = mode === 'create';
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (create && password !== repeat) return setProblem('The two passwords are different.');
    setBusy(true);
    setProblem(null);
    const response = await fetch('/api/nocheh/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({password}),
    }).catch(() => null);
    const value = await response?.json().catch(() => ({}));
    if (response?.ok) return location.reload();
    setBusy(false);
    if (!create) setPassword('');
    setProblem(
      value?.error === 'wrong_password'
        ? value.tries_left > 0 && value.tries_left <= 2
          ? `Wrong password. ${value.tries_left} ${value.tries_left === 1 ? 'try' : 'tries'} left before a pause.`
          : 'Wrong password.'
        : value?.error === 'sign_in_paused'
          ? `Too many wrong passwords. Try again in ${minutes(Number(value.until))}, or run ./bin/nocheh dashboard --clear-pause.`
          : value?.error === 'password_empty'
            ? 'Enter a password.'
            : value?.error === 'password_too_long'
              ? 'Use at most 200 characters.'
              : value?.error === 'owner_password_already_set'
                ? 'A password was just created. Reload the page and sign in.'
                : value?.error === 'password_create_at_home'
                  ? 'Create the password on the Nocheh computer first, then sign in here.'
                  : 'Nocheh could not be reached. Try again in a minute.',
    );
  };
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 p-6">
      <div className="flex items-center gap-2.5">
        <LogoMark className="w-9" />
        <Wordmark className="w-[100px]" />
      </div>
      <div>
        <h1 className="text-lg font-semibold">{create ? 'Create your password' : 'Sign in'}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {create
            ? 'One password for this dashboard and the Telegram mini app.'
            : 'Your Nocheh password. This browser stays signed in for 30 days of use.'}
        </p>
      </div>
      <form onSubmit={submit} className="space-y-4">
        <FormField label="Password" htmlFor="login-password" error={create ? undefined : problem}>
          <Input
            id="login-password"
            type="password"
            autoComplete={create ? 'new-password' : 'current-password'}
            autoFocus
            value={password}
            disabled={busy}
            onChange={e => setPassword(e.target.value)}
          />
        </FormField>
        {create && (
          <FormField label="Repeat the password" htmlFor="login-repeat" error={problem}>
            <Input
              id="login-repeat"
              type="password"
              autoComplete="new-password"
              value={repeat}
              disabled={busy}
              onChange={e => setRepeat(e.target.value)}
            />
          </FormField>
        )}
        <Action type="submit" className="w-full" busy={busy} disabled={!password || (create && !repeat)}>
          <LockKeyhole aria-hidden /> {create ? 'Create password' : 'Sign in'}
        </Action>
      </form>
    </main>
  );
}
