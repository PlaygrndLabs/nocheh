# ADR-0412: A group's newest to-do list keeps its tasks current and in its order

<status>
Proposed on 2026-12-18, with the same owner request as
[ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md): the tracker should keep the order a team sets in
its own list, and should not ask about tasks that are gone. Extends
[ADR-0406](0406-a-to-do-list-in-a-group-is-read-as-tasks.md),
[ADR-0409](0409-a-task-list-reads-as-a-plain-formatted-list.md) and
[ADR-0410](0410-quiet-tasks-wait-in-a-backlog.md). Accepted once the owner merges it.
</status>

<context>
- A team writes its plan as a to-do list in its group, in the order it wants the work done, and posts a new list
  when the plan changes. Each item is a task (ADR-0406), but the tasks kept no trace of the list's order: a group's
  task list showed them by priority and then by when they were made.
- An item nobody ticks for a month is still the team's plan. The 30 day rule (ADR-0410) would move its task to the
  backlog.
- A change auto update was unsure of waits in Tasks › Updates. When its task went to the trash, the change still
  waited and still counted, with nothing left to apply it to.
</context>

<decision>
- What is kept of a to-do list (`task_checklists.items`) gains each item's place in the list (`n`, from 0). It still
  holds no words.
- A task that is an item of the newest to-do list of a group is on the current part of its project's list, however
  long nothing happened to it. "Newest" is the list with the highest message id among the lists read in that group
  or topic.
- A group's task list and the `/status` reply order tasks by priority, and within one priority by their place on
  that newest list; a task on no list follows, as before (`sort=listed`).
- A change that waits for the owner is neither shown nor counted while its task is in the trash or deleted. It is
  shown again if the task is restored.
</decision>

<consequences>
- A list read before this change holds no places: its tasks keep their old order until the list's next tick or edit
  is read.
- A group that stops using lists keeps the tasks of its last list current until they are finished, trashed or taken
  off the list.
- How a team's list maps to priority (such as "P1 is the most urgent") is not decided here: the reader sets a
  priority only when the messages say so.
- Checks: `test/store-task-reads.test.ts`.
</consequences>
