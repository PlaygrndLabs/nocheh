# ADR-0409: A group's task list reads as a plain, formatted list that mentions people

<status>
Proposed on 2026-12-17, after an owner read a live group's pinned task list and asked for fewer signs, a clearer
structure and people written as mentions. Extends
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md). Accepted once the owner merges it.
</status>

<context>
- The list marked who a task waits on and what blocks it with picture signs, on the same line as the title. On a
  phone a long title pushed the sign and the name onto a second line, so the list was hard to scan.
- The message was plain text with no formatting, so a stage's name looked like a task.
- People were written by the name the project's chats see. Telegram links a person only when their @username is
  written.
- ADR-0396 said the list holds no word of Nocheh's own. Without signs, "what blocks it" and an empty list need a
  word.
</context>

<decision>
- The project's name and each stage's name show in bold. Storage sends the text with the bold stretches as offsets
  (`entities`, UTF-16 units); the Telegram service accepts only bold stretches, one after another and inside the
  text, and its outbound check binds the request to exactly those. Nothing is parsed as Markdown or HTML, so a
  title can hold any character.
- A task has one line with its title. When there is more to say, a second line under it holds who it waits on, the
  name of a high priority, and the tasks that block it, in that order, with " · " between them.
- The only signs left are the list's bullets. The button reads "Open board" with no sign.
- The list has two words, both editable texts (`tasks.group_texts`): `blocked`, written before the tasks that block
  one ("blocked by"), and `none`, shown when the group has no open task ("No open tasks.").
- In the pinned message, someone a task waits on is written as @username when Telegram gave that person's account
  one; anyone else by name, as before. A name stands for a username only while every person shown under that name
  has the same one. Task rows still expose only names (`assignees: [{name}]`); the usernames travel beside them
  (`TaskRepository.seenIn().handles`) and reach no app.
- The reply to `/status` uses the same layout as plain text and names people by name: it is a new message, and a
  mention in a new message calls the person.
</decision>

<consequences>
- Every list is edited once into the new layout after an update: its saved digest now covers the bold stretches.
- Telegram tells a person when a new message mentions them, even in a muted group. The pinned list is sent once,
  without sound, and then edited in place. Telegram's documentation does not say whether an edit that adds a mention
  tells the person; a person newly named in the list may get one notice, and an edit that leaves their mention as it
  was is not a new mention. This is not checked on a live group yet.
- An owner who saved their own `tasks.group_texts` keeps their button label; the two new lines read as their
  defaults until the owner writes them.
- A person without a Telegram username, or one the owner has not linked in People, still shows by name or is only
  counted, as before.
- Checks: `test/store-task-status.test.ts`, `test/store-task-commands.test.ts`,
  `services/telegram/test_status_message.py`.
</consequences>
