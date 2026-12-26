# ADR-0522: Old copies are counted before they get placeholders

<status>
Proposed on 2026-12-26 ([ADR-0518](0518-a-secret-is-hidden-behind-a-placeholder.md)). Accepted once the owner merges
it. Changing the copies is a later step, on the owner's yes after the count.
</status>

<context>
- The owner wants the secrets already in the archive treated like new ones. Guarded copies made before ADR-0518 hide
  each secret as `***`, so the agent can never use them.
- A copy rebuilt with placeholders is a new guarded revision. Publishing a replaced revision moves the guard epoch and
  asks for a memory refresh, so redoing thousands of copies one by one would pause and re-check memory again and again.
</context>

<decision>
- **A copy's secrets come from its own original**, with no new check: the parts between its `***` are the original's
  own words, in order, so what lies between them is each secret. A copy whose texts do not line up that way, or whose
  original has a `***` of its own, is counted apart and left for a fresh check.
- **`./bin/nocheh archive placeholders` only counts** (`GET /v1/guards/placeholders`): current copies, the owner's own
  edits (never changed), copies that hide a secret, how many line up, and how many different secrets. It prints no
  text and no value, and changes nothing.
- The originals stay as they are. They are the archive's source of truth, and only the owner reads them.
</decision>

<consequences>
- The owner sees how big the change is before anything changes.
- The step that rebuilds the copies must publish them in one batch: one epoch move, no memory refresh for the
  placeholders alone, after a backup.
- Checks: `test/placeholder-remask.test.ts` and `test/store-secret-vault.test.ts`.
</consequences>
