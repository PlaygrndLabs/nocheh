# ADR-0513: A scan reads a picture with the words it was sent with

<status>
Proposed on 2026-12-26, before the first rebuild of a group with topics and many pictures. Extends
[ADR-0494](0494-a-picture-is-read-with-the-words-it-was-sent-with.md) (a picture is read with the words it was sent with) from the
read of one message to history scans ([ADR-0414](0414-a-history-scan-fills-the-backlog.md)) and their looks
([ADR-0498](0498-a-scan-looks-once-more-at-each-open-task.md)). Accepted once the owner merges it.
</status>

<context>
- People often write about their work and send its pictures right after, as messages of their own. When a new tick on such a picture
  is read, or an answer to one, the words beside it are shown with it, and the tasks that those words were about (ADR-0494).
- A history scan was shown only what Nocheh reads in the picture, and no task. When the picture had not been read, as after an
  import that leaves files out, the tick was missing altogether, and an answer did not say what it answers.
- A tick is often the only end that work has, and a scan goes through all those of past months. In one group one in six stood on a
  picture without a word, and half of these had the words of its sender right beside them.
- Which words stand right beside a picture was judged by the whole group. In a group with topics, what somebody else wrote in
  another topic within the same three minutes stood between them.
</context>

<decision>
- **A window of a history scan, and a look at open work, show a tick on a picture without a word, or an answer to one, as ADR-0494
  has it for a new one**: with the words it was sent with, then what Nocheh reads in the picture, and with the tasks that those
  words were about. The same goes for the few messages that a window is shown before its own. A scan gets captioned pictures all the
  time, so no instruction changes.
- **In a group with topics only the talk of the picture's own topic counts** for which words stand right beside it. This holds for
  the reads of new messages too. The group's General chat is one of the topics.
- A picture that is already tied to a task stands for itself, as before, but only when there is something to read in it. Without
  that, a second tick on it, or an answer, comes with the words beside it too, since the first tick is what ties it.
- The picture itself stands among a scan's messages as before: by what Nocheh reads in it, or not at all.
- The chat that the read of a new message is shown has a picture as before.
</decision>

<consequences>
- What was put on a picture counts in a scan also when the picture was never read. So an import may leave old pictures out, and the
  ends that ticks tell are still found.
- A tick on a picture with words on both sides of it, or with none within three minutes, is shown as before: by what Nocheh reads in
  the picture, or not at all.
- Checks: `test/store-task-imported-history.test.ts`.
</consequences>
