# ADR-0428: A read sees the new tasks waiting for the owner

<status>
Proposed on 2026-12-19, after the same work became two tasks on a live install. Refines
[ADR-0415](0415-one-waiting-change-per-task-and-reported-work.md) and
[ADR-0416](0416-unsure-task-changes-come-to-the-owners-private-chat.md). Accepted once the owner merges it.
</status>

<context>
- A read was not sure who would build a piece of work and suggested it as a new task, waiting for the owner. Seconds
  later, a message in another language gave the work to someone; its read could not see the suggestion, so it added the
  task. The owner then pressed Apply on the suggestion, which added the same work again.
- A later message replaces an earlier suggestion only for a listed task (ADR-0415): a new-task suggestion has no task, so
  nothing ever replaced it.
</context>

<decision>
- Each read gets `suggested`: up to ten new tasks earlier reads of the project suggested that still wait for the owner,
  newest first, each by a short name ("s1") and its title.
- `tasks.auto_update`: a message about the same work, in any language, names the suggestion instead of "new"; the same
  holds for "other_tasks" in any language.
- A change that names a suggestion adds a new task, by the suggestion's title unless it sets one, and the suggestion is
  replaced ('superseded'): its message in the owner's private chat says so, and Apply answers that it was already
  answered. A change that is itself unsure replaces it too, so only the newest waits.
- `tools/acceptance/task_read_eval.py`: case `suggested_is_named` (54 cases).
</decision>

<consequences>
- A suggestion and a later message about the same work make one task.
- Apply itself still does not look for a task added since; a read that does not name the suggestion leaves that case open.
- Checks: `test/store-task-reads.test.ts`, the real-model check on the 54 cases.
</consequences>
