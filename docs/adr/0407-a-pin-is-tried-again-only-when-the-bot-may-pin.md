# ADR-0407: A pin is tried again only when Telegram says the bot may pin

<status>
Proposed on 2026-12-17, after a group's task list stayed unpinned for hours in a group where the bot was no admin.
Changes one point of [ADR-0403](0403-the-tracker-reads-every-member.md) (how a message Nocheh could not pin is
pinned later). Accepted once the owner merges it.
</status>

<context>
- Telegram lets a bot pin in a group only as an admin with the "Pin messages" right. The members' "Pin messages"
  permission does not cover a bot.
- ADR-0403 asked Telegram to pin an unpinned task list every ten minutes. Each refused pin left a failed send, so a
  group that never made the bot an admin added six failed sends an hour to Health, with nothing new to say.
</context>

<decision>
- Before it pins a message again, the Telegram service asks Telegram about the bot itself in that group
  (`getChatMember`, a read that leaves no send). It tries the pin only when the bot is the group's creator or an
  admin with the "Pin messages" right. Anything else, and no clear answer, is "not pinned" with no pin tried.
- The first pin, when the message is sent, is still tried once without asking, so one refusal says plainly what
  is missing.
- An ask to pin again whose text is unchanged says so (`same` beside `pin` on `telegram.pinned_status`), and the
  service sends no edit with it. A group whose bot may not pin then gets no request at all besides the read.
- Storage keeps asking every ten minutes, so the message is pinned by itself within ten minutes of the bot getting
  the right. The switch keeps saying what right the bot needs.
</decision>

<consequences>
- A group that keeps the bot without the right adds no more failed sends after the first one.
- Each ask while the bot may not pin is one read: no send, no send record.
- A message deleted in Telegram while it waits to be pinned is noticed at the next change of its text, as for a
  pinned one.
- Checks: `services/telegram/test_status_message.py`.
</consequences>
