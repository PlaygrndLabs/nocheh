<deployment>

# Nocheh services

[ADR-0048](adr/0048-containerized-management.md) defines the container migration.
Docker administration access is explicitly owner-authorized.
[TASK.md](../TASK.md) records implementation and activation evidence.

<layout>

One Compose project contains 18 continuously running containers when Honcho is
enabled, 20 with the Telegram mini app, and one more with pgweb. In the original-only layout, database initialization
runs inside `nocheh-db` before it reports healthy. The legacy layout retains
its application startup initialization.
Temporary isolated agent containers are additional.

| Service | Tool and purpose | Location / expected state |
| --- | --- | --- |
| `nocheh-dashboard` | Owner dashboard, configuration, monitoring and recovery | Docker / running |
| `nocheh-executor` | Inngest executor workflows and independent receipt recovery | Docker / running |
| `nocheh-app` | API, source capture, durable event publisher, ordinary Inngest handlers and the `/mcp` data tools for turns without the isolated runtime | Docker / running |
| `nocheh-db` | Separate Nocheh and Inngest databases and roles | Docker / running |
| `nocheh-security` | Security broker, guard, exact authorization checks and the `/mcp` data tools for isolated turns | Docker / running |
| `nocheh-telegram` | The Telegram bot: the only service holding its token; polls Telegram, shows typing and reactions, sends replies, cards and notices | Docker / running |
| `nocheh-whatsapp` | The WhatsApp front door: a linked device of a spare number and the only service holding its keys; receives messages, shows typing and reactions, sends replies ([whatsapp.md](whatsapp.md)) | Docker / running (idle while WhatsApp is off) |
| `hermes` | The agent behind the agent socket, with its native dashboard; the helper services for voice notes, images and the secret check | Docker / running |
| `nocheh-reader` | Parses the files people send (documents to text, pictures and recordings encoded again), each in a login of its own, with no network, no key and no state ([ADR-0285](adr/0285-files-are-parsed-by-a-separate-reader.md)) | Docker / running |
| `nocheh-finder` | Finds secrets in text with fixed rules and a small local model, with no network, no key and no state; for now it only reads beside the secret check and Hermes keeps counts of how the two compare ([ADR-0517](adr/0517-a-local-finder-reads-beside-the-secret-check.md)) | Docker / running |
| `hermes-agent-sb` | Launch sealed turn containers and job boxes; only agent infrastructure container mounting the Docker socket | Docker / running |
| `nocheh-machines` | Run the commands of jobs the owner approved on the owner's machines over SSH; the only service holding their keys | Docker / running |
| `inngest-server` | Workflow scheduling, retries, waits and inspection UI | Docker / running |
| `inngest-redis` | Durable workflow queue and run state | Docker / running |
| `honcho-api` | Memory API | Docker / running when enabled |
| `honcho-deriver` | Honcho's internal background processing | Docker / running when enabled |
| `honcho-postgres` | Memory, vectors and derivation jobs | Docker / running when enabled |
| `honcho-redis` | Memory cache | Docker / running when enabled |
| `honcho-provider-gateway` | Controlled model access and embedding spending records | Docker / running when enabled |
| `nocheh-miniapp` | Telegram mini app (Tasks, Board, Inbox, Schedules and More, and the members' app at `/m/`) and the door a project's GitLab calls ([GitLab](gitlab.md)); holds no credentials | Docker / running when set up |
| `nocheh-tunnel` | Tunnel connector; reaches only the mini app | Docker / running when set up |
| `pgweb-archive` | Read-only database viewer | Docker / optional-stopped |
| `honcho-cli` | One-shot memory inspection | Docker / optional-stopped |

Nocheh's master key `SERVICE_TOKEN` (its admin bearer and the key that signs every
pass) reaches only `nocheh-app`, `nocheh-security` and, for now, `nocheh-telegram` and
`nocheh-whatsapp`. The
agent login `AGENT_KEY` reaches `nocheh-app`, `nocheh-security`, `hermes` and
`hermes-agent-sb`; with it Nocheh and Hermes call each other, and on Nocheh's side it
reaches only the agent's own routes. `NOCHEH_HERMES_SESSION_TOKEN`, which opens
Hermes's own dashboard pages, reaches only `hermes`. The dashboard and executor
get none of them from Compose, but read `.env`; `nocheh-machines` holds only `NOCHEH_MACHINE_TOKEN`. Hermes and the
launcher refuse to start with `SERVICE_TOKEN` in their environment; see
[ADR-0295](adr/0295-agent-login-replaces-the-master-key-in-hermes.md). `NOCHEH_VAULT_KEY`, which names and seals the secrets the check
hides, reaches only `nocheh-app` and `nocheh-security`, and Hermes refuses to start with it
([ADR-0518](adr/0518-a-secret-is-hidden-behind-a-placeholder.md)).

