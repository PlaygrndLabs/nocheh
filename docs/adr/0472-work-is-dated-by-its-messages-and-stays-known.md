# ADR-0472: Work is dated by its messages, and finished work stays known

<status>
Proposed on 2026-12-23, before a list was built from many months of chat. Extends
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (history scans),
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md) (a rebuild),
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (what a read is shown) and
[ADR-0468](0468-a-task-says-since-when-it-stands-as-it-does.md) (the time of what a change came from). Accepted once the owner
merges it.
</status>

<context>
- A history scan reads messages that are months old, and a rebuild reads all of a group's. A task they finished was written as
  finished at the moment of the scan. The pinned list and the members' app show what was finished in the last seven days, so after
  a rebuild the work of many months would stand there as finished this week.
- A read was shown the tasks closed in the last two days, and no other finished work. Work is told of for longer than that: in a
  log of hours posted late, a summary of the week, a release note. The reader then found no task for it and added it once more.
- A scan was shown the tasks closed in the two days before now, whatever the time of the messages it read. With right dates that
  would leave out what its own earlier windows had finished.
</context>

<decision>
- **A change auto update makes is as old as what it was read from**: the message, the reaction or the news of the code (`at`,
  ADR-0468). A task it adds has that time as `created_at` and `project_since`, one it finishes as `done_at`; never later than now,
  and never finished before it was added. A change a person makes is made now, as before.
- **A read sees the list as of its message, and a scan as of where its window begins.** Work closed in the two days before is shown
  as open work is, with its stage and notes. Work closed in the thirty days before is shown by its title alone, marked `closed`,
  after all other tasks, so on a very long list it is the first to be left out.
- **An item of a to-do list with the title of work finished longer ago than two days is work with no task yet**, and the read is not
  shown the finished task beside it. What a team does every week is on each week's list, and is work again each time.
- No instruction changes. Both already say that a task marked `closed` is finished, and changes only when a message says that its
  work is open again.
</decision>

<consequences>
- After a rebuild, "finished in the last seven days" is what was finished in the last seven days.
- A question holds up to a month of finished titles, about 15 tokens each.
- Work finished longer than a month ago that a message tells of again is added again, as before.
- Checks: `test/store-task-rebuild.test.ts`, `test/store-task-reactions.test.ts`, and the made-up cases `past_*` of
  `tools/acceptance/task_read_eval.py`.
</consequences>
