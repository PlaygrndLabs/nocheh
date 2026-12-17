# ADR-0396: A group keeps one pinned status message

<status>
Proposed on 2026-12-17, as a step of a status tracker for a workspace's groups: a group that has no topics also
shows where its work stands inside Telegram. Extends
[ADR-0394](0394-a-tracked-topics-stage-shows-in-its-name.md) (a tracked topic's stage shows in its name),
[ADR-0276](0276-a-projects-tasks-are-one-list.md) (a project's tasks are one list),
[ADR-0235](0235-nocheh-owns-the-telegram-bot.md) (Nocheh's own Telegram service) and
[ADR-0238](0238-record-every-send-to-a-chat-app.md) (every send is recorded). Accepted once the owner merges it.
</status>

<context>
- A topic's stage shows in its Telegram name. A group without topics has no such place, and a whole group's name is
  never changed.
- The owner asked that messages from the bot stay off unless a setting turns them on, because they make groups noisy.
- Telegram lets a bot edit its own message and pin it. An edit shows no new message and makes no sound.
- A project's list is already readable by every group and topic of the project, each task as that project's chats see
  it.
</context>

<decision>
- A group can keep one status message: its open tasks by stage, as its project's chats see them, with who each waits
  on, what blocks it and a high priority. A topic's tasks count as its group's.
- It is off for every group. The owner turns it on for one group at a time, on the Topics tab of that group's
  project. Only a Telegram group of an active project that Nocheh is on in can have one.
- The text holds no word of Nocheh's own, so it reads the same in every language: the project's name, the owner's
  stage and priority names, task titles and people's names, with signs between them (`statusText`). It lists at most
  30 tasks and stays under Telegram's length; the last line counts the rest.
- Storage keeps one row per group (`task_status_messages`) and runs a pass every 15 seconds: it sends the message,
  edits it when its text changed, and removes it when the owner turned it off or the group left its project.
- The Telegram service gets one route, `/internal/telegram/pinned` (`telegram.pinned_status`). It edits the message
  storage names. Without one, or when Telegram no longer has it, it sends a new message without sound, outside any
  topic, and pins it without sound. To remove, it deletes the message, or unpins one Telegram no longer deletes. An
  outbound check admits that text in that chat and that one message, and nothing else. It runs under a send class
  that is never learned and is recorded as a send of kind `status_message`.
- One id is asked of Telegram at most once. An edit whose answer never came is asked again, since repeating it
  changes nothing. A new message whose answer never came is unclear: it is never sent again by itself, and the
  Topics tab says so until the owner turns the switch off and on.
- A refusal is kept on the row, shown on the Topics tab, and asked again under a new id after ten minutes, then
  twice as long each time, up to six hours. A bot that may not pin still leaves the message, and the tab says it is
  not pinned.
</decision>

<consequences>
- With the switch off, which is the default, Nocheh sends nothing to the group.
- With it on, the group gets one message from Nocheh and Telegram's own line that it was pinned. Later changes edit
  that message in place.
- The bot must be an administrator of the group with the right to pin messages for the pin. A message sent before it
  had the right is pinned by turning the switch off and on.
- The message shows only what the group may already read of its project's list.
- A link that opens the board from the message is a later step: it needs a mini app registered with Telegram and a
  members' app that opens from a group.
- Checks: `services/telegram/test_status_message.py`, `test/store-task-status.test.ts`,
  `test/dashboard-pages.browser.mjs`.
</consequences>
