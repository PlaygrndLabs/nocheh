# ADR-0388: The owner marks a failed task as seen

<status>
Proposed on 2026-12-15, after System › Health kept showing old failed and uncertain background tasks that the owner
had already looked at. Extends [ADR-0313](0313-problem-notices-are-off-by-default.md) (problem notices and the red count)
and [ADR-0344](0344-a-task-that-changed-nothing-is-not-uncertain.md) (failed versus uncertain reviews). Accepted once the
owner merges it.
</status>

<context>
- Health counts every task whose state is failed or uncertain (`ambiguous`). Those states are closed: nothing retries
  them on its own, and Retry failed skips them.
- Records are kept forever, so a task that failed once stays on Health, in the red count and in problem notice totals
  until someone writes to the database.
- The owner wants to say "I saw this" without losing the record.
</context>

<decision>
- A new control-store table `workflow_seen(workflow_id, state, updated_at, seen_by, seen_at)` holds one row per mark.
  It is only added to; nothing is deleted, and the task itself is not changed.
- A mark covers the task as the owner saw it: its state and its record's `updated_at`. It counts only while both still
  match. A retry writes the record, so a task that fails again after a retry counts again. A new task always counts.
- Only `failed` and `ambiguous` tasks can be marked. A task that will retry (`retryable_failed`) clears on its own.
- `POST /v1/workflows/seen` (owner only) takes `{id}` for one task or `{state: "failed" | "ambiguous"}` for every task
  in that state. A task already marked keeps its first mark. It answers `{marked}`.
- `GET /v1/workflows/health` leaves marked tasks out of each count and adds `seen: {failed, ambiguous}`. Health's
  lines, the System menu's red count and problem notices read these counts, so all three drop marked tasks.
- The task list and a task's detail add `seen_at` and `seen_by` for a current mark.
- Dashboard: "Mark as seen" beside Review on Health's failed and uncertain lines (all tasks in that line, after a
  confirmation); on each failed or uncertain row of Background work › Tasks and in a task's drawer; "Mark all as seen"
  on the list when it is filtered to Failed or Uncertain. A marked row shows "Seen"; the drawer shows when and by whom.
- `seen_by` is `owner`: only the owner reaches these routes.
</decision>

<consequences>
- Old failures stop crowding Health, and the history stays complete.
- Problem notice totals drop by the marked tasks, so the next failure is news again, as after a retry.
- There is no "unmark". The marked tasks stay listed under their status in Background work.
- The button labels follow the rest of the dashboard's built-in labels, which Settings does not edit.
</consequences>
