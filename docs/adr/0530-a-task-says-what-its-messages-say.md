# ADR-0530: A task says what its messages say

<status>
Proposed on 2026-12-26. The owner: "The task text must be based on the reference material, rather than being new text or the
agent's own personal interpretation. In fact, the agent's context should be structured in such a way that it cannot form an
incorrect interpretation.", and "a task might not be derived from a single message, but rather from a sequence of
conversations. The goal is to ensure that tasks are formulated using the language of the conversation itself". Replaces the
notes that the reader writes ([ADR-0435](0435-the-reader-reads-like-a-teammate.md),
[ADR-0443](0443-a-decision-on-a-tasks-work-goes-into-its-notes.md),
[ADR-0471](0471-a-no-to-a-decision-changes-a-tasks-notes.md)) and the way it words a title
([ADR-0395](0395-tasks-follow-what-the-groups-say.md),
[ADR-0427](0427-task-titles-in-a-chosen-language-and-full-phone-lines.md)); extends
[ADR-0467](0467-a-change-counts-when-two-answers-make-it.md),
[ADR-0476](0476-a-history-scan-counts-what-three-of-five-answers-make.md) and
[ADR-0524](0524-an-opened-task-shows-its-messages-as-a-chat.md). Accepted once the owner merges it.
</status>

<context>
- The reader wrote each task's title and notes itself. It put the work in better words, in more general ones, or in ones that
  nobody had used, such as "Improve" or "Implement". Later reads then judged new messages by these words, and no more by what
  had been said.
- Often nobody states the work in one message. "Yes, let us do that" names nothing, and the sentence that does stands three
  messages before it, written by somebody else.
- An instruction alone does not keep a model to what was said. Code can, as far as the words are copied and not written.
</context>

<decision>
**The reader copies, and code looks each copy up**

- In place of a title and notes, a change of the reader has `words`: the parts of the messages that say what the work is,
  copied letter for letter, as few as somebody who reads nothing else needs, and from several messages where no single one
  says it. The reader writes no text about a task but the one-line reason in its history.
- Nocheh finds each copy in the question that the reader was asked (`services/hermes/task_words.py`), and what it goes on
  with are the message's own words there. Capitals, keyboards, spaces and signs make no difference, nor does a small slip. A
  copy that runs over several messages or leaves words out is looked up in parts, and one that stands nowhere is left out.
- New work with no words found goes by its whole message when that is short, and is otherwise a guess, which is left out as
  any other. An item of a to-do list is itself what its task says.
- Two answers seldom copy the very same words, so they agree on them once both give some. New work is the same in two answers
  when they name the same message or half of their words are the same.

**The title is made of the copied words alone**

- A call of its own makes it, once the answers were compared: one line of at most 80 characters. It is shown the copied
  words, by their messages, and nothing else: not the rest of these messages, not who said them or when, no list, no other
  talk and no notes. A task that has a title and is given new words keeps it, or has only that changed which they change.
- It answers in steps, each of which the next one builds on: the language of the words, what they only point at, one line in
  that language, made of the words as they stand, and the title. The title is that line, or a faithful translation of it
  where the owner chose a language for titles.
- **Words that only point are followed back.** When new work's words say "it" and none of them names what that is, a second
  question looks in the talk before them, up to 20 messages of the same topic, for the words that do. These are copied and
  looked up as all others are, the task keeps them, and the title is made again with them.
- When a message changes what a listed task's work is, but only words that the task holds already were copied, the message
  itself, when it is short, is what was said.
- **Code refuses a title that says more.** A number, a link, or the name of a file or a branch has to stand in what the title
  was made from, and so do its first word and each longer one, in whatever form. A translation is held to the numbers, links
  and names, and the line it is made from to all of it. A refused title is asked for again with the words that nobody said,
  twice at the most. Then the translation whose line has the fewest of them is taken, new work without any goes by the team's
  own words, cut to 100 characters, and a listed task keeps the title it has.
- Both questions let the model think more than a read does (`EFFORTS` in `services/hermes/task_reads.py`): they are short,
  and their answer is what the team reads.
- The instruction for titles, and the one that finds words in a chat, can be edited in Settings › Assistant as all others can.

**What a task keeps, and who sees it**

- A task keeps where the words stand and never the words (`owner_tasks.said`): the message, the place in it, and a digest of
  them. They are read from the message each time, as its chat is
  ([ADR-0524](0524-an-opened-task-shows-its-messages-as-a-chat.md)): where an edit moved them they are found again, where it
  took them out they are gone, and a hidden message says nothing. A message that is removed for good takes its places along,
  also out of the history and what waits in Updates. A task keeps at most 12: the first, and the newest.
- **The reader sees a listed task by its title and by what was said of it**: the part that it began with and the two newest,
  each with who said it and when. Notes are the ones that people write. It is shown them and never changes them.
- New words and the title made of them are one change in the history, with their message, the reason and Undo. A title that a
  person wrote is not locked: a message sent after it may change it, and one sent before it does not, however late it is
  read.
- When the agent looks at one task in a chat, it is told what was said of it, of messages that this chat may read, and that
  others wrote it.
- A message whose words a task holds is one of the task's own, for its chat view and for later answers and reactions to it.

**Tasks from before**

- `POST /v1/tasks/words` gives the open tasks that auto update added their words and titles, for the whole project or one
  group. It counts first. Then each request does three tasks and names the next, so nothing runs by itself.
- For each task five answers look for its words in its chat, and a task changes only when most of them find the same work.
  The notes that Nocheh wrote go then. A title or notes that a person ever wrote stay, and so does a task whose chat does not
  tell its work.
- `POST /v1/tasks/words/undo` takes a whole run back.
</decision>

<consequences>
- A title takes one more call of a few hundred tokens for each new task and each change of what the work is. Most messages
  change nothing and cost what they did.
- Whether the right words were copied is still the model's to judge. A "not" that a title leaves out is held by the
  instruction alone. A title that is made keeps standing when its message is removed, until later words change it.
- The task list is searched by title and notes, and not yet by what was said.
- Rejected: to keep copies of the words, where each edit and each removal would have to follow; whole messages as a task's
  text, since one message often holds several pieces of work; one call that both reads and words the title, which has the
  list and the talk before it and falls back into its own words; to show the call for the title the messages around the
  words, from which it took other work of the same message into the title when a real model was asked; and to ask for the
  title again until it is free of every strange word, since a team's words also come in other forms.
- Checks: `services/hermes/test_task_words.py`, `test_second_opinion.py` and `test_task_reads.py`; `test/task-words.test.ts`,
  `test/store-task-words.test.ts` and the other store tests of the tracker. `tools/acceptance/task_read_eval.py` asks by the
  product's own steps, titles included, and has 76 new made-up cases: work that a talk comes to, several works in one
  sentence, later messages that change the work, and tasks that kept no words. It counts titles in another language and those
  that fell back to the team's words, and keeps every title for a person to read. A first run with a real model had 35 of 56
  such cases right. Most of the others failed at the title, which the call as it stands here was built for: it was shown the
  whole messages then, and its words were not followed back. No live install gets this before such a run holds.
</consequences>
