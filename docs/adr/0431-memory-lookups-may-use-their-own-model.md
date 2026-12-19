# ADR-0431: Memory lookups may use their own model

<status>
Proposed on 2026-12-19, after one long-term memory recall cost about as much as the rest of its reply: each Honcho
memory chat runs several rounds, each round sends the whole context again, and Honcho's OpenAI-compatible transport has
no prompt cache. Follows [ADR-0429](0429-a-memory-recall-answers-with-what-is-ready-by-its-deadline.md) (a recall
answers by its deadline) and keeps [ADR-0380](0380-learning-gets-memory-notes-then-makes-one-cached-call.md) (memory learning makes its
own call on Anthropic's API). Accepted once the owner merges it.
</status>

<context>
- The agent's `memory_recall` asks Honcho's peer chat (the dialectic) at level `low`: up to five tool rounds and a final
  answer, on the memory model.
- Honcho's own example configuration runs every dialectic level on a small, fast model and keeps the larger model for
  its own learning parts. Nocheh ran every part on the memory model.
- Honcho picks a chat's model by its level, not per request, and Nocheh's learning falls back to the same chat when the
  memory provider is not Anthropic's API (ADR-0380).
</context>

<decision>
- Settings › Models has "Memory lookups" (`NOCHEH_MEMORY_LOOKUP_MODEL`), empty by default. Empty uses the memory model,
  as before. A model there must be on the memory provider, and the memory provider must be Anthropic's API, where
  learning makes its own call; elsewhere a lookup model would also change what memory learns, so it is refused.
- Honcho setup (`tools/operations/memory/honcho_setup.py`) gives every `DIALECTIC_LEVELS__*` the lookup model; the
  deriver, summary and dream parts keep the memory model. `meter.env` gets `NOCHEH_LOOKUP_MODEL`, and the route revision
  includes it, so the meter restarts with it.
- The meter admits the memory model or the lookup model on `/v1/chat/completions`; `/v1/messages` (learning) still
  takes only the memory model. Each call is held and priced at its own model, so Usage shows lookups on their own row
  and a monthly thinking limit counts them at their own price.
</decision>

<consequences>
- On a small model a lookup costs a fraction of what it did and should be quicker; whether its answers hold up is
  checked on real questions before an install turns it on. Turning it on or off restarts Honcho and the meter.
- Nothing changes on an install that leaves it empty.
- Checks: `services/honcho/test_meter.py`, `services/honcho/test_setup.py`, `services/hermes/test_provider_routes.py`.
</consequences>
