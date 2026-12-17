# ADR-0408: A task list someone pinned by hand counts as pinned

<status>
Proposed on 2026-12-17, after an owner pinned a group's task list by hand in place of making the bot an admin.
Extends [ADR-0407](0407-a-pin-is-tried-again-only-when-the-bot-may-pin.md). Accepted once the owner merges it.
</status>

<context>
- A group's task list is one message that Nocheh edits in place
  ([ADR-0396](0396-a-group-keeps-one-pinned-status-message.md)). A new message is sent only when Telegram no longer
  has the old one. Who pinned it makes no difference to that.
- A bot that is no admin cannot pin. An owner who pins the message by hand has done what the switch asks for, yet
  the switch kept saying "not pinned" and storage kept asking every ten minutes.
</context>

<decision>
- When storage asks to pin a message again and Telegram says the bot may not pin, the Telegram service asks Telegram
  which message is pinned in the group (`getChat`, a read that leaves no send). When it is Nocheh's own task list,
  the answer is "pinned": the switch shows it as pinned and storage stops asking.
- A bot that may pin still pins the message itself, as before.
</decision>

<consequences>
- An owner can keep the bot a plain member and pin the list by hand. Nocheh keeps editing that same message.
- Telegram names only the newest pinned message. When someone pins another message after the task list, a list that
  was not yet counted as pinned stays "not pinned" on the switch, though it is still pinned in the group.
- A list counted as pinned is not checked again, so unpinning it by hand later is not noticed.
- Checks: `services/telegram/test_status_message.py`.
</consequences>
