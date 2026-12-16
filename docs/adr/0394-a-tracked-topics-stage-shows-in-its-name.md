# ADR-0394: A tracked topic's stage shows in its Telegram name

<status>
Proposed on 2026-12-16, as a step of a status tracker for a workspace's groups: people see where a topic's
work stands inside Telegram, without a message from the bot. Extends
[ADR-0393](0393-a-task-tracks-its-topic.md) (a task tracks its topic),
[ADR-0235](0235-nocheh-owns-the-telegram-bot.md) (Nocheh's own Telegram service) and
[ADR-0238](0238-record-every-send-to-a-chat-app.md) (every send is recorded). Accepted once the owner merges it.
</status>

<context>
- The owner asked that a change to a topic's state be visible in the group in the style of Telegram's own grey
  service lines, and that messages from the bot stay off unless a setting turns them on, because they make groups
  noisy.
- A bot cannot post a grey service line with its own words. Renaming a forum topic makes Telegram itself show
  "changed the topic name", and the topic list then shows the new name to everyone.
- Telegram has no request that reads a topic's name. Nocheh knows it from the updates it receives: a rename says the
  new name, while every other message in the topic repeats, on the root it replies to, the name the topic was
  created with.
</context>

<decision>
- A tracked topic's stage goes at the end of its topic name, as "Login page · Review". The name is cut to fit
  Telegram's 128 characters; the stage is never cut.
- Storage runs a pass every 15 seconds over the tasks that track a topic. It asks for a rename only when the name
  Telegram shows, as far as Nocheh knows, differs from the wanted one. A task that stops tracking, leaves the list, or
  an owner who turns the setting off gets the topic its own name back.
- The topic's own name is whatever it is called without a stage at its end. A person's rename is kept and gets the
  stage added again. The task keeps the name Nocheh gave, and the name the chat directory held then, because Telegram
  may never tell the bot of its own rename.
- Only a forum topic of a group Nocheh serves in Telegram is renamed. A tracked whole group keeps its name.
- The Telegram service gets one route, `/internal/telegram/topic` (`telegram.topic_name`): `editForumTopic` on one
  topic with one name, bound by an outbound check that admits nothing else. It sends no message, runs under a send
  class that is never learned, and is recorded as a send of kind `topic_name`. One id is asked of Telegram at most
  once; a name the topic already has counts as done; an answer that never came is asked again.
- A bot that may not manage topics answers `no_permission`. The task keeps it, the Topics tab says what to change, and
  storage asks again under a new id after ten minutes, then twice as long each time, up to six hours.
- The task settings gain `topic_names`, on unless the owner turns it off in Settings › Tasks.
- The chat directory keeps a renamed topic's name: a name from the topic's creation only fills a missing name and
  never replaces one.
</decision>

<consequences>
- Tracking a topic or changing its stage sends no message; the only trace in the group is Telegram's own line.
- The bot must be an administrator of the group with the right to manage topics. Without it nothing is renamed and
  the Topics tab says so.
- A rename made while Nocheh was not in the group is unknown to it; such a topic is named from the last name Nocheh
  saw.
- A pinned status message and a link that opens the board are later steps.
- Checks: `services/telegram/test_topic_name.py`, `test/store-member-app.test.ts` (topic name test),
  `test/store-telegram-topics.test.ts`, `test/dashboard-pages.browser.mjs`.
</consequences>
