# Portable archive operations

For older Telegram history, use **Telegram Desktop**: open the chat's `…` menu,
choose **Export chat history**, select JSON and the desired date range/media.
Keep `result.json` beside its exported media folders. Telegram's separate native
macOS client may not expose this Desktop export feature.
[Official export instructions](https://telegram.org/blog/export-and-more).

The invitation's option to share recent history does not backfill this Bot API
integration. It archives delivered updates; general history retrieval is a
[user-account API method](https://core.telegram.org/method/messages.getHistory).
No user-account history connector is implemented. Export/import is the supported
backfill path; it makes old messages searchable without sending old replies.
**Messages › Import** in the dashboard uploads a Desktop export, maps each chat
and shows progress; the owner's private chat gets one notice once every imported
message is prepared.

<platform_sources>
The database also accepts platform-independent source objects through the
[versioned source descriptor](source-model.md). Platform adapters supply opaque
identities, observations, and typed relationships; portable exports retain them.
Slack and Discord export parsers are not implemented. The Telegram Desktop
parser and generic portable archive import remain the available file importers.
</platform_sources>

Start Compose with `./bin/nocheh up`. The CLI reads the ignored service token
and generated local port configuration; credentials never appear in arguments.

```sh
./bin/nocheh archive import-telegram /absolute/export/result.json
./bin/nocheh archive import-telegram /absolute/export/result.json --scope=-1001234567890
./bin/nocheh archive export --sources-only /absolute/new-export-directory
./bin/nocheh archive import /absolute/new-export-directory
./bin/nocheh archive remove-off-record
./bin/nocheh archive placeholders
```

`placeholders` counts the guarded copies that still hide a secret as `***` and how many can get placeholders from their
own original ([ADR-0522](adr/0522-old-copies-are-counted-before-they-get-placeholders.md)), and prints a code when there
are some. `placeholders --commit CODE` rebuilds exactly those in one batch: one epoch move, every chat's notes kept, no
memory refresh; the originals, the owner's edits and memory stay as they are
([ADR-0527](adr/0527-old-copies-get-placeholders-in-one-batch.md)). It needs `NOCHEH_VAULT_KEY`, and a backup first.
A secret whose ends could lie in more than one place keeps its `***` and is counted as `unsure`.
`placeholders --undo` counts the copies it made, and `placeholders --undo --commit CODE` puts their earlier copies back,
also in one batch.

Both a single-chat Telegram Desktop JSON file and `chats.list` exports are
supported. Original message/service-event JSON and chat metadata are retained.
Text entities are concatenated without normalization. Supplied photos, files and
thumbnails are copied with their bytes unchanged. Excluded/missing files remain
visible failures; absolute paths, traversal and escaping symlinks are rejected.

Desktop exports carry no topic field. For a forum supergroup, the importer
follows each message's reply links back to its topic's `topic_created` message
and records that topic beside the exported message; an export mapped to its own
live supergroup then files the message under that live topic. Messages in
General, or whose reply chain leaves the export, stay at group level.

You can export a chat again at any time and import it whole, for example to bring
the reactions people put since. A message Nocheh already has, received live or
from an earlier export, is not stored twice: it counts as already kept, and the
import takes over only the reactions on it, and a photo or file Nocheh lacks
([ADR-0464](adr/0464-a-message-is-kept-once-however-often-its-chat-is-exported.md)).
Map the export to the same chat as before, and export a basic group from the same
Telegram account as before: Telegram numbers its messages for each member, and
can date them a second or so apart, which the import allows for
([ADR-0470](adr/0470-an-exported-message-is-found-a-few-seconds-apart.md)). An
import of another account's export, or into another chat, stops and says so. To
have custom emoji reactions read as the emoji they stand for, export with stickers.

A mapped export is read in the chat it was mapped to, like a live message there.
Only Honcho memory learns it, after the owner's explicit choice on the import;
Hermes native notes never review imported messages (ADR-0198).

Unmapped Desktop chats use `desktop:TYPE:ID` scopes, available only to owner-wide
retrieval. Map a single export explicitly with `--scope`, or use `--scope-map`
with a JSON object mapping exported chat IDs to actual Telegram chat IDs. This
avoids guessing Telegram's different export/Bot API identifiers and accidentally
sharing imported private history with a group. The mapping is an owner operation.
A mapping names Telegram chat ids, the ids the archive keeps; the chat directory
finds the Nocheh chat a mapped scope belongs to, under its current or an older
Telegram id ([ADR-0252](adr/0252-chats-get-nochehs-own-ids.md)). Owner record exports carry the chat
records (`chats`, `chat_ids`), so a restore keeps every chat's id.

Native exports contain `manifest.json`, `events.ndjson`, and content-addressed
files. Incomplete exports are marked and cannot be imported. Reimport verifies
hashes, preserves original versus derived content and provenance, and is
idempotent. Stored event origin is retained, but import transport suppresses
dispatch.

Exports paginate immutable sources and fetch files separately. Pause archive
writes if an exact point-in-time export is required. Database backup/restore is
the operational recovery mechanism; the portable format is for exchanging source
data with other agent or memory stacks.

## Interfaces

All `/v1/` routes require bearer authentication. Only the owner/service credential
may ingest, import, export, upload files or inspect global status. Signed,
expiring read credentials bind the scope on the server; caller-supplied scope
arguments cannot broaden it. An owner DM can receive an archive-wide read
credential without receiving administrative API authority.

| Method / path | Behavior |
| --- | --- |
| POST `/v1/ingest` | Idempotent original event envelope |
| GET `/v1/search?q=...&limit=20` | Bounded PostgreSQL lexical search, no embeddings; `scope` keeps one chat, and `topic` with it one of its topics |
| GET `/v1/events/ID` | Original event, source reference, artifacts and derived text |
| GET `/v1/artifacts/ID/bytes` | Scoped, hash-verified original bytes |
| GET `/v1/exports/sources?after=ID&limit=20` | Owner-only source export page |
| POST `/v1/import` | Portable record; no historical dispatch |
| POST `/v1/artifacts/ID/bytes` | Owner upload with required SHA-256 |
| POST `/v1/imports/sources` | Source-export record; no historical dispatch |
| GET `/v1/status` | Service heartbeats, pending/failed archive work |

The `archive_search`, `archive_read`, `archive_page`
(one chat in time order, GET `/v1/archive/page?chat=&from=&to=&after=&limit=`)
and `memory_search` (long-term memory search by meaning in learned chats; Honcho today) tools of Nocheh's
MCP endpoint (`/mcp`), which Hermes offers as `mcp__nocheh__archive_search` and so on,
carry source references and bounded context. Each Hermes turn connects with its own turn
credential, held only in that turn's memory; a call without it is refused.
