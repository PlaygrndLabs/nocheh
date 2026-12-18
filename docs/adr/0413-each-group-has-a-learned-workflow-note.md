# ADR-0413: Each project group has a workflow note learned from its own messages

<status>
Proposed on 2026-12-18. An owner asked that the tracker understand how each team works from the way it already
worked by hand in its messages, and that no team's workflow be written into the instruction. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) and
[ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md). Accepted once the owner merges it.
</status>

<context>
- Teams work differently. One hands work along a pinned list whose title says what a tick means; another posts a
  dated priority list; a forum group keeps one topic per piece of work. Auto update reads each message with one
  general instruction, `tasks.auto_update`, which must stay general: a team's own stages, roles and signals do not
  belong in it.
- A single message often makes sense only with the team's habits in mind: whose turn a tick hands on, what "merged"
  means for a task, which list sets the order.
- The owner can already edit the instruction, but one instruction serves every group of the install.
</context>

<decision>
- Each top-level group of an active project has one short note on how its team works (`task_workflows`, at most
  2000 characters). A topic reads its group's note.
- Nocheh learns the note itself, server-side and without the agent: it reads the group's newest messages and those of
  its topics (up to 400, each cut to 300 characters, at most 45,000 characters in all), through the same reading
  rules and secret check as any read, and asks the auto update reader once with a second instruction,
  `tasks.workflow` (`tasks.read` with `mode: "workflow"`, answer `{"note": "..."}`). The question holds the project,
  group, topic names, stage names, the earlier note and the messages; it holds no ids.
- A group is learned once it has at least 30 messages with words, and learned again about every 7 days, with the
  earlier note given so what still holds is kept. A group with too few messages is looked at again a day later. A
  failed try is kept with its reason and tried again later, a little later each time, up to a day apart. One group is
  learned at a time, at most one a minute, and only while auto update is on.
- Every auto update read of the group or its topics carries the note as `workflow`. The instruction says to read the
  new message by it where it fits, and that the message wins where they differ.
- The owner sees the note on the group's page in Chats (`GET /v1/tasks/workflows?group=`). A note the owner writes
  (`POST /v1/tasks/workflows {group, expected_revision, note}`) is never replaced by Nocheh. An emptied note, or
  Learn again (`learn: true`), hands it back to Nocheh, which learns it again at once; Learn again keeps the note
  there is until the new one is written.
</decision>

<consequences>
- What a team does by hand reaches the reader without a rule in code or in the instruction. The note can be wrong:
  it is shown, editable and replaced weekly from newer messages.
- The note is written by a model from members' messages, so a message can shape it. It only steers how the reader
  takes later messages; changes still go through the same checks, and an unsure change still waits for the owner.
- Cost: one call per group per week, of up to about 45,000 characters, on the model auto update uses.
- Not decided here: Board stages taken from the note, and a weekly review of the backlog.
- Checks: `test/store-task-reads.test.ts`, `services/hermes/test_task_reads.py`.
</consequences>
