# ADR-0418: Learning checks what it took from a message before saving it

<status>
Amends the single call of [ADR-0380](0380-learning-gets-memory-notes-then-makes-one-cached-call.md) and keeps the
reading of [ADR-0381](0381-learning-knows-what-a-reply-answers.md). Proposed on 2026-12-18, after four learning-instruction
and thinking changes failed to cut wrong items on real messages. Accepted by the owner on 2026-12-18 after the checker test
on already-judged real items, with its drops watched on live messages.
</status>

## Context

- On hard windows of real group messages, close to half of the Facts and claims single-call learning saves are wrong.
  The common kinds: an order or timing the messages don't show ("right after X"), a word or ask read literally, a done
  checklist item credited to the wrong person, and items learned from an earlier or replied-to message alone.
- Changes to the one learning call did not move it. Times on every message made order mistakes more frequent. Thinking
  at effort medium never thought; at effort high it thought on almost every message, and the wrong count stayed within
  the run-to-run noise of the blind judge.
- A second look, run on the items a blind judge had already marked, dropped most wrong items. Its first wording, which
  kept only what the trigger itself says, also dropped about half of the useful items, mostly short replies whose
  meaning sits in the message they answer.

## Decision

1. After the single call returns, Nocheh makes one more model call through the same meter: the check. It gets the
   evidence the learner read, minus the memory notes, and one line per item of `interpretations`, `entity_claims` and
   `entity_suggestions`. It answers one `{item, keep, why}` per item, in order.
2. The check's instruction is the editable `learning.check`. It keeps an item when the trigger is about it, using the
   other shown messages to fill in what the trigger refers to. It drops an item only when one of these clearly applies:
   the trigger only reacts or is not about it; it states an order or timing the messages don't show; it gives a word a
   meaning the evidence doesn't show; it credits an act to someone the messages don't show doing it; it reads a
   rhetorical question, joke or quote literally; or it adds a detail no message gives.
3. Dropped items are removed before the result is saved or published. The learning result's configuration keeps
   `check`: the number of items checked and, per dropped item, its name, reason (at most 200 characters) and value.
4. When the check cannot run or its answer does not fit (`check_unavailable`, `check_invalid`), every item is kept, as
   before, and the configuration says why. The Honcho-chat fallback is not checked.
5. The learning protocol does not change: nothing is learned again.

## Consequences

- A second call per message that learned anything. The check's instruction is short and the evidence is the learner's
  without notes, so it costs less than the learning call but close to doubles learning's cost per message.
- On 93 real items a blind judge had already marked (39 useful, 14 duplicate, 40 wrong), this wording dropped 9 wrong
  items and 1 useful one: wrong 40 -> 31, useful 39 -> 38. Most of its drops are items learned from an earlier message
  alone. Order, timing and guessed meanings mostly pass; they need another fix. A stricter wording dropped 28 wrong but 18
  useful, and a smaller model dropped about a third of the useful items with either wording.
- What was dropped and why stays visible in each learning result, so a wrongly dropped kind can be found and the
  instruction changed by the owner.