`./bin/nocheh status` and Monitoring show each service's tool, purpose,
location, observed state and expected state. The Honcho metrics probe establishes
process availability; memory backlog and receipt observations establish progress.
API, capture and Inngest connectivity are separate observations.

`nocheh-machines` listens on port 8789 inside the Compose network only. Only
`nocheh-app` and `nocheh-machines` get `NOCHEH_MACHINE_TOKEN`. Only
`nocheh-machines` uses the machines' keys in `data/local/machines/` and mounts that
folder on its own; the dashboard and executor see it only inside the whole state
folder they mount for backups and restarts, and leave it out of backups. It has no
Docker socket, database login or service token. It runs from the management
image on the default network, with `host.docker.internal` mapped to the host, and
reports unhealthy when `ssh` cannot run as `NOCHEH_UID`. A job's commands reach it
from its sealed turn through `nocheh-security` and `nocheh-app`. It caps a command's
output frames at 8 MiB, their headers included, and runs one cleanup at a time for
each machine. Every command carries its job's id in its environment and holds the
job's marker file (`~/.nocheh/jobs/<job id>`) open, and a cleanup ends only the
processes with that marker, those left behind with that tag, and those they started;
see
[ADR-0231](adr/0231-owner-approved-jobs-work-on-the-owners-machines-over-ssh.md) and
[ADR-0237](adr/0237-stop-ends-only-the-programs-a-machine-job-started.md).

Nocheh runs no model provider service. Model calls leave through the security
broker (replies), `hermes` (the secret check, images and voice notes) and `honcho-provider-gateway` (memory and
embeddings) to the providers chosen in Settings › Models; see
[model providers](provider.md).

</layout>

<relationships>

```mermaid
flowchart TB
    Owner[Owner] --> Dashboard
    Telegram[Telegram] <--> Bot
    WhatsApp[WhatsApp] <--> Door
    Telegram -.->|mini app| Tunnel --> MiniApp --> Dashboard
    subgraph Docker["Local Docker Compose · 18 services, 20 with the mini app"]
        Dashboard["nocheh-dashboard :8783"]
        Executor["nocheh-executor<br/>imports · approved tools · receipt recovery"]
        App["nocheh-app<br/>API · capture · publisher · workflow handlers"]
        PG["nocheh-db<br/>separate Nocheh and Inngest databases"]
        Engine[inngest-server]
        Queue[inngest-redis]
        Bot["nocheh-telegram<br/>the Telegram bot"]
        Door["nocheh-whatsapp<br/>the WhatsApp linked device"]
        Hermes["hermes<br/>the agent · native dashboard"]
        Launcher[hermes-agent-sb]
        Reader["nocheh-reader<br/>reads files · no network, no key"]
        Finder["nocheh-finder<br/>finds secrets · no network, no key"]
        Security["nocheh-security<br/>broker and guard"]
        Machines["nocheh-machines :8789<br/>machine keys · SSH commands"]
        Memory[honcho-api]
        Deriver[honcho-deriver]
        MemoryDB[honcho-postgres]
        Cache[honcho-redis]
        Gateway["honcho-provider-gateway<br/>controlled model access and spending ledger"]
        MiniApp["nocheh-miniapp<br/>optional · no credentials"]
        Tunnel["nocheh-tunnel<br/>optional · outbound only"]
    end
    Dashboard --> App
    Dashboard --> Hermes
    Dashboard -.->|maintenance| DockerAPI[Local Docker engine]
    Executor -.->|approved tool sandboxes| DockerAPI
    Executor <-->|authenticated Connect via app| App
    Bot -->|capture| App
    App -->|presence · replies · cards| Bot
    Door -->|capture| App
    App -->|presence · replies| Door
    App --> PG
    App <--> Engine
    Engine --> PG
    Engine --> Queue
    App -->|prepared work| Hermes
    Hermes --> Launcher
    Hermes -->|files to read| Reader
    Hermes -->|texts to check| Finder
    Launcher --> Agents[Temporary isolated Docker agents]
    Launcher --> Box[Sealed job boxes · no network]
    Agents --> Security
    Security --> App
    App -->|approved machine jobs| Machines
    Machines -->|SSH| VM["The owner's machines"]
    Security -->|fetches provider key per call| Hermes
    Security --> Providers[Settings › Models providers]
    Hermes -->|secret check · images · voice| Providers
    App --> Memory
    Memory --> MemoryDB
    Deriver --> MemoryDB
    Memory --> Cache
    Deriver --> Gateway
    Memory --> Gateway
    Gateway -->|secret check| App
    Gateway --> Providers
    Gateway --> Embeddings[Dedicated capped embeddings provider]
```

