# ADR-0360: A long text is cut where no secret runs

<status>
Proposed on 2026-12-09, after work on the secret check found that a secret where a long text was cut into pieces was
checked half in one piece and half in the next, and hidden in neither. Accepted once the owner merges it. Extends
[ADR-0138](0138-shared-context-detection.md); keeps [ADR-0251](0251-fixes-that-lose-nothing.md) and
[ADR-0359](0359-a-reply-does-not-wait-for-secret-check-records.md).
</status>

## Context

- The secret check reads a text over 24,000 characters in pieces: a model request's runtime context
  (`src/stores/prepared-context.ts`, and `src/prepared-context.ts`) and a stored message or file (`prepareValues` in
  `src/guarded.ts`). Each piece is checked, saved and reused on its own, and the guarded copy is the pieces' guarded
  copies joined.
- The pieces were cut every 24,000 characters. A key, token or password across a cut was in neither piece whole: the
  check could not return it as a finding of either piece, the fixed secret patterns matched in neither, and it reached
  the model or memory as plain text.
- Overlapping the pieces would show the check the whole secret, but a finding must be text of the piece it masks, and
  each piece's guarded copy is saved and published from its own findings. Masking half a secret from a neighbour's
  finding would change how every piece is saved, published and reused.

## Decision

```
long text ──► fixed secret patterns, whole matches (labels included)
          ──► cut ≤ 24,000 characters in, within the last 2,000, at the first place that is free of a match:
                after a line break  >  after , { } [ ]  >  after other space  >  after a quote, ; ( ) < > |
          ──► none: a match starting in this piece goes whole to the next one, else cut at 24,000 as before
          ──► pieces checked, saved and joined exactly as before
```

1. `splitText` in `src/guard.ts` cuts every long text the secret check reads, in all three places. A text of 24,000
   characters or fewer stays one piece, as before. Every piece is at most 24,000 characters, so the check's batches of
   up to 50,000 characters still hold two pieces.
2. A key, token, password or connection secret holds none of these marks, so it lands whole in one piece. A line such as
   `password: …`, and a private key block with its line breaks, is a fixed pattern's match and is never cut.
3. Nothing else changes: findings, masks, records, publications and reuse are the same, and the pieces still join to
   the original text.

## Consequences

- A secret where a long text used to be cut is now checked whole and hidden. The new tests in `test/guard.test.ts`,
  `test/guarded.test.ts` and `test/store-prepared-context.test.ts` fail on the old cut and pass on this one.
- No extra check, call or record: the same number of pieces in measured texts (1 MB of prose, compact JSON or one
  unbroken run), and cutting takes about 5 to 20 ms per 1 MB.
- A long text checked before this change is cut at other places, so its pieces are checked once more the first time
  they are read.
- What is left: a secret that holds one of the marks, such as a passphrase with spaces, can still be cut when it lies
  across the place a cut must go; a text with none of the marks in 2,000 characters, or a single fixed-pattern match
  longer than a piece, is cut at 24,000 as before.
