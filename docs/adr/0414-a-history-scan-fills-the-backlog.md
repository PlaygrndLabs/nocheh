# ADR-0414: A history scan fills a project's backlog from its past messages

<status>
Proposed on 2026-12-18. An owner asked for one full list of a project's tasks in any state, built from the groups'
history, without making the tracker's lists long, and asked to start it with a prompt to the agent in the private
chat. Extends [ADR-0395](0395-tasks-follow-what-the-groups-say.md),
[ADR-0410](0410-quiet-tasks-wait-in-a-backlog.md), [ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md)
and [ADR-0413](0413-each-group-has-a-learned-workflow-note.md). Accepted once the owner merges it.
</status>

<context>
- Auto update reads only messages that arrive while it is on; an imported history adds no task (ADR-0395). Work
  talked about before is missing from the list.
- Reading each past message as auto update does costs one call per message with the whole list in it: thousands of
  calls for a group's history.
- Old work must not crowd the pinned list, the `/status` reply or the Open tabs.
</context>

<decision>
- The agent's tasks tool gains `action=scan` (scope = a project id, optional `since` day), only in the owner's private
  chat (`POST /v1/owner/tasks/scans`). It never runs at once: it becomes an `owner_task_requests` row with action
  `scan`, and the owner's card says which groups it reads, how many messages and how many model calls it takes. Approve
  starts it; nothing else does.
- An approved scan (`task_scans`) reads the project's top-level groups one after the other, each with its topics,
  oldest message first, up to the moment of the approval. A message auto update already read, one Nocheh may not read
  (`canRead`, `notLearned`) and one without words are passed over. Words go through the secret check as for any read.
- Messages are asked about in windows (up to 40 messages, 500 characters each, 24,000 characters in all) with the
  project's list, the group's workflow note and the day of the last message as "today", by `tasks.read` with
  `mode: "scan"` and the editable instruction `tasks.scan`. The answer has the shape of a read's, up to 20 changes,
  10 of them new tasks.
- Only changes the answer is sure of are written, as Nocheh's, each in its task's history with Undo. A guess is counted
  and left out: a scan does not fill Updates. A task that something happened to after a window's last message is never
  changed by that window.
- What a scan writes is dated by its messages and kept off the current part of the list: a new task is raised at the
  window's first message, and every task it wrote counts as touched at the window's last message, but at most
  `current_days` + 1 days ago, and never earlier than it was. Only a task the scan made urgent, or one on a group's
  newest to-do list, shows as current (ADR-0410, ADR-0412).
- One window runs every few seconds in the worker; a failed window is tried again later, and after 5 failures the
  scan stops as failed. Tasks › Updates lists each scan with how far it got (`GET /v1/tasks/scans`) and a Stop
  button (`POST /v1/tasks/scans/<id>/stop`); what a stopped scan wrote stays.
</decision>

<consequences>
- A project's whole history becomes one list in a few dozen calls instead of thousands, and the lists people read
  every day stay as short as before; a found task comes back to the current list once someone talks about it.
- Windows see less of each message than a single read: the quality is checked on a real model with a sample of real
  messages before a scan runs on a company install.
- A message that auto update reads after it was scanned is read twice; the scan ends at the approval, so this only
  happens for messages edited later.
- Checks: `test/store-task-reads.test.ts`, `test/store-tasks.test.ts`, `services/hermes/test_task_reads.py`.
</consequences>
