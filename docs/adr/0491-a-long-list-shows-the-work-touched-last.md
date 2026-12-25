# ADR-0491: A long list shows the work touched last

<status>
Proposed on 2026-12-24, from a look at what a history scan asks once it has found a few hundred tasks. Changes which tasks a
question shows when there are more than it holds ([ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md),
[ADR-0472](0472-work-is-dated-by-its-messages-and-stays-known.md)). Accepted once the owner merges it.
</status>

<context>
- A question shows a project's list: 60 tasks in full and 240 more by title, open ones first and work finished in the last month
  after them. The titles stopped at 20,000 characters, each letter outside ASCII counted as six.
- With a full backlog a project can have more than 300 open tasks. Then no finished task was shown at all, also not the one
  finished an hour ago, and with long titles that began before 300. A message that talks of finished work found nothing on the
  list, and could add that work once more.
- Nor was a task shown that nobody had touched for months, also when a message answered the very one it came from.
- The made-up lists of the checks were never that long.
</context>

<decision>
- **When there are more than 300 tasks, the 240 titles are the ones touched nearest to when the message was sent**, open or
  finished. The 60 in full stay the open ones touched last.
- **A task that the message is tied to always keeps its place**: one that an earlier version of it was about, or the message it
  answers or is put on, one that an item of its to-do list stands for, and one that names the branch of a push. For a window of a
  history scan these are the tasks tied to any of its messages.
- All 240 titles are shown, each cut to 80 characters as before. The chat in a question may take 90,000 characters in place of
  100,000, so a question stays within its 200,000.
- A list of 300 tasks or fewer is shown as before, in the same order, and no instruction changes.
</decision>

<consequences>
- Old open work that nobody touched is the first to go from a question. A message that names it in its own words, with no reply to
  it, may add it once more.
- The history scan asks for the list a second time for a window with replies or reactions; that takes milliseconds.
- Checks: `test/store-task-reads.test.ts`, `test/store-task-rebuild.test.ts`.
</consequences>
