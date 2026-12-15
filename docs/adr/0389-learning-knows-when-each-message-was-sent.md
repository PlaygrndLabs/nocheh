# ADR-0389: Learning knows when each message was sent

<status>
Extends [ADR-0369](0369-learning-reads-a-message-with-the-messages-before-it.md) and
[ADR-0381](0381-learning-knows-what-a-reply-answers.md). Proposed on 2026-12-15, after a day of single-call learning on
a running install. Accepted once the owner merges it, after a retest on real messages.
</status>

## Context

- On a running install, 12 of 38 Facts learned in four hours were wrong, and 6 of those were about order or time: one
  message "right after" another, or something a day early.
- Learning read the earlier messages with only their sender and words, so it had no times for them. The trigger kept
  Telegram's `date`, a Unix number, which a model turns into a day and weekday poorly, and never in the owner's zone.

## Decision

1. Facts learning's context gets `sent`: the owner's time zone (Settings › General) and, for each shown message, when
   it was sent there as day, weekday and minute (`2026-12-15 Tue 14:03`). The time is Telegram's own date, or else when
   Nocheh saved the message; an old Desktop export's local time is kept as it was written. A query trimmed of messages
   lists only the ones it still shows.
2. The learning instruction says to read today, tomorrow, a weekday or a time in a message from that message's own sent
   day, and to state an order (before, after, right after) or a day, date or time only as `sent` and the messages' own
   words show it, otherwise to leave the order and the time out.
3. It is present only when Facts learning asks for earlier messages. The learning protocol does not change: nothing is
   learned again.

## Consequences

- Each learned message carries about 25 more tokens per shown message.
- Days and weekdays are the owner's, also in a member's group.
