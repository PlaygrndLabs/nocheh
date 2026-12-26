# ADR-0518: A secret is hidden behind a placeholder

<status>
Proposed on 2026-12-26, as the second step of keeping secrets from outside models
([ADR-0517](0517-a-local-finder-reads-beside-the-secret-check.md)). Accepted once the owner merges it. Putting the value
back where an action runs is the next step and gets its own ADR.
</status>

<context>
- The secret check writes `***` over each secret it finds. That is one-way: nothing can put the value back, so the
  agent can never use a secret, and two different secrets look alike.
- The owner wants a secret hidden before any outside model reads it, such as "password=2341414" becoming
  "password=<pass_1>", with the real value put back when the agent's action runs: in a tool call, a command, the browser
  and other actions.
</context>

<decision>
- **A secret becomes a placeholder**, such as `<pass_k3f9qa>`: `<`, a kind, `_`, six letters and digits, `>`. Its kind
  comes from the value's shape: `key` for a provider's key format or a long unbroken value, `phrase` for words with
  spaces, and `pass` for everything else, codes of digits included. The kind is only a hint for the model.
- **The name comes from the value**, with an HMAC keyed by `NOCHEH_VAULT_KEY`, so the same value has the same
  placeholder in every text, chat and check. Masking needs no lookup and stays a pure function. Copies saved before
  keep their `***`.
- **The value is kept sealed**, with AES-256-GCM and a key derived from the same secret, in `secret_vault` in the derived
  store. The rows are written a moment after masking, in batches, by each process that masks: nocheh-app and the
  broker. A placeholder whose row was never written is unknown, and the step that puts values back must stop on it.
- `./bin/nocheh init`, `up` and `make dev` create `NOCHEH_VAULT_KEY` once. It is never rotated: a new key could open no
  value kept before and would name each one anew. Only Nocheh's own services get it, and Hermes refuses to start with
  it. Without it, a secret is hidden as `***`, as before.
</decision>

<consequences>
- Different secrets now read differently, and the same secret reads the same everywhere. So a model can tell that two
  texts share one secret, but never what it is.
- A placeholder shows six characters of a keyed hash. Without the key, those cannot be turned back into the value or
  tested against a guess.
- The vault grows by one row for each different secret, and rows are never removed. Removing a message for good does
  not yet remove its secret from the vault.
- The `***` that copies saved before still hold stay until the stored archive is prepared again.
- Rejected: numbered placeholders per chat (`<pass_1>`), which need a shared counter and a lookup inside every mask;
  and the value sealed inside the placeholder itself, which needs no table but gives long random strings that a model
  copies wrong.
- Checks: `test/vault.test.ts` and `test/store-secret-vault.test.ts`.
</consequences>
