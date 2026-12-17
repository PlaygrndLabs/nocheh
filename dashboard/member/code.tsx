/**
 * A task's branches on the members' page (ADR-0400): the branches its work is on, each with the last push and the
 * merge request the project's repository reported. A member who may change tasks puts a branch on the task with one
 * tap, from the branches pushed lately that no task names yet, or types its name. Each change saves at once.
 */
import * as React from 'react';
import {GitBranch, GitMerge, X} from 'lucide-react';
import type {MemberCodeBranch, MemberDetail} from '../../src/member-app-wire';
import {Badge, Button, Input} from '../ui/core';
import type {Translate} from './i18n';
import {safeHref} from './shared';

const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9_./+@#-]{0,199}$/;
const LIMIT = 10;
const tones = {opened: 'info', merged: 'good', closed: 'neutral'} as const;

function State({branch, t, moment}: {branch: MemberCodeBranch; t: Translate; moment: (value: string) => string}) {
  const {push, merge} = branch;
  const href = merge?.url ? safeHref(merge.url) : null;
  return (
    <div className="min-w-0 space-y-0.5 text-xs text-muted">
      {merge && (
        <p className="flex flex-wrap items-center gap-1.5">
          <GitMerge aria-hidden className="size-3.5 shrink-0" />
          {href ? (
            <a className="text-accent-text underline" href={href} target="_blank" rel="noopener noreferrer">
              {t('merge_request', {id: String(merge.id)})}
            </a>
          ) : (
            <span>{t('merge_request', {id: String(merge.id)})}</span>
          )}
          <Badge tone={tones[merge.state]}>{t(('merge_' + merge.state) as 'merge_opened')}</Badge>
          {merge.title && (
            <span dir="auto" className="min-w-0 break-words text-fg">
              {merge.title}
            </span>
          )}
        </p>
      )}
      {push ? (
        <p className="break-words">
          {push.by
            ? t('branch_push_by', {when: moment(push.at), who: push.by})
            : t('branch_push', {when: moment(push.at)})}
          {push.title && (
            <>
              {': '}
              <span dir="auto" className="text-fg">
                {push.title}
              </span>
            </>
          )}
        </p>
      ) : (
        !merge && <p>{t('branch_none')}</p>
      )}
    </div>
  );
}

export function Branches({
  task,
  write,
  busy,
  t,
  moment,
  onChange,
}: {
  task: MemberDetail;
  write: boolean;
  busy: boolean;
  t: Translate;
  moment: (value: string) => string;
  onChange: (branches: string[]) => Promise<boolean>;
}) {
  const [typed, setTyped] = React.useState('');
  const code = task.code;
  if (!code || (!write && !code.branches.length)) return null;
  const names = code.branches.map(branch => branch.name);
  const add = async (name: string) => {
    const branch = name.trim();
    if (!branch || names.includes(branch)) return setTyped('');
    if (await onChange([...names, branch])) setTyped('');
  };
  const ok = BRANCH.test(typed.trim());
  return (
    <section className="space-y-2 border-t border-line pt-3" aria-label={t('branches')}>
      <h3 className="text-[13px] font-semibold">{t('branches')}</h3>
      {code.branches.length > 0 && (
        <ul className="space-y-2.5">
          {code.branches.map(branch => (
            <li key={branch.name} className="flex items-start gap-2">
              <GitBranch aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-mono text-[12.5px] break-all" dir="ltr">
                  {branch.name}
                </p>
                <State branch={branch} t={t} moment={moment} />
              </div>
              {write && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={t('branch_remove', {name: branch.name})}
                  onClick={() => void onChange(names.filter(name => name !== branch.name))}
                >
                  <X aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {write && names.length < LIMIT && (
        <>
          {code.choices.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-muted">{t('branch_choices')}</p>
              <div className="flex flex-wrap gap-1.5">
                {code.choices.map(name => (
                  <Button key={name} size="sm" disabled={busy} onClick={() => void add(name)}>
                    <GitBranch aria-hidden />{' '}
                    <span className="font-mono text-[12px]" dir="ltr">
                      {name}
                    </span>
                  </Button>
                ))}
              </div>
            </div>
          )}
          <form
            className="flex gap-2"
            onSubmit={event => {
              event.preventDefault();
              if (ok) void add(typed);
            }}
          >
            <Input
              aria-label={t('branch_name')}
              className="font-mono text-[12.5px]"
              dir="ltr"
              placeholder={t('branch_placeholder')}
              value={typed}
              onChange={event => setTyped(event.target.value)}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
            />
            <Button type="submit" disabled={busy || !ok}>
              {t('branch_add')}
            </Button>
          </form>
        </>
      )}
    </section>
  );
}
