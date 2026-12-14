# ADR-0380: Learning gets memory notes, then makes one cached model call

<status>
Amends how learning asks for its result in [ADR-0228](0228-hermes-and-honcho-built-ins-replace-nocheh-copies.md) and
[ADR-0128](0128-learning-results-keep-valid-items.md); keeps the walls of [ADR-0286](0286-memory-walls.md) and the reading
rules of [ADR-0377](0377-memory-learns-what-matters-later-and-an-album-once.md). Proposed on 2026-12-14, after a running
install's learning calls were measured. Accepted once the owner merges it, after a comparison on real messages.
</status>

## Context

- Each message's learning (Facts, People claims, suggestions) asked Honcho's peer chat with the whole learning task as
  the question. A running install measured about 28,000 tokens for a first call, about 1.3 calls per message and about
  38,000 input tokens per message: about 90% of Honcho's model spend.
- Honcho's docs describe peer chat as a recall agent for natural-language questions. Learning sent it an extraction
  task with a 40-field schema, so each call also carried Honcho's own recall prompt and tools (about a fifth of the
  tokens), up to five tool rounds, and 25 plus 25 notes picked by embedding the first 8,192 tokens of the question, most
  of it the fixed instruction. On 12-12, 36 of 43 wrong Facts and claims repeated such a note.
- Honcho reached the model through its OpenAI-compatible route, which keeps no prompt cache, so the same instruction was
  paid for in full on every message.
- Honcho's docs offer another way to use its memory with one's own model: get context from Honcho, then call the model.

## Decision

1. Learning follows Honcho's get-context pattern. It asks Honcho for the participant's representation with the
   message's own text as `search_query`: at most 10 notes, inside the same wall or session list as before, with the
   wall's own key. A message without text reads no notes; a failed read learns without them.
2. Nocheh then makes one model call through Honcho's meter, on Anthropic's Messages API. The system part is the reading
   rules, the learning instruction and the answer's schema, worded as Honcho's JSON mode worded it. It is the same for
   every message and is marked for the prompt cache: the instruction names the trigger and the citable ids "as given
   with the evidence" instead of in place. The message's part holds `trigger_id`, `citable_ids`, the same context JSON
   and trimming as before, then the notes, labelled as possibly wrong, not evidence and never cited.
3. The meter keeps every guard it gives Honcho: the archive prepares (secret-checks) the request for the memory space,
   the memory model is the meter's own (the caller names none), output stays within 8,192 tokens, no tools and no
   streaming are offered. The call counts toward the same monthly thinking limit and spending pause, priced with
   Anthropic's cache read and write rates, which the meter now records apart. Sonnet 5.5 answers without thinking, as on
   the OpenAI-compatible route.
4. The Messages route answers only when the memory model is Anthropic's own API. With another provider, or an engine
   without this way to learn, learning asks Honcho's chat exactly as before. Replies' recall keeps Honcho's chat.
5. The saved learning result records which way it was made (`method: single_call` and the notes' size, or
   `reasoning_level: low`). The learning protocol and its input ids do not change, so nothing is learned again.

## Consequences

- An estimated 55 to 60% less learning input per message: no recall prompt or tool rounds, a cached instruction, and
  10 notes chosen by the message instead of 50 chosen mostly by the instruction. Facts, People claims and rules still
  fill most of the message's part.
- Notes picked by the message's text and labelled as hints should repeat fewer wrong notes; Honcho's chat could also
  search messages, which one call cannot.
- The Sonnet 5.5 cache read price is corrected to $0.10 per million tokens in the meter and the Usage page.
- Before merging, about 40 real messages' saved results are compared with the new call's results on the owner's
  machine; it ships only if the new results are at least as good.
