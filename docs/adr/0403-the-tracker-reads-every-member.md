# ADR-0403: The tracker reads every member's group messages, and the pinned task list looks after itself

<status>
Proposed on 2026-12-17, after the status tracker's first hours in a workspace's own groups. Changes one point of
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (whose messages auto update reads) and extends
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md) (what the pinned message lists, and how it gets pinned).
Accepted once the owner merges it.
</status>

<context>
- Auto update read a member's message only when that member may talk to Nocheh in the group. In a workspace whose
  members keep group talk off, so that the assistant stays quiet there, every member's message was skipped and no task
  followed the group.
- A group with no task labelled with it showed a pinned message that held only ✓, which reads as "all done", while
  its project had open tasks.
- A member replied to the pinned message and got the fixed "I only work with the owner and the owner's members"
  reply, because a reply to any of Nocheh's messages counts as a word to Nocheh.
- A bot that had no right to pin left the message unpinned until the owner turned the switch off and on.
- The bot's main Mini App was set to the owner's page, not the members' page. A member who pressed "Open board" was
  refused there, and the page said Nocheh could not be reached.
</context>

<decision>
- Auto update reads the message of the owner and of every active member in a project's group, whether or not the
  member may talk to Nocheh there. A read answers nobody, so the talk switches do not apply to it. A paused member and
  anyone who is not a member are still skipped. A member whose tasks are read only still changes nothing: their
  changes wait for the owner on the Updates tab.
- A group's pinned message, and `/status`, list the group's own open tasks. A group with none is shown its project's
  open tasks, which every group of the project may read
  ([ADR-0276](0276-a-projects-tasks-are-one-list.md)). ✓ shows only when the project has no open task.
- A reply to the group's pinned task list, by someone Nocheh would refuse, gets no fixed reply. A reply to another
  message of Nocheh's, or one that also names Nocheh, still gets it.
- A message Nocheh could not pin is pinned later by itself: every ten minutes storage asks the Telegram service to
  pin the same message (`pin` on `telegram.pinned_status`), until Telegram says it is pinned. The switch says what
  right the bot needs and that it then pins by itself.
- The bot's main Mini App may be either page. The owner's page, opened by a launch that is not the owner's, hands
  that launch to the members' page, one folder down, which checks it itself, as the members' page already hands the
  owner's launch up ([ADR-0398](0398-a-status-message-can-open-the-board.md)). A launch is handed on once; without a
  fresh launch the page says it is the owner's. The owner's page keeps nothing of a launch it hands on.
</decision>

<consequences>
- In a group where members never talk to the assistant, tasks still follow what the members write.
- Commands (`/status`, `/track`) and replies from the assistant keep their rule: only people who may talk to Nocheh
  in the group are answered.
- Each ask to pin is one request to Telegram and one receipt, six an hour for a group that stays unpinned.
- "Open board" works whichever of the two addresses the owner gave BotFather.
- Checks: `test/store-task-reads.test.ts`, `test/store-task-status.test.ts`, `test/store-member-gates.test.ts`,
  `services/telegram/test_status_message.py`, `test/dashboard-pages.browser.mjs`.
</consequences>
