# ADR-0381: Learning knows what a reply answers, and guesses no word's meaning

<status>
Extends [ADR-0369](0369-learning-reads-a-message-with-the-messages-before-it.md)'s earlier messages and amends the learning
instruction of [ADR-0380](0380-learning-gets-memory-notes-then-makes-one-cached-call.md). Proposed on 2026-12-14, after
the first hour of single-call learning on a running install. Accepted once the owner merges it, after a retest on real
messages.
</status>

## Context

- In its first hour, single-call learning saved 4 Facts from one person's burst of 1 to 5 word replies; 3 were wrong.
- One misread the day: the message was a reply, and the message it answered was in the evidence, but unlabelled.
  Learning context deletes `reply_to_message` from every payload (so a reply cannot carry another topic's text) and
  nothing else said which shown message the trigger answers. The old Honcho-chat learning got the same input.
- One gave a slang word a made-up meaning. The reading rules already say never to guess an unfamiliar word, but the
  learning instruction asks for "meanings" and says nothing about where a meaning may come from.
- One copied that wrong Fact, saved 26 seconds earlier and listed in `entities.facts`.

## Decision

1. Facts learning's context gets `replied_to`: the ids of the shown observations the trigger replies to, next to
   `earlier` and `album`. It is present only when Facts learning asks for earlier messages. In a forum topic every
   message replies to the topic's first message, so that one is never listed.
2. The learning instruction says the messages a reply answers are read only to understand it, as earlier messages are:
   a short reply, a yes or no, or a day or time it names refers to them, and nothing is learned from them on their own.
3. It says a meaning of a word, abbreviation or slang is written only when the evidence states or shows it, never from
   what such words often mean or from a saved Fact or memory note; and that `entities.facts` are earlier readings that
   can be wrong, not evidence, so no meaning or day is taken from them.
4. The learning protocol does not change: nothing is learned again.

## Consequences

- A reply's words are read against what they answer. The fixed instruction grows by about 100 tokens; it stays cached.
- Some true meanings that the evidence does not show are left out.
- On 40 real messages, compared blind with the same messages learned without this change: wrong items 13 -> 12 (11
  without one copied from an earlier wrong Fact), useful items 15 -> 16. The 3 wrong Facts of the first hour are no longer
  made. A first wording, which did not say that replied-to messages are context only, made 18 wrong items and was dropped.
  Items learned only from earlier or replied-to messages remain the main kind of wrong item.
