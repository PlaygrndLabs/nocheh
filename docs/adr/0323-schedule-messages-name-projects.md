# ADR-0323: Schedule messages name projects, not their ids

<status>
Accepted on 2026-11-29, after a live test: a new schedule's message said "📝 Does: … tasks in the Lumen project (scope id
…)" with the project's 64-character id. Amends the message of [ADR-0294](0294-show-why-each-action-is-allowed.md).
</status>

## Context

- The message about a new or changed schedule shows the instruction Nocheh saved (ADR-0294). The agent writes that
  instruction, and it often copies the project id the task tools gave it, so that each run reads the right list.
- An id means nothing to the person reading the message, and the run needs it, so the saved instruction must keep it.

## Decision

1. The message, and its text after a Pause, Start or Delete press, shows each project id in the instruction as the
   project's name. An id in brackets of its own, with words such as "scope id" before it, is left out when the
   instruction already names the project, and is the name in brackets when it does not. Other ids stay as they are.
2. The owner's private chat names every project. A member's own chat names only the projects of the groups that member
   reads (the same rule as their task boards); any other project id stays an id, so the message never tells a member a
   project's name they could not read.
3. The saved instruction, its runs and the Schedules page are unchanged. Approval cards keep showing the exact text.

## Consequences

- No new storage and no change to the agent: `namedProjects` in `src/stores/schedule-notices.ts` rewrites only the shown
  text.
- Task ids and other ids in an instruction still show; a later change can name them the same way if they turn up.
