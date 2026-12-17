# ADR-0398: A group's status message can carry a button that opens the board

<status>
Proposed on 2026-12-17, as a step of a status tracker for a workspace's groups: people keep tasks current by
tapping, not by typing commands. Extends
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md) (a group keeps one pinned status message), whose message
carried no button, and [ADR-0265](0265-member-mini-app.md) (the members' app), whose launch came only from the menu
button or a person's own chat. Accepted once the owner merges it.
</status>

<context>
- The owner asked for a way to update tasks without writing, and said yes to an "Open board" button pinned in each
  group.
- Telegram's menu button and its `web_app` buttons work in private chats only. In a group, a link of the form
  `https://t.me/<bot>?startapp=<value>` opens the bot's main Mini App for whoever taps it. The app gets the value as
  `start_param`, signed with the launch, and the chat's kind (`chat_type`), but not the chat's id.
- A bot has a main Mini App only after its owner sets one in BotFather. `getMe` says whether it has one
  (`has_main_web_app`).
- A group already has one place for a message from Nocheh: its status message, off until the owner turns it on.
</context>

<decision>
- The button sits under the group's status message. No second message is sent for it.
- It has its own switch for each group, beside the status message's switch, and is off until the owner turns it on.
  The switch is kept while the status message is off.
- The button is a plain link to the bot's own main Mini App. Its value names a tab and a project in 44 characters
  (`src/board-link.ts`): `b` for the Board when the group has a tracked topic, `t` for the project's tasks when it
  has none, then the project's id. Its label is an editable text (`tasks.group_texts`, line `board`).
- It shows only while the bot has a main Mini App. The Telegram service keeps what `getMe` says beside the bot's
  name and asks again every ten minutes. Until then the row on the Topics tab says what to set in BotFather. While
  the bot's name is not known, a group whose button is on waits: its button is never removed on a guess.
- The owner registers the members' page (`<mini app address>/m/`) as the main Mini App. Everyone who taps the button
  lands there.
  - A member sees the project the button names, on the tab it names, when that project is one of their boards. Any
    other value opens the app as the menu button does. The value is used once, on the launch that carried it.
  - The owner is never shown the members' page. It hands the launch Telegram just gave to the owner's page, one
    folder up, which checks it as always and opens the same tab and project. The members' page keeps nothing of it.
  - Anyone else sees the closed page.
- A members' launch may now come from a group or supergroup, as well as the menu button or the person's own chat. A
  launch from a channel or another person's chat is still refused. Who may read what is unchanged: every call is
  still checked against the member's own groups.
- The Telegram service takes `button {text, url}` on `telegram.pinned_status`. It admits only a link to its own
  bot's `?startapp=` with a value of 1 to 64 URL-safe characters, and its outbound check binds the message and each
  edit to exactly that button. An edit without a button takes the button away.
</decision>

<consequences>
- With both switches off, which is the default, Nocheh sends nothing to the group.
- The owner has one step in BotFather, once per bot: Bot Settings, Configure Mini App, Enable Mini App, with the
  members' address. Telegram then also shows a button on the bot's profile that opens the same page.
- A group has a button only together with its status message.
- The link carries a project's id, which is not a secret: the app shows a project only to a member of one of its
  groups, and to the owner.
- Telegram does not tell the app which group the button was tapped in, so the app opens the project, not one
  group's tasks.
- Checks: `services/telegram/test_status_message.py`, `services/telegram/test_health.py`,
  `test/store-task-status.test.ts`, `test/member-mini-app.test.ts`, `test/member-app-contract.test.ts`,
  `test/dashboard-pages.browser.mjs`.
</consequences>
