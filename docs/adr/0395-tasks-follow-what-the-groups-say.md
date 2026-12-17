# ADR-0395: A project's tasks follow what its groups say

<status>
Proposed on 2026-12-16, as a step of a status tracker for a workspace's groups: the tasks stay current without anyone
filling them in. Extends [ADR-0390](0390-a-task-change-can-be-undone.md) (a change can be undone),
[ADR-0393](0393-a-task-tracks-its-topic.md) (a task tracks its topic),
[ADR-0255](0255-reminders-say-who-set-them.md) (a person's words are theirs) and
[ADR-0305](0305-one-time-keys-per-reply.md) (one-time keys). Accepted once the owner merges it.
</status>

<context>
- The owner asked for the latest state of every task: its status, its priority, and what or whom it is blocked by,
  kept from every new message, edit and reaction in a workspace's groups, with no memory needed.
- The owner asked that such changes be made automatically, be marked as made by Nocheh beside the changes people
  make, and be undoable from a history.
- The owner asked that the bot send no message about a change unless a setting turns that on.
- The agent already changes tasks when it is addressed. Most group messages do not address it, so they never reach
  it, and starting an agent turn for each of them would be slow and costly.
</context>

<decision>
- The task settings gain `auto_update`. While it is on, each live chat message, edit and reaction asks for one read,
  in the transaction that hands the message off (`task_reads`, one row per message).
- A storage worker stage reads the waiting messages, oldest first. A message is read once its conversation, its files
  and its secret check are ready; one that is not ready within an hour is left unread.
- A message is read only when all of this holds: it is in a group or topic of an active project; Nocheh may learn from
  it (not hidden, not Nocheh's own card or notice, not a bare command); and its sender is the owner or a member who
  may use Nocheh in that group. Every other message is marked skipped with the reason, and no model is called.
- The question holds the project's stages and priorities, its open tasks and those closed in the last two days (at
  most 60), the people of the project's groups that People knows (at most 40), the few messages before, the message it
  replies to, and the message itself. Tasks and people go under short names (`t1`, `p1`), never their ids. A reaction
  is read with the newest version of the message it is on. Secrets are masked as in any model call.
- The model is called with no tools, on the secret check's route, under a one-time key of the filter's kind that is
  closed when the call returns. Its instruction is the owner's to edit (`tasks.auto_update`). It answers a strict
  list of changes: the task, the fields that change (title, stage, priority, waits on, blocked by), whether the
  message says it plainly, and one sentence of why. Usage is counted as its own part, `task_updates`.
- The answer is kept before anything changes, so a pass that dies applies the same answer and asks no second time.
  A call that fails is asked again later, a little later each time, five times in all.
- A change the reader is sure of is written as an ordinary change of the task: made by Nocheh, in a chat, from that
  message, with the message's sender as the person whose words it rests on. History keeps what it replaced, so it is
  undone or restored like any change. A new task is labelled with the message's group or topic.
- One message makes at most five changes and at most two new tasks. A change that names a task, stage or person the
  question did not hold is dropped.
- A change the reader is not sure of, one from a member who may only read tasks, and one the task list refuses are not
  made. They wait for the owner on the dashboard's Tasks › Updates tab (`GET /v1/tasks/updates`). Apply makes the
  change as the owner's own; Dismiss leaves the task as it is (`POST /v1/tasks/updates/:event`).
- A read's row keeps the names its question gave a stage, a person and a task, and the reader's one sentence of why,
  so the owner reads it later as it was read then.
- No message is sent for any of this.
</decision>

<consequences>
- It needs no memory engine: it reads the archive and the task list only.
- Each read message costs one short model call. Messages that cannot change a task cost none.
- "Waits on" can only name a person People knows, which happens once that person has spoken where Nocheh reads.
- The setting is on until the owner turns it off. `tools/acceptance/task_read_eval.py` asks a real model about
  synthetic group messages with the production instruction and counts the changes it gets wrong and the ones it
  misses; it is the check to repeat after a change to the instruction, the answer format or the model.
- A wrong change is undone from the task's history. The Updates tab lists every change it made under All changes.
- Checks: `test/store-task-reads.test.ts`, `services/hermes/test_task_reads.py`,
  `test/dashboard-pages.browser.mjs`; with a real model, `tools/acceptance/task_read_eval.py`.
</consequences>
