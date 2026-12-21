/** Rules of the GitHub card (ADR-0209), kept apart from the page so tests need no browser. */

/**
 * Whether the card offers Disconnect. Without the app it still does while copies remain:
 * a Disconnect that forgot the app but could not reach the store is pressed again to
 * remove the fetchers, the copies and their files.
 */
export function offersDisconnect(status: {connected: boolean; reconnect: boolean; copies: unknown[] | null}): boolean {
  return status.connected || status.reconnect || (status.copies?.length ?? 0) > 0;
}

/**
 * The row a running Copy shows its progress in: the row of that name in any case, since
 * the owner may type a listed name in another case. Null while the copy has no row yet,
 * as for a name the app does not list; the field it was typed in then shows the progress.
 */
export function copyingRow(copying: string | null, names: string[]): string | null {
  if (copying === null) return null;
  const wanted = copying.toLowerCase();
  return names.find(name => name.toLowerCase() === wanted) ?? null;
}

/** How the reads of a linked repository's pull requests stand (ADR-0450), as /github-projects shows them. */
export type PullReads = {pulls: number; read_at: string | null; filled: boolean; problem: string | null};

const pullProblems: Record<string, string> = {
  github_pulls_not_allowed:
    'GitHub refused its pull requests. Allow Nocheh’s app to read pull requests on GitHub, then accept the change there.',
  github_repo_not_readable: 'Nocheh’s app cannot read this repository. Add it with Choose repositories.',
  github_app_refused: 'GitHub refused Nocheh’s app. Connect GitHub again.',
};

/**
 * The line under a project's repository about its pull requests, which its task lists read beside the project's
 * messages. `problem` is true when the last read failed; a lasting one needs the owner on GitHub.
 */
export function pullsLine(
  reads: PullReads | null | undefined,
  ago: (value: string) => string,
): {text: string; problem: boolean} {
  if (!reads) return {text: 'Its pull requests are read for the task lists within a few minutes.', problem: false};
  if (reads.problem)
    return {
      text:
        pullProblems[reads.problem] ??
        'Nocheh could not read its pull requests last time. It tries again every 5 minutes.',
      problem: true,
    };
  const count = reads.pulls.toLocaleString('en-US') + (reads.pulls === 1 ? ' pull request' : ' pull requests');
  if (!reads.filled)
    return {text: 'Reading its pull requests for the task lists: ' + count + ' so far.', problem: false};
  return {
    text: count + ' read for the task lists' + (reads.read_at ? ', checked ' + ago(reads.read_at) : '') + '.',
    problem: false,
  };
}
