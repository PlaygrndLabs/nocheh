# ADR-0430: The members' app opens from any chat

<status>
Proposed on 2026-12-19, after the "Open" button beside the bot in Telegram Desktop's chat list showed "Open me again
from the menu button" to the owner. Refines [ADR-0265](0265-member-mini-app.md) (D2) and
[ADR-0398](0398-a-status-message-can-open-the-board.md). Accepted once the owner merges it.
</status>

<context>
- Once a bot has a main Mini App, Telegram Desktop shows an "Open" button beside the bot in the chat list, and the bot's
  profile shows one too. Both open the main Mini App, the members' page `/m/` (ADR-0398).
- That button asks Telegram for the app with whichever chat is open at that moment, not the bot's own chat (Telegram
  Desktop, `ResolveContext` in `inline_bots/bot_attach_web_view.cpp`). Telegram then signs that chat's kind into the
  launch: `private` for another person's chat, `channel` for a channel.
- `verifyLaunchUser` refused every `chat_type` but `sender`, `group` and `supergroup`, so such a launch answered 401 and
  the page showed the reopen screen. The owner never reached the hand-over to the owner's page.
- The chat type never decided who the user is or what they read: Telegram signs the user who opened the app, wherever
  that was, and every call is checked against that user.
</context>

<decision>
- `verifyLaunchUser` accepts a launch from any chat. It returns `chat_type` when it is one of the kinds Telegram
  documents (`sender`, `private`, `group`, `supergroup`, `channel`) and leaves out any other.
- Everything else is unchanged: the signature for this bot, one hour, the user's id, and the member checks on every
  call. The owner's `verifyLaunch` still does not read the chat type.
</decision>

<consequences>
- The chat list's and the profile's "Open" button open the members' app for a member, and hand the owner on to the
  owner's page, whichever chat is open.
- A link to the bot's main Mini App posted in a channel or another person's chat also opens it, for whoever taps it, as
  that person.
- Checks: `test/member-app-contract.test.ts`, `test/member-mini-app.test.ts`, `test/test_telegram_mock_members.py`, the
  acceptance step `channel_launch_opens`.
</consequences>
