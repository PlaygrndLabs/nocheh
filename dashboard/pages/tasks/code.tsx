/**
 * A task's branches (ADR-0400): the branches its work is on, each with the last push and the merge request the
 * project's repository reported. A branch with something new that no task names yet is offered as a button, so linking
 * takes one tap; any other name can be typed. Each change saves at once, as one ordinary edit of the task, so it shows
 * in the history and can be undone there.
 */
import {useState} from 'react';
import {GitBranch, GitMerge, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {ago} from '../../lib/system-format';
import {StatusBadge} from '../../ui/status';
import {useCommand} from '../memory/shared';
import type {CodeBranch, Detail} from './model';

/** A branch name the task store takes; what GitLab allows beyond it is rare. */
export const branchPattern = /^[A-Za-z0-9_][A-Za-z0-9_./+@#-]{0,199}$/;
export const TASK_BRANCHES = 10;

const mergeWords: Record<
  NonNullable<CodeBranch['merge']>['state'],
  {label: string; tone: 'info' | 'good' | 'neutral'}
> = {
  opened: {label: 'Open', tone: 'info'},
  merged: {label: 'Merged', tone: 'good'},
  closed: {label: 'Closed', tone: 'neutral'},
};

/** One branch in plain words: its merge request, then its last push. */
function BranchState({branch}: {branch: CodeBranch}) {
  const {push, merge} = branch;
  const count = push?.commits ?? null;
  return (
    <div className="min-w-0 space-y-0.5 text-xs text-muted-foreground">
      {merge && (
        <p className="flex flex-wrap items-center gap-1.5">
          <GitMerge aria-hidden className="size-3.5 shrink-0" />
          {merge.url ? (
            <a className="link" href={merge.url} target="_blank" rel="noreferrer">
              Merge request !{merge.id}
            </a>
          ) : (
            <span>Merge request !{merge.id}</span>
          )}
          <StatusBadge tone={mergeWords[merge.state].tone}>{mergeWords[merge.state].label}</StatusBadge>
          {merge.title && (
            <span dir="auto" className="min-w-0 break-words text-foreground">
              {merge.title}
            </span>
          )}
        </p>
      )}
      {push ? (
        <p className="break-words">
          {count === null ? 'Pushed' : count === 1 ? '1 commit' : count + ' commits'}
          {push.by ? ' by ' + push.by : ''} {ago(push.at)}
          {push.title && (
            <>
              {': '}
              <span dir="auto" className="text-foreground">
                {push.title}
              </span>
            </>
          )}
        </p>
      ) : (
        !merge && <p>Nothing pushed yet, as far as GitLab said.</p>
      )}
    </div>
  );
}

export function TaskBranches({
  task,
  editing = false,
  readOnly = false,
}: {
  task: Detail;
  /** The form has unsaved edits: a change here waits, so it never mixes with them. */
  editing?: boolean;
  readOnly?: boolean;
}) {
  const command = useCommand();
  const [typed, setTyped] = useState('');
  const code = task.code;
  if (!code) return null;
  const names = code.branches.map(branch => branch.name);
  const full = names.length >= TASK_BRANCHES;
  const locked = readOnly || editing || command.busy;
  const save = (branches: string[]) => command.run('/tasks/' + task.id, {expected_revision: task.revision, branches});
  const add = async (name: string) => {
    const branch = name.trim();
    if (!branch || names.includes(branch)) return setTyped('');
    if (await save([...names, branch])) setTyped('');
  };
  const typedOk = branchPattern.test(typed.trim());
  return (
    <section className="space-y-3 border-t pt-4" aria-label="Branches">
      <h3 className="text-sm font-semibold">Branches</h3>
      {editing && !readOnly && (
        <p className="text-xs text-muted-foreground">Save or discard your edits to change the branches.</p>
      )}
      {command.error && <p className="text-xs text-destructive">{command.error}</p>}
      {code.branches.length > 0 && (
        <ul className="space-y-2.5" aria-label="Branches of this task">
          {code.branches.map(branch => (
            <li key={branch.name} className="flex items-start gap-2">
              <GitBranch aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-mono text-[12.5px] break-all">{branch.name}</p>
                <BranchState branch={branch} />
              </div>
              {!readOnly && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={locked}
                  aria-label={'Remove branch ' + branch.name}
                  onClick={() => void save(names.filter(name => name !== branch.name))}
                >
                  <X aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && !full && (
        <>
          {code.choices.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                Pushed lately and on no task yet. Tap one to put it on this task.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {code.choices.map(name => (
                  <Button key={name} variant="outline" size="sm" disabled={locked} onClick={() => void add(name)}>
                    <GitBranch aria-hidden /> <span className="font-mono text-xs">{name}</span>
                  </Button>
                ))}
              </div>
            </div>
          )}
          <form
            className="flex gap-2"
            onSubmit={event => {
              event.preventDefault();
              if (typedOk) void add(typed);
            }}
          >
            <Input
              aria-label="Branch name"
              className="font-mono text-[12.5px]"
              placeholder="Or type a branch name"
              value={typed}
              onChange={event => setTyped(event.target.value)}
              disabled={locked}
              autoComplete="off"
              spellCheck={false}
            />
            <Button type="submit" variant="outline" disabled={locked || !typedOk}>
              Add
            </Button>
          </form>
        </>
      )}
    </section>
  );
}
