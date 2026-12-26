# ADR-0524: An opened task shows the messages it comes from, as a chat

<status>
Proposed on 2026-12-26. The owner wants a task "to include all relevant context provided in the chat—such as images,
conversations, etc.", looking like a messenger, with a message and its answers tied by a line. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) and [ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md) (a
task's history names the message behind a change), [ADR-0465](0465-a-reply-shows-what-it-answers-and-a-change-its-message.md)
(a scan keeps which message told of which task) and [ADR-0265](0265-member-mini-app.md) (what a member may see). Accepted
once the owner merges it.
</status>

<context>
- A task that Nocheh keeps from a group's chat holds Nocheh's own title and notes. What people wrote stood elsewhere: the
  owner could open one message at a time from the task's history, and a member saw none of them.
- Work is often not asked for in one message. It grows out of a talk, over several messages and answers, with pictures and
  voice messages, and a title of a few words cannot hold that.
- Which messages a task comes from is known already: its history names the message of each change, and a read or a scan keeps
  the tasks that a message was found to be about.
</context>

<decision>
**What a task shows**

- **An opened task shows its messages as a chat**, on the dashboard, in the owner's phone app and in the members' app. A task
  that comes from no message, such as one typed in, shows none.
- Its own messages are those it was added or changed from, those a read or a scan found to be about it, and, for the owner
  alone, those the owner attached to it. A reaction counts as the message it stands on.
- With them come the messages these answer, up to three steps back; the answers to all of these, up to three steps on, but
  none that was found to be about other tasks only; and the pictures and files that the same person sent right with one of
  them without a word.
- At most 60 are shown: the one the task began with, then the newest, and how many are left out. "Show the chat around these
  messages" adds up to eight messages before and after each of the task's own, from the same chat or topic and the same week,
  set apart from them.
- Nocheh's own messages are left out.

**Where it comes from, and who sees it**

- **Nothing is copied into the task.** The messages are read from the archive each time, in their newest version: an edited
  one shows its new words, and a hidden or removed one is gone at once.
- All words and file names are those of the copy that the secret check made, for the owner too, and a person goes by the name
  that tasks show for them. A message whose copy is not ready is left out until it is.
- **A message shows only where the conversation it was sent in may still read it, and a member sees only those of groups they
  are in now**, whatever the task's own group is. Nothing tells them that there are others. In a chat Nocheh's answers about
  tasks stay as they were: its tools give no message of a task.
- A file is read through its task, and only when it belongs to a message that the task shows to the one who asks. It is given
  as one of a fixed list of types that a page can show (pictures, sound, video), and as plain bytes otherwise. The phone
  pages' content policy lets them show what they read themselves (`blob:`), and nothing from another address.
- No model is asked.

**How it looks**

- One part draws it everywhere, `dashboard/ui/chat.tsx`, and calls no API. Messages stand in the order they were sent, so the
  talk reads as it was held. An answer stands under the message its thread began with, tied to it by a line, for as long as
  nothing else comes between; later it quotes what it answers.
- Pictures sent in one go are one message. Days, places and a person who goes on writing are named once. A longer chat shows
  its beginning and its last six messages first.
- A picture opens over the page; a voice message plays there, with its words under it; a video is read when it is asked for.
  The dashboard also saves files. A message leads to itself: on the Messages page from the dashboard, in Telegram from
  everywhere.
</decision>

<consequences>
- It works for the tasks there are, since their links to messages are kept already. It is only as good as these links: a
  message that Nocheh never tied to a task, and that answers none of its messages, shows only as a part of the chat around
  them.
- The title and the notes stay Nocheh's words. To take them from the words of these messages is a step of its own.
- A basic group's messages have no address in Telegram, so none opens there. Inside Telegram a page cannot save a file: one
  that the page cannot show is opened in the chat.
- Rejected: to keep copies of the messages in the task, where each edit and each removal would have to follow; to show the
  whole topic, which often holds several pieces of work; and to tell a member how many messages of other groups they do not
  see.
- Checks: `test/store-task-messages.test.ts` (which messages, newest versions, removed ones, who sees what, files),
  `test/store-member-app-server.test.ts`, `test/member-mini-app.test.ts` and `test/mini-app.test.ts` (the ways in),
  `test/dashboard-chat.test.mjs` (the layout) and four tests in `test/dashboard-pages.browser.mjs`. Looked at in the preview
  on a wide page and on phones, light and dark; not yet on a live install or in a real Telegram app.
</consequences>
