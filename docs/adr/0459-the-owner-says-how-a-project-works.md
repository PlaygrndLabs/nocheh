# ADR-0459: The owner says once how a project works

<status>
Proposed on 2026-12-22, after an owner asked for one rule on a project's way of working instead of one per group.
Extends [ADR-0413](0413-each-group-has-a-learned-workflow-note.md) (a group's workflow note) and
[ADR-0435](0435-the-reader-reads-like-a-teammate.md) (no rule for one case in the instruction). Accepted once the
owner merges it.
</status>

<context>
- How a team works is not written into Nocheh's instruction. Each group has a note on it, learned from its messages or
  written by the owner.
- A project can have several groups with different people in them and one way of working. What holds in all of them,
  such as who reviews or when work counts as done, had no place of its own: the owner had to write it into each group's
  note, also where a person it names is not in that group.
- A team changes its ways, and a text with every detail of them is soon wrong. The owner expects the agent to see the
  details in the messages, and to be told in general only what they do not show.
</context>

<decision>
- A project's page in Memory › Projects has one text, "How this project works". The owner alone writes it, in plain
  words, up to 2,000 characters. It is empty by default, and Nocheh never writes or changes it
  (`task_project_workflows`; `GET` and `POST /v1/tasks/workflows` with `project`, on the owner API).
- Every read of a group gets it with the group's own note: a message, a window of a history scan, and a push or a pull
  request ([ADR-0458](0458-a-push-or-a-pull-request-is-read-with-each-groups-chat.md)). What a message plainly says of this
  time goes before both, as before, also where they give a step, or the last word on the work, to one person alone: that
  person may be away, and someone else merged it.
- What the owner's words say of a sign holds wherever the sign is put. What they say of a tick holds for one on a message and
  for one on an item of a to-do list alike, unless the list's own title or an earlier message says what a tick means there
  ([ADR-0406](0406-a-to-do-list-in-a-group-is-read-as-tasks.md)).
- The owner's words are the read's `workflow`. A note the owner wrote for the group comes last in it and says that it goes
  first where the two differ, because it says what is different there.
- A note Nocheh learned only shows what the group's messages looked like. Beside the project's text it stands apart from the
  owner's words, as `group_habits`, and the instruction says what for: a read goes by it for what those words leave open. In one
  text with them it was followed too often where the two differ, also when that text said which one wins.
- The owner's words, on a project or on one group, come with when the owner wrote them, by the same clock as the messages,
  and that moment is marked in its place among the messages (`workflow_written`), so a read sees what was said before it and
  what since, with no dates to compare. What someone said before then on how the team works gives way to the owner's words,
  and what is said later goes before them. So a few general lines are enough, and they stay right when the team changes
  something: the chat says what.
- `workflow` stands after the project's list and right before the messages it is for.
- The instructions call `workflow` a note on how the team works, and no longer one learned from the group's own messages.
- Nocheh learns a group's note beside the project's text and the moment the owner wrote it. The model gives the note sentence by
  sentence, each with how it stands beside that text: it adds to it, repeats it, differs from it, tells what the team has
  changed since, or no longer holds. Asked for one text, it went on repeating an old habit that the owner's words had
  replaced.
- The sentences that add to the owner's words are the note. It may be empty, and its card then says so. What the team has
  changed since stands apart, with its day, as the note's last paragraph: a read's chat goes back a week, the note further. A
  read is told it after the owner's words, for it goes first. Without a message newer than those words there is no such
  paragraph, and it goes once the owner writes the text anew.
- A note Nocheh learned before the owner wrote the text is not read until it is learned again, which is due at once.
- There is no text for the whole install: two projects seldom work alike, and one text for all would reach groups the
  owner did not think of.
</decision>

<consequences>
- While it is empty, a read is told the group's note alone.
- It counts from the next read on. What the list says already stays.
- What is true for one group alone belongs in that group's note.
- A learned note may still say now and then what someone said before the owner wrote the text. A read then goes by the text.
- Checks: `test/store-task-reads.test.ts`, `test/store-task-code-reads.test.ts`, a browser test in
  `test/dashboard-pages.browser.mjs`, and the made-up `project_text*`, `short_text*`, `note_beside_project_text*` and
  `note_*changed*` cases of `tools/acceptance/task_read_eval.py`; the second kind has a text of a few general lines, and people
  and learned notes that say otherwise before and after it.
</consequences>
