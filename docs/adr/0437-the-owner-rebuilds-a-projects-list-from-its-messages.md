# ADR-0437: The owner rebuilds a project's list from its messages

<status>
Proposed on 2026-12-20, after the owner asked for a project's list to be built again from scratch once the reader's
fixes are in and the groups' history is imported. Refines [ADR-0395](0395-tasks-follow-what-the-groups-say.md) and
[ADR-0414](0414-a-history-scan-fills-the-backlog.md). Accepted once the owner merges it.
</status>

<context>
- A project's list was built over time by reads whose instruction changed since ([ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md),
  [ADR-0435](0435-the-reader-reads-like-a-teammate.md)), by tasks a person added by hand, and not at all from the
  messages sent while auto update was off, before it existed, or imported later.
- Some work has no task and some tasks stand in the wrong state. Setting each right by hand is what the owner does not
  want: the list should come from the messages.
- A history scan ([ADR-0414](0414-a-history-scan-fills-the-backlog.md)) reads past messages in windows but never
  changes a task touched after them and leaves alone what a read already read; reads see one message at a time with
  its replies, reactions and to-do lists.
</context>

<decision>
- `POST /v1/tasks/rebuild` (owner only) with `{"project","apply":false}` counts and changes nothing: the project's
  groups, its tasks (total, open, closed, archived, added by a person, standing for a topic), the reads of the groups'
  messages, the messages no read holds in any of their versions, and the model calls at most (one per read, one per
  scan window of 40 messages).
- With `{"project","apply":true,"operation_id"}`, once per operation:
  1. A scan of the project's groups is written first (`task_scans.fresh`), held until the rest is done. While a
     rebuild's scan runs no read runs, in any project: each waits and is read after it.
  2. Every task of the project goes to the trash as the owner's change, each with Undo, but a task that stands for a
     topic, which no message makes again. A subtask goes with its task.
  3. What reads kept of the groups' to-do lists (`task_checklists`) is deleted, so each list is read whole again.
  4. Every read of the groups' messages waits again: its answer and outcome are cleared, its `round` goes up by one,
     and it is dated by its message, so the oldest is read first.
  5. The scan reads every message of the groups that no read holds (imported history, messages from before auto
     update or while it was off), up to the newest message, and dates what it writes by the messages, without
     pushing it into the backlog.
  6. Once the scan ends, done, stopped or failed, the reads run again in message order. Each change is a new one (the
     operation key carries the round), so a read never brings back a task in the trash, and its history entry shows
     the message it read.
- A read writes only in its own round: one that was running when a rebuild started writes nothing.
- A `/track` whose task went to the trash is read again like any message, so its task comes back with the rest;
  `/status`, and a `/track` whose task stayed, are still left alone.
- Asked again with the same `operation_id`, the rebuild does nothing twice and says how its scan stands.
- The dashboard's list of scans marks a rebuild and says that updates from messages wait until it ends; Stop works as
  for any scan, and the reads then run.
- There is no button: the owner sees the counts and the cost first and says yes, and it is started on the owner API.
</decision>

<consequences>
- A rebuild costs about one model call per read and one per scan window; the count says how many before it starts.
- Tasks a person added go to the trash too, each with Undo; the count says how many. There is no undo of a whole
  rebuild in one step.
- While a rebuild's scan runs, updates from new messages wait, in every project, and are read in order after it.
- Checks: a store test for the count, the trash, the cleared lists, the held reads, the scan of unread messages only,
  the new changes of each read's next round, the same operation twice, and a `/track` whose task came back.
</consequences>
