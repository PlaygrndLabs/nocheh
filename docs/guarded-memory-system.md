# Guarded copies and primary memory

The accepted target below is defined in [SPECS.md](../SPECS.md), with rationale in
ADR-0033 and ADR-0142. Actual activation and acceptance are recorded in
[TASK.md](../TASK.md); the diagram describes system design, not the current
connection state.

```mermaid
flowchart TD
    S[Imports, live messages and files] --> A["Nocheh original archive<br/>Messages and files stay unchanged"]
    A --> P["Prepare once per revision<br/>Dedicated detector and media preparation"]
    P --> G["Saved guarded copies<br/>Automatic and owner revisions"]
    A --> D["Owner dashboard<br/>Inspect original and guarded versions"]
    G --> D
    D -->|Save or restore guarded wording| G
    A -->|Guard off| V[Audience and current-revision checks]
    G -->|Guard on| V
    V --> H["Hermes agent<br/>Native MEMORY.md, USER.md and sessions"]
    V -->|Learning consent| J[Durable ingestion receipts]
    J --> N["Honcho primary long-term memory<br/>Separate audience and mode generations"]
    N -->|Current recall| H
    H --> C["Reasoning providers<br/>Chosen in Settings › Models"]
    N --> B[Scoped preparation and spending gateway]
    B --> C
    B --> E["Dedicated embeddings<br/>$5 pilot then owner-set monthly cap"]
    G -->|Edit invalidates old context| I["Retire old profiles, caches and memory<br/>Rebuild current authorized sources"]
    I --> H
    I --> J
```

A fresh installation needs a model provider from Settings › Models. Honcho
memory attaches at startup; its embedding and recall acceptance is optional. [TASK.md](../TASK.md) records
the active installation's completed checks and remaining pilot work.

1. Import `Database password: mango123`. The original is archived unchanged.
2. Preparation saves `Database password: ***`. You can inspect both versions.
3. Save `Database credentials are in my password manager.` in the guarded editor.
4. With guarding **on**, current archive retrieval and permitted memory learning
   use that exact wording. Existing contexts retire; only current generations can
   be used. With guarding **off**, agents use originals with the same audience rules.

Normal reuse reads the saved copy without detecting the stored text again. A new
question, new tool result or new generated summary can require its own preparation.
Automatic preparation never replaces an original or an owner-edited projection.

<voice_notes>

Hermes's transcriber turns voice notes, audio files and round videos into text with
the Voice notes provider in Settings › Models. The transcript is checked for secrets
like typed text, and the original audio is kept. Without a key, a note records "Voice
note archived; transcription is not available." and never holds a reply.

</voice_notes>

## Operating the local system

- Apply configuration with `./bin/nocheh up`. `auto` migrates to `on`.
- Dashboard → Messages → open a message to inspect/edit guarded copies,
  original file access, preparation status and revision history.
- Dashboard → Memory → Long-term memory shows attachment, workspace, sessions, receipts, live-gate status,
  the embedding reservation and usage estimate, and an owner control for the
  monthly embedding cap after attachment. OpenAI's API Usage page is the source
  for billed usage; Nocheh's reservation is a conservative admission limit.
- `./bin/nocheh memory longterm status` provides the same connection state.
- `./bin/nocheh memory longterm attach --catch-up` includes consented sources
  received while detached. `--include-history` includes older consented sources.
- `./bin/nocheh memory longterm detach` stops memory use without deleting data.
- `./bin/nocheh memory longterm fresh-start` moves Honcho to a new, empty
  workspace that learns from messages received from then on, and deletes every
  earlier Nocheh workspace from Honcho with its Nocheh records. Original
  messages stay in the archive. `status` shows deletion progress under
  `workspace_deletions`.
  `fresh-start --from-archive` instead learns every saved message you allowed
  again in the new workspace.
- `./bin/nocheh memory start-over` shows how many Facts and People claims memory
  learned by itself and how many saved messages it would learn again.
  `--commit` takes those Facts and claims back and learns every saved message
  again, Facts and claims included; what you wrote or corrected stays.
  `--empty-notes` also starts every chat's notes empty (ADR-0386).
- `./bin/nocheh memory longterm retry-failed` reruns Honcho learning that ended in
  an error, such as during a provider outage, without resending messages.
- `./bin/nocheh memory longterm relearn [--chat ID ...]` re-learns every chat, or
  the chosen chats and their topics, from their saved messages: their Honcho
  sessions and what Honcho derived from them are replaced. Retired messages are
  left out. `estimate [--chat ID ...]` shows what each option would send first.
  Dashboard → Memory → Long-term memory has the same controls.
