# ADR-0465: A reply shows what it answers, and a change names its message

<status>
Proposed on 2026-12-22, with [ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md) and
[ADR-0464](0464-a-message-is-kept-once-however-often-its-chat-is-exported.md), before a long history is read. Extends
[ADR-0438](0438-a-read-sees-the-chat-before-its-message.md) (a read's chat),
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (history scans),
[ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md) (history says why) and
[ADR-0450](0450-task-reads-see-a-projects-pull-requests.md) (a scan's pull requests). Accepted once the owner merges it.
</status>

<context>
- In a busy group almost half of the messages can be replies, and the shortest ones say the most: "merged", "yours now". A new
  message comes to its read with the one it answers. In the chat before it, and in a history scan's window, a reply stood
  alone. With two pull requests under way at once, nobody could tell which of them "merged" is about.
- A history scan reads up to 40 messages in one call. Every change it made was kept with the last message of the window, by the
  name of whoever wrote that one, and a new task was labelled with that message's topic. So a task's history opened a message
  that had nothing to do with the change.
- A window is read by itself. When it shows a reply to an earlier window's message, or a reaction on one, the task that window
  had made was known to the list alone, under words that the message need not have.
</context>

<decision>
- **What a reply answers** goes with it, as `replies_to`: when that message was sent, by whom, and its first 200 characters. A
  person of the project is named there by id too, as the one who answers is: with the answering person's id alone in sight, the
  work that Ali offers to do, and Mira says yes to, went to Mira. This holds in the chat of every read, of a message or of the
  code, and in a history scan's window, however old the answered message is. It is that message as it stands now, and it is shown
  only where the read may be shown it, after the secret check of both.
- **Which message a change is from.** Each message and each reaction in a scan's window has an `id`, and each change names in
  `item` the one that shows it, the last one when several do. The task's history opens that message and says who wrote it, or
  who put the reaction, and a new task is labelled with that message's topic. A change that names none is kept with the window's
  last message, as before: one wrong id does not throw away a window that is read and paid for.
- **What an earlier message was about.** In a scan, `replies_to` and `about` have `tasks`, as they do in a read of a new message: the
  listed tasks that message was about when it was read. For a message that a scan read, those are the tasks that a scan changed
  from it, which their histories know, and the ones it was sure the message is about while it had nothing to change, which
  `task_scan_links` keeps: a post that only shows what the list knows already is what a team often ticks days later.
- **What a scan is given, its instruction names.** ADR-0450 left a scan's pull requests to speak for themselves, and of a to-do
  list in its window the instruction told no more than the shape. Asked the same made-up cases many times, a scan then called
  work done in one answer of five although its pull request still waited for a review, and left the open items of a list out as
  guesses. The instruction now says what the pull requests are, that one of them can show who still has a step to do, and that
  each item of a list is a piece of work the team put there.
</decision>

<consequences>
- The chat holds as much as before: the words of an answered message count toward its limit of characters, as the reply's own do.
- A scan names one message for each change. When several messages of a window are about one task, a later tick on one of them
  that was not named finds its task by what that message, the task's title and its notes say. In the made-up cases it did so each
  time where the task has notes, as every one that auto update adds has. A task that someone added by hand, with no notes and
  with a title in other words than the message, was missed in one answer of three when the message was in Persian: such a tick
  adds the work once more, as finished.
- What a workflow note is learned from stays as it was, without what a reply answers.
- The histories of changes that a scan made before this keep the message they were kept with.
- Checks: `test/store-task-reactions.test.ts` (replies in a window and in a chat, the message, the sender and the topic of each
  change, a change that names none), `test/store-task-reads.test.ts` (the answer's `item`), and the made-up `reply_*`,
  `reaction_scan_sign_named`, `scan_pr_*` and `short_text_scan_list*` cases of `tools/acceptance/task_read_eval.py`.
</consequences>
