# ADR-0385: An imported message of Nocheh's own bot is Nocheh's

<status>
Proposed on 2026-12-15, before a planned re-import of group chat exports into an install whose saved messages were
cleared: the groups chat with Nocheh, so the exports hold Nocheh's own replies. Extends
[ADR-0351](0351-imported-people-are-named-by-telegram.md) (imported senders). Accepted once the owner merges it.
</status>

<context>
- A Telegram Desktop export writes every sender the same way: a name and `from_id: "user<id>"`. Nothing marks a bot.
- Nocheh knew its own messages only from its delivery records (`telegram_delivered_message`). An exported copy of a
  delivered reply already loses to the live copy, but once the saved messages are cleared, no live copy is left.
- So an exported reply of Nocheh's read as a person's message: written to memory on a participant that is learned
  about, named by a Telegram name lookup for the bot, and listed as a person in the chat.
</context>

<decision>
- Nocheh's own Telegram bot accounts are the connection's `bot_user_id`, which the first live update sets.
- An imported message whose one proven author (`authored_by`, Telegram account id) is one of those accounts is Nocheh's
  own: `author: nocheh`, `act: delivered`, no send class, which reads as a reply, as a delivered message from before send
  classes does. It is written to memory by the assistant, which memory never learns about, and has no speaker.
- That account is never listed among the people of the message's context.
- Nothing else changes: other accounts, other bots included, stay as before; live messages are untouched.
</decision>

<consequences>
- An export's card, notice or reminder from Nocheh is read as a reply, since the export keeps no send class.
- A bot account Nocheh never ran under on this install (an older or another install's bot) still reads as a person.
- Messages imported before this change keep what was learned from them until they are learned again.
</consequences>
