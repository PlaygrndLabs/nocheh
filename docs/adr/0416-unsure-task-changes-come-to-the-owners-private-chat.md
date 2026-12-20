# ADR-0416: Unsure task changes come to the owner's private chat

<status>
Proposed on 2026-12-18, on the owner's choice of how to hear about changes auto update was not sure of. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) and
[ADR-0415](0415-one-waiting-change-per-task-and-reported-work.md). Accepted once the owner merges it.
No new message is made since [ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md): auto update asks nobody.
</status>

<context>
- A change auto update is not sure of waits in the dashboard's Tasks › Updates (Needs a look). Nothing told the owner,
  so changes piled up there unseen and the board did not move.
- The owner chose one message per change in their private chat, with Apply and Dismiss buttons, the newest per task
  only, and nothing in the groups.
</context>

<decision>
- Each change a read leaves unsure gets its own message in the owner's private chat, queued when the read is stored
  (table `task_update_cards`) and sent by the worker stage `cards`, at most ten per pass. Code writes it from the
  change's fields: the project and group, the task or the new task's title, each field it sets, and why. No model runs.
  Changes waiting from before this were not queued and stay in the dashboard only.
- Its buttons are Apply and Dismiss (`nua`/`nud` and the first 40 hex of the message's id). Only the owner's press in
  their private chat acts; it answers the change exactly as the Updates tab does.
- A change answered or replaced (ADR-0415) before its message went is never sent. Once a sent change ends, by a press,
  in the dashboard, by a later message about the same task, or because its task was removed, the message keeps its
  text, says how it ended and loses its buttons. An edit sends no new notification.
- Its texts are lines of `telegram.approval_texts` (`update_*`), editable like every card text.
- The Telegram service accepts the new presses under a notice (`UPDATE_CALLBACK`).
</decision>

<consequences>
- The owner hears about each change that needs them without opening the dashboard; old messages tidy themselves up.
- A busy group can send several messages a day; the newest-per-task rule and the edits on replaced ones keep them few.
- Not decided here: a switch to turn the messages off, and a daily summary instead.
- Checks: `test/store-task-reads.test.ts` (sent, skipped when replaced first, edited when replaced, owner-only press,
  Dismiss, a second press), `services/telegram/test_approval_cards.py`.
</consequences>
