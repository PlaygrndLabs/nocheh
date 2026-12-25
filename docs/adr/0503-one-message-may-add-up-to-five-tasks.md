# ADR-0503: One message may add up to five tasks

<status>
Proposed on 2026-12-25, after a message with several requests put only two of them on the list. Replaces, of
[ADR-0395](0395-tasks-follow-what-the-groups-say.md), that one message makes at most two new tasks. Accepted once the owner
merges it.
</status>

<context>
- One message made at most five changes, and at most two of them new tasks. The third request of a message was left out, with
  the reason that one message adds at most two tasks on its own.
- The limit is from the time when one answer of the model decided alone, so a bad answer could have filled the list. Since
  [ADR-0467](0467-a-change-counts-when-two-answers-make-it.md) a change counts only when two answers make it.
- People do ask for several things in one message, and the list is meant to hold all of a project's work.
</context>

<decision>
- **One message still makes at most five changes, and each of them may add a task.** New work has no smaller limit of its own.
- A to-do list still gives one task per item ([ADR-0406](0406-a-to-do-list-in-a-group-is-read-as-tasks.md)), and a window of a
  history scan at most 40 changes with 20 new tasks among them
  ([ADR-0476](0476-a-history-scan-counts-what-three-of-five-answers-make.md)).
</decision>

<consequences>
- A message that asks for more than five things still gives five tasks: its reader is asked for no more changes.
- Checks: `test/store-task-reads.test.ts`, where one message asks for six things.
</consequences>
