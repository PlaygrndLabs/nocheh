# ADR-0415: One waiting change per task, and reported work becomes a task

<status>
Proposed on 2026-12-18, after an owner found that a board did not move: auto update read every message, but applied
few changes, left many unsure, and found no change in reports of work that no task covered. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) and
[ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md). Accepted once the owner merges it.
</status>

<context>
- Every edit of a message is read again. A post edited several times left one suggestion per edit for the same task,
  and they contradicted each other; most of the suggestions that waited were out of date.
- Reports of work in progress or done ("I added X", "I am rewriting Y") changed nothing when no task covered
  that work: the instruction added a task only for a message that starts work.
- An ask marked urgent was left unsure.
</context>

<decision>
- When a read changes or suggests a change to a task, a change for the same task that still waits from an earlier
  message is put aside as replaced (`resolved: "superseded"`). It is neither shown in Needs a look nor counted, and
  can no longer be applied; All changes still lists it. Only the newest change per task waits.
- `tasks.auto_update` gains two general rules: a report of work someone is doing or has done is work, and when no
  task covers it the read adds one, sure, waiting on whoever does it, several reports being one task; an ask that says
  it is urgent or gives a priority states that plainly, so the read is sure of it and sets the priority.
- What a team's own signals mean, such as a posted branch meaning "waiting for review", stays out of the
  instruction: it comes from the group's workflow note (ADR-0413).
- `tools/acceptance/task_read_eval.py` gains three cases (50 in all).
</decision>

<consequences>
- Needs a look holds at most one change per task, the latest one.
- More tasks are added without asking. Each is in its task's history with Undo; the real-model check measures wrong
  additions before a company install gets this.
- Not decided here: how the owner hears that changes wait for them.
- Checks: `test/store-task-reads.test.ts`, `tools/acceptance/task_read_eval.py`.
</consequences>
