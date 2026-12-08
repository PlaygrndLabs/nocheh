# ADR-0347: A card edit with no answer is tried once more

<status>
Accepted on 2026-12-08. The owner said yes to merging it, after a short network drop between the bot and Telegram lost
the edit that takes the buttons off an "added to a group" card the owner had answered. Extends [ADR-0238](0238-record-every-send-to-a-chat-app.md) and
the replaced-reaction rule of [ADR-0344](0344-a-task-that-changed-nothing-is-not-uncertain.md).
</status>

## Context

- After the owner answers a card, Nocheh edits it: the card shows the answer and loses its buttons. The "added to a
  group" card, task notices and approval cards all work this way.
- An edit that gets no answer from Telegram, such as in a network drop, is recorded as uncertain. Most callers,
  the group card and approval cards among them, never tried it again, so the card kept buttons that no longer apply, and
  Health counted a failed send for a day.
- An edit is safe to repeat. If the first one went, Telegram answers that the message is not modified, and nothing
  changes.

## Decision

1. The Telegram service tries a card or notice edit (approval card settle, notice edit) once more, 5 seconds later,
   when the first try got no answer: a timeout or a network error. A refusal, a rate limit and Nocheh's own hold are not
   tried again. The second try gets its own journal entry, since the first one's would answer it as uncertain, and its
   send record names the same send with `:retry:1`, so a second try that went recovers the first, as any retry does.
2. A failed or uncertain edit is recovered, listed but not a problem, once a later edit of the same message by the same
   bot and method went or changed nothing, at any time: the message then shows that later edit. Sent to apps says "a
   later edit went through".

## Consequences

- A short drop no longer leaves stale buttons or a Health warning.
- A drop longer than the pause still leaves the card as it was and the warning. A later press on the card edits it
  again, and that edit clears the warning.
- An approval card's settle can take up to about 5 seconds longer in a drop.
