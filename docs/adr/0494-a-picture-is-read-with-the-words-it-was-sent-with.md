# ADR-0494: A picture is read with the words it was sent with

<status>
Proposed on 2026-12-24, from a look at the ticks that a rebuild passed over. Extends
[ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md) (the message a reaction is on) and
[ADR-0465](0465-a-reply-shows-what-it-answers-and-a-change-its-message.md) (the message a reply answers), and changes how
[ADR-0492](0492-the-last-words-on-open-work-are-read-alone.md) shows a picture. Accepted once the owner merges it.
</status>

<context>
- People often write about their work and send its pictures right after, as messages of their own. A tick then goes on the last one,
  a picture without a caption, and so does an answer.
- A picture's text is what Nocheh reads in it, mostly the words of a screen. The read of such a tick was shown those words and no
  task, so it had to guess the work. When there was nothing to read in the picture, the tick was left out as one on a message
  without words. What the sender had written stood right beside it.
- ADR-0492 already shows a picture that says nothing at all by the words of its post, but one that Nocheh read something in by
  that alone, without the tasks of the post.
</context>

<decision>
- **A reaction on a picture that was sent without a word, or an answer to one, is read as if the words it was sent with were its
  caption.** The read is shown those words, then what Nocheh reads in the picture, and the tasks that those words were about. A read
  gets captioned pictures every day, so no instruction changes. The same goes for any other file without a word of its sender.
- The words it was sent with are the nearest ones that the same person sent in a row with it, within three minutes, in answer to
  the same message or to none: the rule of ADR-0492 for a post. Other pictures may stand between them.
- **Words on both sides of it are not taken**, since they may be about two things. Neither are any for a picture that a read or the
  owner already tied to a task. Both are shown as before. A picture that is still being read, or that the group may not read, is
  not passed over for the words beside it.
- The chat before a message, a history scan and the workflow note show a picture as before.
</decision>

<consequences>
- A tick on one of several pictures sent after the same words counts for those words, as a tick on the words themselves does.
- A tick on a picture with nothing to read in it and with words on both sides, or with none within three minutes, is still left out.
- Checks: `test/store-task-reactions.test.ts`, `test/store-task-rebuild.test.ts`.
</consequences>