- `./bin/nocheh backup` preserves originals, guarded histories, native state,
  consent, receipts and a spending-ledger snapshot. Restores start inactive and
  detached on a separate memory network. Never replace a newer spending ledger
  with an older snapshot. Rebuild Honcho from the archive after reconciliation.
- `python3 -m tools.operations.archive.archive import DIRECTORY --restore-guarded` explicitly
  restores trusted guarded history from your own export. Ordinary imports prepare
  copies again and do not accept supplied guarded text as already trusted.

Configure embeddings in the root `.env`. Use the root `.env` for the active local installation.
The `OPENAI_API_KEY` value is the dedicated paid embedding credential.

```dotenv
NOCHEH_EMBEDDING_PROVIDER='openai'
NOCHEH_EMBEDDING_MODEL='text-embedding-3-small'
OPENAI_API_KEY='' # Set your dedicated key locally; never commit it.
```

For initial setup or an embedding HTTP 429:

1. Open [API billing](https://platform.openai.com/settings/organization/billing/overview)
   for the organization/project that owns the key. ChatGPT subscription billing
   is separate from API billing. Check available credit and applicable limits;
   a 429 can mean rate, credit, spending or usage limits, so key presence alone
   does not establish provider access.
2. Use the existing dedicated project key, or create a replacement on the
   [API keys page](https://platform.openai.com/api-keys) when needed. Save it as
   `OPENAI_API_KEY` in the root `.env` above, preserving the other settings. Do not
   paste it into chat.
3. Keep the configured `text-embedding-3-small` model for an existing small-model
   ledger. Changing a model is a memory rebuild operation, not a quota repair.
4. Apply with `./bin/nocheh up` or Apply in Settings › Models, then check
   `./bin/nocheh memory longterm status`.

OpenAI documents [separate API billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)
and [429 diagnosis](https://help.openai.com/en/articles/5955604-troubleshooting-api-rate-limits-and-429-errors).

Embeddings need OpenAI or a gateway that serves the same models; Anthropic cannot serve them. `text-embedding-3-large` is also supported
for a fresh setup; both models use 1536 dimensions. After the first paid attempt,
switching embedding models is blocked until memory is rebuilt, so incompatible
vectors cannot mix. The small model reserves $0.01 per bounded request; the large
model reserves $0.02. The total spending caps stay unchanged (ADR-0034).
`NOCHEH_MODEL` is the default reasoning model; Settings › Models can give each part its own provider and model.
The old `NOCHEH_EMBEDDING_API_KEY` is a migration alias; explicit `OPENAI_API_KEY`
wins, including an empty value. Of Honcho's services, only the provider gateway receives the paid key; Hermes also gets it when OpenAI serves voice notes or another part.
Settings displays credential presence, never its value. Change the key in Settings › Models;
Apply restarts the Honcho services.

Production Honcho uses pinned revisions and the installation Compose project.
The retained state directory and ledger have historical names for data compatibility;
they are production state and must not be reset to tidy their names. Fresh local
installations enable Honcho by default. `init` prepares its protected runtime
credentials, and `up` checks the pinned source and starts the production profile.
An explicit `NOCHEH_HONCHO_ENABLED='false'` disables that profile. After
configuring the dedicated embedding key and a model provider, start with:

```sh
./bin/nocheh init
./bin/nocheh up
```

Honcho memory is on by default: when the Honcho service is enabled
(`NOCHEH_HONCHO_ENABLED=true`), the store attaches it once at startup without
ingesting earlier history. It does not wait for a live acceptance check. Once the owner
attaches or detaches memory, the startup default no longer changes it. The optional Hermes-versus-Honcho comparison harness
has been retired; it was not a production acceptance gate.

The total pilot cap stays at $5. After the pilot, `./bin/nocheh honcho monthly`
enables a $5 per UTC calendar month cap and preserves all pilot reservations. If
the exhausted pilot blocks required live acceptance, the owner can activate
the monthly cap while memory is still detached and unverified. That does not
accept or attach memory. After accepted attachment, the owner can change the
monthly cap in Memory › Long-term memory from $0 to $15 in cent increments.
Changing or repeating the cap command cannot reset spending. The dashboard
shows reservation headroom and an estimate from provider-reported embedding
tokens; neither is an invoice.

During outages or rebuilding, current context, native notes and archive search
remain available with limited-memory status. Old provider data cannot be recalled
by editing a local copy. Guarding is preparation, not encryption or a guarantee
that the detector found every secret.
