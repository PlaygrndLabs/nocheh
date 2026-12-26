# ADR-0527: Old copies get placeholders in one batch

<status>
Proposed on 2026-12-26 ([ADR-0522](0522-old-copies-are-counted-before-they-get-placeholders.md)). The owner said yes
to placeholders in the copies the AI reads, with the originals left as they are and a backup first. Accepted once the
owner merges it.
</status>

<context>
- [ADR-0522](0522-old-copies-are-counted-before-they-get-placeholders.md) counts the guarded copies that hide a secret
  as `***` and can get its placeholder from their own original. On a busy install that is about a thousand copies.
- Publishing a replaced copy one at a time moves the guard epoch, drops every chat's Hermes notes and asks for a memory
  refresh each time: a thousand pauses and re-checks for what is the same text in another form.
- The count's route was only reachable as an ownerStoragePath it was not in, so the command answered `not_found`.
</context>

<decision>
- **`./bin/nocheh archive placeholders` prints a code** that names exactly the copies it counted, at their revisions.
  `--commit CODE` rebuilds them only when the count is still the same, or answers `placeholders_changed`.
- **Each `***` gets the placeholder of the value between the same words of the copy's own original**, in order. Only
  the `***` change; every other character of the copy stays. Each value is written to the vault first, and nothing
  changes unless every placeholder is there. Without `NOCHEH_VAULT_KEY` it answers `vault_key_missing`.
- **One batch** (`GuardRepository.publishBatch`): every new revision is staged first, then one epoch move revokes them
  all, records that every chat's notes are kept (ADR-0292) and asks for no Honcho or memory review refresh, then one
  transaction makes them current. A copy that changed meanwhile is left and counted. A rerun repeats nothing done.
- **Undo**: `--undo` counts the rebuilt copies that are still current and prints a code; `--undo --commit CODE` puts
  each one's earlier copy back, in one batch too. The earlier revisions stay in the history.
- The route `/v1/guards/placeholders` is the host's alone (management API), never the dashboard's.
- **Unsure spots stay `***`**: where the words between two `***` are short, such as a space or a comma, a secret's ends
  can lie in more than one place ("a b c" hidden as "*** ***" may be "a" and "b c", or "a b" and "c"). Such a value is
  never guessed, since an action would later fill in that name: the spot keeps its `***`. The count shows them as
  `unsure`, and copies with no other spot as `unsure_only`, left as they are.
- The owner's edits, the originals and long-term memory are never changed. Memory keeps what it learned from the
  copies with `***`.
</decision>

<consequences>
- Readers wait for one short publication: about 1,100 copies took 2.5 s in all locally, staging included.
- Each walk of the copies is quick: 135,000 copies of about 1.4 KB (a 390 MB store) took 3 s locally. A commit walks
  them twice, beside the count before it. The command waits up to an hour for a commit and 30 minutes for a count;
  the app sets no limit on how long an answer takes.
- Copies that do not line up keep their `***` until a fresh check.
- An original emptied by a removal for good ([ADR-0456](0456-a-removal-reaches-every-copy-of-a-message.md)) has nothing
  to rebuild from: its copy counts as not lined up only when it still shows `***`, and is otherwise passed over.
- The vault key lies in `.env`, which backups hold, so a backup holds the sealed values and their key together.
- Checks: `test/store-secret-vault.test.ts` (code, batch, one epoch, notes kept, no refresh, originals unchanged,
  undo, an install with emptied originals), `test/placeholder-remask.test.ts`.
</consequences>
