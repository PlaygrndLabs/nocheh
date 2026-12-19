# ADR-0427: Task titles in a chosen language, and phone lines that show every detail

<status>
Proposed on 2026-12-19, from the owner's look at the phone Board. Refines
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) and [ADR-0406](0406-a-to-do-list-in-a-group-is-read-as-tasks.md).
Accepted once the owner merges it.
</status>

<context>
- Auto update titled each task in the language of its message, so a board mixed languages, which the owner did not want.
- A phone task line cut its details at one line: on a long title, who the task waits on was lost.
- A task's priority showed only as a flag's color, which does not say which priority it is.
</context>

<decision>
- Task setting `title_language` (Settings › Tasks, inside "Update tasks from group messages"): a language by name, up to
  40 letters, spaces, brackets or hyphens, or '' (the default) for each message's own language. It is one setting for the
  whole install, never a team's rule in the instruction.
- `autoView` carries it, and the question of a read or a history scan holds `title_language` when it is set.
  `tasks.auto_update` and `tasks.scan` write a title they set in it, translating the message's words; a to-do list
  item's task may then take the item's words in that language instead of the item's own words. Without it, nothing
  changes.
- Titles already written keep their words; the owner renames one by hand, and each rename is in the task's history.
- `TaskLine` (both phone apps) wraps its details up to three lines instead of cutting them. The owner's Board, the owner's
  task list and the members' Board show the priority's name beside who the task waits on, besides the flag.
- `tools/acceptance/task_read_eval.py`: cases `title_language` and `title_language_list` (53 cases); a wanted value can
  be a check, such as "written in English".
</decision>

<consequences>
- The model translates titles: a name or a term may read differently from the message, and the history keeps the
  message it came from.
- A list item's task titled in another language no longer has the item's words; the item still points at its task, so a
  tick or a rename of the item finds it.
- Checks: `test/store-task-reads.test.ts`, `test/task-settings.test.ts`, the real-model check on the 53 cases.
</consequences>
