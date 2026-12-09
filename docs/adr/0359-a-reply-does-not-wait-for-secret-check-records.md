# ADR-0359: A reply does not wait for secret check records

<status>
Proposed on 2026-12-09, after a read-only timing of a running install found a member's first message in a new chat
waiting about 13 s, before the model was called, for Nocheh to save the records of about 270 checked texts. Accepted
once the owner merges it. Extends [ADR-0138](0138-shared-context-detection.md),
[ADR-0170](0170-secret-check-results-survive-guard-epochs.md) and [ADR-0251](0251-fixes-that-lose-nothing.md); keeps
[ADR-0208](0208-running-jobs-carry-across-quiet-epochs.md).
</status>

## Context

- Every model request passes the secret check text by text. A text this chat's audience has not prepared in this guard
  epoch is checked (or reuses a shared result), and then its guarded copy is saved: a runtime context row, the check's
  result, a guard source with a revision and a publication, and a pointer for the next request.
- The guarded copy is the text with the check's findings in it and the fixed secret patterns masked. The saving step
  computed it inside the publication and read it back, one text after another, four at a time. A new chat's first
  request carries the system prompt, every tool's schema (each key is a text) and the carried messages: about 270 new
  texts and about 44,000 database calls before the model was called. A request after a guard epoch moved read each
  earlier copy back one by one, about 3,900 calls.

## Decision

```
request ──► known prepared values ──► earlier copies (one read) ──► new texts: one checkpoint query
        ──► secret check (as before, findings held back and confirmed alone as before)
        ──► guarded copy = guardedText(text, findings)  ──► model request goes on
                                                          └─► later, in order: runtime context rows, empty shared
                                                              results, the check's results, confirmed findings,
                                                              publications and pointers
```

1. A new text's guarded copy is made in memory with `guardedText`, the same function the publication uses, and the
   request goes on with it. Its records are saved after, in the order a waiting request saved them, at most four
   publications at once. Each published copy is compared with the copy sent; a difference is logged as
   `secret_check_copy_differs`.
2. What a later result must never beat is still saved before the request goes on: a shared result that holds a
   finding or holds a text back (ADR-0251). An empty shared result, which never replaces another, is saved later.
3. A text an earlier try recorded but may have published, possibly with an owner's edit, is still published and read
   before the request goes on.
4. While its records are saved, a text stays claimed with its guarded copy, so the same text in the same audience and
   epoch reads that copy with no new check. A save that fails is logged as `secret_check_save_failed` and fails no
   request; the next request finds no pointer and checks and saves the text again, reusing any saved check result.
5. Earlier copies and the copies of pointed-to texts are read with one `readMany` and their pointers written in one
   statement; earlier checkpoints of new texts are read in one query (`DerivedRepository.checkpoints`).
6. The binding checks stay where they were: the audience is checked before the copies are used and once more after the
   request is rebuilt, and the broker checks the binding again before each attempt.

## Consequences

- Measured on a synthetic first request (8 system blocks, 40 tools, 50 messages, secrets in three scripts, a fixed
  pattern and a text past 24,000 characters): database calls before the model call fell from about 44,500 to about
  110, and after an epoch move from about 3,900 to about 40. With 1 ms added to every database call, the wait fell
  from 26 s to 0.4 s, and after an epoch move from 5.2 s to 0.08 s. The request sent was byte-for-byte the same as
  before in all three cases.
- What is hidden, held back, confirmed or shared is unchanged. The saving work itself is unchanged and still runs; it
  now runs beside the reply.
- A restart while records are being saved loses only those records; the next request checks those texts again.
- A text asked for by another audience while the first audience's empty results are still being saved may be checked
  again instead of reusing them.
