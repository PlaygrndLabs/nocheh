# ADR-0433: Auto update asks nobody, and history says why

<status>
Proposed on 2026-12-20, after the owner asked that the tracker stop asking about changes and decide by itself.
Replaces the asking of [ADR-0416](0416-unsure-task-changes-come-to-the-owners-private-chat.md) and
[ADR-0426](0426-one-message-per-task-shows-from-what-to-what.md). Accepted once the owner merges it. Its tick rule
is general judgement since [ADR-0435](0435-the-reader-reads-like-a-teammate.md).
</status>

<context>
- A change auto update was not sure of went to the owner's private chat with Apply and Dismiss. The owner wants the
  tracker to be run by the agent: read the messages and reactions, decide, and update, asking nothing.
- A task's history showed that Nocheh changed it, but not which message made it do so or why.
- A builder ticked their own item on a teammate's to-do list, meaning "my part is done, your turn to review", and the
  read finished the task: the tick rule followed only the list's title or an earlier message, never the workflow note.
</context>

<decision>
- `TaskReadRepository.apply`: a change the reader is sure of is made, as before. One it is not sure of, or one the list
  refuses, is left out: kept in the read's row as before, so the Updates tab lists it under "Left out" and the owner may
  still apply it, but no message is made for it. `TaskUpdateCards` no longer queues; its stage drops a message never
  sent and still settles a sent one once its change is answered or replaced, and a press on one still answers it.
- `tasks.auto_update`: nobody checks the reader's changes; a change it is sure of is made at once and a guess is left
  out, so a change the message states plainly is sure. `why` is written for the team that reads it in the history.
  A tick on a to-do list says the work of the person who ticked is done: when the group's workflow note says someone
  else acts after that person, such as a review and merge by another person, the task moves to that step and waits on
  them; a tick by the last person to act finishes it. Eval cases `list_tick_hands_on`, `list_tick_by_reviewer` (58).
- No rule for one kind of message, such as a demo video or a first version, is added to the instruction: a read that
  finished an improvements task from a demo of the feature's first version is left to what the reader is shown, such
  as each task's own messages (a later change), never to a rule naming that case.
- `owner_task_activity.source` (jsonb, added if missing): for a change of auto update, the message's event, who wrote it
  (owner, or a person's account and name) and the reader's `why`, at most 200 characters. The group is the read's
  (`task_reads.group_id`), so a chat id is kept in one place only. A task's history gives `why` to anyone who sees the
  entry, the members' app too, and to the owner also `message` {event, from, by, place}; the dashboard shows "From a
  message by X in Group · Open the message" and "Reason: …". The owner's phone app shows the same without the link.
- The Updates tab shows all changes first and counts nothing.
- An owner export leaves out the person's name in `source`, as for other names Telegram showed.
</decision>

<consequences>
- The owner is never asked about a task change. A guess Nocheh got wrong is not made; one it should have made is found
  under Updates › Left out. A wrong change it made is undone from the task's history, which now says why it was made.
- Checks: store tests for the left-out guess, the old message's press and the history entry; browser test for the
  Updates tab and the history entry; the real-model eval keeps scoring only sure changes as made.
</consequences>
