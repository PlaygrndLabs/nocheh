# ADR-0438: A read sees the chat before its message

<status>
Proposed on 2026-12-20, after the owner asked for more context, "for example one day or one week ago", since the
quality of auto update depends on it. Refines [ADR-0395](0395-tasks-follow-what-the-groups-say.md) and
[ADR-0435](0435-the-reader-reads-like-a-teammate.md). Accepted once the owner merges it.
</status>

<context>
- A read was shown its message, the message it replies to, and at most six earlier messages from the hour before
  (`earlier`, the window Facts learning uses). A short message such as "done, it is on staging" or "I answered that
  already" often points at something said hours or days before, and in a quiet group the hour before holds nothing.
- A teammate reads a message knowing the whole conversation. A task's notes keep what its work is, but not every
  question, promise and hand-over said around it.
</context>

<decision>
- Each read is shown `chat`: the messages people sent in the message's own chat or topic in the `CHAT_HOURS` (168,
  a week) before it, and at least the last `CHAT_LEAST` (30) from the 30 days before it whatever their age, oldest first. Each
  is cut to 500 characters, and the newest that fit in 100,000 characters are kept. `chat` replaces `earlier`.
- A message in `chat` is shown as a read would be shown it: only what may be read and learned, through the secret
  check, at its newest words from before the message (an edited one marked `edited`), with its voice note's words or
  its file's text, and a to-do list as its items. Nocheh's own messages and other chats' are left out.
- Every message, the new one too, has `at`: when it was sent, YYYY-MM-DD HH:MM in the owner's task time zone, the zone
  `today` is told in.
- `tasks.auto_update` says what `chat` is and that the task list already holds what it changed, so it changes nothing
  itself. The history scan reads its own window of messages as before.
- What each message of a chat shows a read is kept in memory, up to 6,000 messages, so the next read of the same chat
  looks only at what is new. A hide or a new guard epoch looks again.
- Hermes measures every question in characters with its words unescaped, up to 200,000, and returns the tokens a read
  took beside its answer.
- The owner can try a read again with another amount of chat: `POST /v1/tasks/reads/trial` `{event, hours, least,
  most}` builds the same question for a message auto update read, asks the reader, and returns the question, the
  answer, its time and tokens, keeping and applying nothing. `GET /v1/tasks/reads/trial?scope=&since=&until=&limit=`
  lists the messages read in a project between two times.
- `tools/acceptance/task_read_replay.py` runs on an install and reads a project's real messages again with several
  windows, and with another reader module beside them, comparing answers, times and tokens. Its report holds the
  messages' words and stays in an ignored directory.
- `tools/acceptance/task_read_eval.py` dates each case's chat, takes `--window HOURS[:LEAST[:MOST]]` (repeatable) to
  ask the same cases with several windows, and has cases where what the message is about was said hours or days
  before, in a busy chat or a quiet one, and where a long chat holds changes the list already shows:
  `far_ask_done(_fa)`, `quiet_chat_answer`, `answer_far_back`, `week_back_detail`, `no_reapply_chat(_fa)`.
- The eval chose a week. On the production model, in three rounds of 75 cases: `1:0:6` (close to the old window)
  was right in 69 to 70 with 2 to 3 wrong changes a round, `24:30` in 73 to 74 with one wrong change a round (a
  detail given three days before), and `168:30` in 74 with none wrong. A replay of real messages on the company install
  measures what a week costs in tokens and time and how many answers it changes, and may move `CHAT_HOURS`.
</decision>

<consequences>
- A read understands short answers, hand-overs and "done" by what was said before them, also in a quiet chat.
- A read's question grows from a few thousand characters to, in a busy week, the 100,000-character room: about
  $0.005 at most per read on the reader's model, and a little longer to answer.
- Building the chat looks at each new message once; later reads reuse what it showed.
- Checks: a store test that the chat holds this chat's messages only, oldest first, through the secret check, each
  edited message once at its newest words, within the window asked, and that a trial read keeps and applies nothing;
  Hermes tests for the character limit and the tokens returned; the real-model eval before merge.
</consequences>
