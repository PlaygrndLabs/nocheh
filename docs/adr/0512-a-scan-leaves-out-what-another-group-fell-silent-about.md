# ADR-0512: A scan leaves out what another group fell silent about

<status>
Proposed on 2026-12-26, before the first rebuild of one group beside another whose old work had been closed. Refines
[ADR-0448](0448-a-rebuild-can-redo-one-group.md) (what a rebuild of one group is shown of the others) and
[ADR-0497](0497-the-owner-closes-old-open-work-at-once.md) (closing old open work). Accepted once the owner merges it.
</status>

<context>
- The groups of a project share one list. So a scan of one group is shown the work of the others too: it adds no second task for
  work that is there already, and what the group said later than a task's last news can move that task.
- The owner closes at once the open work that nobody mentioned for some time. Each task is dated by its last mention, so it stands
  as closed on that day, though nobody said then that it had ended.
- A scan that reads messages of the next thirty days takes such work for ended. It can open the task again in the other group's
  list, or take its own group's talk for late news of closed work and add no task for it.
- That one group fell silent about work says nothing of what another group said about it.
</context>

<decision>
- **A history scan is not shown the tasks of the project's other groups that the owner closed for silence alone**: those whose last
  change of stage is from such a closing. When its own group talks about that work, it gets a task of its own there, and the closed
  one stays as it is.
- The work that somebody ended, finished or dropped, is shown as before, in whichever group it is. An end that was given holds for
  all of the project.
- What was closed for silence in the scanned group itself, or in one of its topics, is shown as well. The scan reads the messages
  that brought it, and would add it a second time.
- This holds for a scan, for a rebuild and for its looks. A read of a new message sees the list as before.
</decision>

<consequences>
- One piece of work can stand closed in one group's list and open in another's. The open one goes by what was said about it.
- Rejected: leaving out all closed work of other groups, since finished work would then come up a second time as open; asking three
  more times before a scan opens closed work again, since the group's own talk about it would still add no task.
- Checks: `test/store-task-imported-history.test.ts`.
</consequences>
