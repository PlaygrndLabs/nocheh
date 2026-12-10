# ADR-0362: A turn starts while its history is checked

<status>
Proposed on 2026-12-10, after a read-only timing of a running install found a reply that was not a chat's first
message spending about 14 s of its 20.6 s agent turn outside the model. Accepted once the owner merges it. Extends
[ADR-0359](0359-a-reply-does-not-wait-for-secret-check-records.md) and [ADR-0138](0138-shared-context-detection.md);
keeps [ADR-0251](0251-fixes-that-lose-nothing.md).
</status>

## Context

- Each reply turn is a fresh Python process in a fresh read-only container. Before the model is called it imports
  Hermes (about 1.8 s), checks the carried history for secrets (about 2.2 s, an AI check of the earlier reply), connects
  Nocheh's data tools and builds the agent (about 1.5 s), builds the system prompt (about 1.3 s) and has the broker check
  the model request (about 1.9 s, an AI check of the new message). After the model it tears the interpreter down.
- The history check waited on the network while nothing else ran, and the new message was checked in a second, later
  AI call. The image compiled only part of the Hermes tree, so every turn compiled 761 files again (the `persistence`
  package among them). The system prompt's toolchain line ran its short commands only when the prompt was built. The
  interpreter's teardown of thousands of modules took about a second after the result was written.

## Decision

```
start ─► imports ─► memory ─► history read ─► agent setup ─► prompt ─► (history ready) ─► model request
                                   └──► one secret check: history + new message ───────┘
         └──► toolchain probe ─────────────────────────────────────┘
result written ─► exit handlers ─► process ends (no module teardown)
```

1. The history read from the turn's own store goes to `/v1/context/prepare` in a background thread, with the new
   message appended as one more user entry, while the turn sets up its agent. The turn takes the prepared history just
   before the conversation starts; a failed or misshapen check fails the turn there, as before. The appended message's
   copy is dropped: the broker checks the model request as before and finds the message's shared result already made.
   A memory review still waits for its history check before it starts.
2. The toolchain probe that the system prompt uses starts as the turn starts. The probe and its line are unchanged.
3. The image compiles the whole Hermes tree, so a turn compiles nothing.
4. Once `main()` has written the result, the last exit handler ends the process with `os._exit(0)` after Hermes's own
   exit handlers ran. A turn that did not write its result exits as before.

## Consequences

- On a local copy of one turn with an instant model and a 2.2 s history check, the process took about 5.0 s instead of
  9.5 s. Expected on the running install: about 2 s from the history check, about 1.5 s from the second AI call, and
  1 to 3 s from compiling, the probe and the teardown.
- What the secret check hides, holds back or confirms does not change: the same texts reach the same check; only the
  new message is checked earlier and in the history's batch, whose findings are confirmed alone as before (ADR-0251).
- Time before the turn's first measured step (container start, the parent's own steps) and after it is still
  unmeasured.
