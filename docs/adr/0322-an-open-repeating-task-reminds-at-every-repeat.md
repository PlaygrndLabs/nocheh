# ADR-0322: An open repeating task reminds at every repeat

<status>
Accepted on 2026-11-29. The owner, after a daily task reminded once and then went quiet because it was not finished
yet, chose "Yes, remind each time until done": an open repeating task reminds at every repeat until it is marked done,
with no extra task copies. Extends [ADR-0255](0255-reminders-say-who-set-them.md) and the repeat of
[ADR-0167](0167-tasks-like-a-notion-table.md).
</status>

## Context

- A repeating task made its next one only when it was finished, and only that next one carried the reminders on. A
  daily task left open reminded once and never again.
- Making a new task copy at each repeat would pile up open copies of one chore.

## Decision

1. **Each reminder that comes due on an open repeating task gets a next one.** It is set by the same person in the
   same place, at the same time of day in the owner's time zone, on the first day the task repeats on that is still
   ahead. A reminder that went out late, such as after the machine slept, gets the next time still ahead, so two never
   come at once. None is made when that person already has one on the task at that minute. The next one names the
   reminder it follows (`owner_task_reminders.repeat_of`), so it is made once.
2. **No task copy.** The task stays as it is, its due day included, until it is finished.
3. **Finishing works as before.** The next task takes only the reminders the task was given, never the ones Nocheh
   added, moved on as before; one whose moved time has already passed goes to the next repeat time still ahead, so the
   next task always reminds.
4. **The added reminder is skipped** when it comes due on a task that is finished, archived, in the trash or no longer
   repeats, whoever closed it. Removing it from the task's reminders stops the repeats.

## Consequences

- The task's reminders list shows the next reminder as pending, like any other, and it counts toward the setter's 10.
- A reminder set in the members' app repeats too, and goes to that member as before.
- The due day of an unfinished repeating task does not move, so it shows as overdue.