Ordinary functions share one application and concurrency eight. Executor functions use
concurrency two. The application gives API/capture and workflow handlers separate
PostgreSQL pools, each capped at eight. SDK reconnection does not gate API startup.
Inngest Redis uses AOF, `appendfsync always` and `noeviction`.

Startup in the original-only layout: PostgreSQL and store provisioning →
application healthy → Inngest (also waits for Redis), and → security service →
Hermes. Jobs that wait at a start would call Hermes before it listens, so until it
first answers, for at most two minutes, each asks again after 3 s (`agentStart` in
`src/stores/workflow-service.ts`; the log says `agent_ready`, or `agent_wait_timeout`).
Initialization preserves existing data. Inngest retains its restricted database role
and cannot connect to the archive. See [ADR-0054](adr/0054-postgres-owned-store-bootstrap.md).
The legacy layout follows [ADR-0049](adr/0049-application-database-bootstrap.md).

</relationships>

<workflow>

Telegram → `nocheh-telegram` spools the update → `nocheh-app` archives it and requests the
preparation, memory review and reply workflows → files read and secret-checked into masked
copies → `nocheh-app` decides whether a group message addresses the bot, has `nocheh-telegram` show typing and 👀,
and starts a sealed Hermes turn through `nocheh-security`, with exact approvals for actions → Hermes returns the reply →
`nocheh-telegram` sends it, and it is archived. Memory review writes the masked messages it may learn from to Honcho beside the reply, once preparation finishes.

Preparation is a prerequisite. Workflow events carry opaque references and approved
metadata; originals, transcripts, arguments and credentials remain protected.
Telegram reception, synchronous security, Hermes reasoning and Honcho's internal
PostgreSQL derivation queue stay with their respective tools.

</workflow>

<dashboards>

- Owner dashboard: <http://localhost:8783/> for the `personal` workspace; another workspace
  uses its own ports ([several workspaces](deploy.md#several-workspaces)). Start with `./bin/nocheh dashboard`.
  It is independent of application and Inngest availability; it requires Docker.
- Hermes: <http://localhost:8783/hermes/nocheh>, through the owner session and the
  existing managed administration server. No separate frontend container or stock
  gateway/scheduler startup runs. Presentation preferences live in
  `data/local/admin/dashboard/home/`, separately from runtime profiles.
- Inngest inspection: <http://localhost:8783/inngest/runs>.
- Optional pgweb: <http://localhost:8782/>, after `./bin/nocheh db`.

React, React DOM, Three.js, GraphQL, pg, TypeScript and esbuild are libraries or
build tools, not additional production services. The management image contains Node 26.x, Python, and pinned Docker CLI tools.
It mounts installation paths at the same absolute locations for maintenance and
approved tool bind mounts. Docker-socket access for these two trusted services is explicitly owner-authorized.

</dashboards>
</deployment>
