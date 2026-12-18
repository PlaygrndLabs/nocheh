# ADR-0419: An agreed meeting stays open, and a stray item id is a new task

<status>
Proposed on 2026-12-18, after the second real-model check of the task read instruction (50 cases, three runs each:
148 passed, 2 wrong changes). Refines [ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md) and
[ADR-0406](0406-a-to-do-list-in-a-group-is-read-as-tasks.md). Accepted once the owner merges it.
</status>

<context>
- A like on a proposed meeting time was read as finishing the meeting task, and its day was lost. Across every run of
  both like cases the model put the task at done, more often than in earlier checks.
- Outside a to-do list, the model sometimes named a new task with a list item's short id ("n1"). Only a list read has
  such ids, so the change was dropped and the ask lost.
</context>

<decision>
- `tasks.auto_update`: agreeing to something that still has to happen, such as a meeting or a plan, does not finish its
  task; it keeps its stage and gets the agreed day as its due.
- A read that is not a list read takes a task named with an "n" id that is not one of its tasks as a new task.
- `tools/acceptance/task_read_eval.py`: both like cases also fail when the task is put at done or dropped.
</decision>

<consequences>
- A meeting task stays on the list until the meeting is reported as held or the task is closed.
- Checks: `test/store-task-reads.test.ts`, the real-model check on the same 50 cases.
</consequences>
