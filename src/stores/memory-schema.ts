export const controlMemorySchema=`
CREATE TABLE IF NOT EXISTS memory_engine_connection (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 attached boolean NOT NULL DEFAULT false,verified boolean NOT NULL DEFAULT false,
 include_history boolean NOT NULL DEFAULT false,attached_at timestamptz,acceptance jsonb
);
INSERT INTO memory_engine_connection(singleton) VALUES(true) ON CONFLICT DO NOTHING;
ALTER TABLE memory_engine_connection ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;
ALTER TABLE memory_engine_connection ADD COLUMN IF NOT EXISTS workspace_revision integer NOT NULL DEFAULT 1;
-- A start-over (ADR-0386): learning finished before this time is never reused, so every saved message is learned again.
ALTER TABLE memory_engine_connection ADD COLUMN IF NOT EXISTS relearn_from timestamptz;
-- The unused-facts rule (ADR-0299): off (NULL) or a number of days. Facts' use is tracked from tracking_since, so the rule
-- hides nothing before it has watched for its full number of days.
CREATE TABLE IF NOT EXISTS memory_clean_up (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 hide_unused_days integer CHECK(hide_unused_days IS NULL OR hide_unused_days BETWEEN 30 AND 3650),
 tracking_since timestamptz NOT NULL DEFAULT now(),swept_at timestamptz,last_hidden integer,revision integer NOT NULL DEFAULT 0
);
INSERT INTO memory_clean_up(singleton) VALUES(true) ON CONFLICT DO NOTHING;
-- Whether new messages are learned into Nocheh's own Facts and People facts (ADR-0422): off unless the owner turns it on
-- (ADR-0529). An install that has the row keeps its setting. Long-term memory learns every message either way.
CREATE TABLE IF NOT EXISTS memory_facts_learning (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,changed_at timestamptz,revision integer NOT NULL DEFAULT 0
);
INSERT INTO memory_facts_learning(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS memory_generations (
 id text PRIMARY KEY,installation_generation uuid NOT NULL,guard_epoch bigint NOT NULL,
 audience text NOT NULL,state text NOT NULL DEFAULT 'building' CHECK(state IN ('building','ready','retired')),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE memory_generations ADD COLUMN IF NOT EXISTS root_reference jsonb;
ALTER TABLE memory_generations ADD COLUMN IF NOT EXISTS root_space text;
ALTER TABLE memory_generations ADD COLUMN IF NOT EXISTS last_ready_at timestamptz;
ALTER TABLE memory_generations ADD COLUMN IF NOT EXISTS error_code text;
ALTER TABLE memory_generations ADD COLUMN IF NOT EXISTS derivation_checked_at timestamptz;
ALTER TABLE memory_generations ADD COLUMN IF NOT EXISTS work_revision integer NOT NULL DEFAULT 1;
ALTER TABLE memory_generations ADD COLUMN IF NOT EXISTS representation_version text NOT NULL DEFAULT 'legacy-source-v1';
-- Earlier installs kept one workspace per guard epoch. Postgres cut that constraint's name to 63 characters, so it is dropped
-- by the name Postgres gave it.
ALTER TABLE memory_generations DROP CONSTRAINT IF EXISTS memory_generations_installation_generation_guard_epoch_audi_key;
DROP INDEX IF EXISTS memory_generations_versioned_audience;
-- One current workspace per installation; a fresh start retires it and opens the next.
CREATE UNIQUE INDEX IF NOT EXISTS memory_generations_current ON memory_generations(installation_generation) WHERE audience='installation' AND state<>'retired';
DROP TABLE IF EXISTS memory_entity_peer_mappings;
CREATE TABLE IF NOT EXISTS memory_ingestion_receipts (
 id text PRIMARY KEY,generation text NOT NULL REFERENCES memory_generations(id),
 source_reference jsonb NOT NULL,guard_source_id text NOT NULL,guarded_revision integer,
 prepared_id text NOT NULL,content_hash text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','uncertain','done','failed')),
 remote_id text,attempts integer NOT NULL DEFAULT 0,error_code text,
 next_attempt timestamptz NOT NULL DEFAULT now(),created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS peer_id text NOT NULL DEFAULT 'source';
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS uncertain_at timestamptz;
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS peer_ids jsonb NOT NULL DEFAULT '[]';
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS session_id text;
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS subject_entity_id text;
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS speaker_entity_id text;
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS record_kind text NOT NULL DEFAULT 'legacy_source';
CREATE INDEX IF NOT EXISTS memory_receipts_remote ON memory_ingestion_receipts(generation,remote_id);
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS source_references jsonb NOT NULL DEFAULT '[]';
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS dependencies jsonb NOT NULL DEFAULT '[]';
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS projection_reference jsonb;
CREATE INDEX IF NOT EXISTS memory_receipts_due ON memory_ingestion_receipts(generation,state,next_attempt);
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'owner';
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS session_key text;
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS logical_id text;
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS guard_mode text;
ALTER TABLE memory_ingestion_receipts ADD COLUMN IF NOT EXISTS retired_at timestamptz;
CREATE INDEX IF NOT EXISTS memory_receipts_live_session ON memory_ingestion_receipts(session_id,state) WHERE retired_at IS NULL;
CREATE INDEX IF NOT EXISTS memory_receipts_live_source ON memory_ingestion_receipts((source_reference->>'id')) WHERE retired_at IS NULL;
CREATE INDEX IF NOT EXISTS memory_receipts_source ON memory_ingestion_receipts((source_reference->>'id')) WHERE projection_reference IS NULL;
CREATE INDEX IF NOT EXISTS memory_receipts_live_writer ON memory_ingestion_receipts(generation,peer_id) WHERE retired_at IS NULL AND state='done';
-- The receipts that carry a message among others, for the dashboard's Learned into memory (ADR-0261 step 4).
CREATE INDEX IF NOT EXISTS memory_receipts_live_references ON memory_ingestion_receipts USING gin(source_references jsonb_path_ops) WHERE retired_at IS NULL AND state='done';
CREATE TABLE IF NOT EXISTS memory_sessions (
 workspace text NOT NULL REFERENCES memory_generations(id),key text NOT NULL,audience text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('conversation','entity_evidence','projection','material')),
 revision integer NOT NULL DEFAULT 1,session_id text NOT NULL UNIQUE,
 work_revision integer NOT NULL DEFAULT 0,prefetched_revision integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace,key)
);
CREATE INDEX IF NOT EXISTS memory_sessions_audience ON memory_sessions(workspace,audience,updated_at);
-- The owner's forwards and files have a session of their own (ADR-0257).
ALTER TABLE memory_sessions DROP CONSTRAINT IF EXISTS memory_sessions_kind_check;
ALTER TABLE memory_sessions ADD CONSTRAINT memory_sessions_kind_check CHECK(kind IN ('conversation','entity_evidence','projection','material'));
-- A memory wall: the sessions of a set of chats whose memory is read together (ADR-0286). members are the sessions
-- added to the wall; ready once what they had already learned has reached it.
CREATE TABLE IF NOT EXISTS memory_walls (
 workspace text NOT NULL REFERENCES memory_generations(id),wall text NOT NULL,chats jsonb NOT NULL,
 members text[] NOT NULL DEFAULT '{}',ready boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace,wall)
);
CREATE INDEX IF NOT EXISTS memory_walls_chats ON memory_walls USING gin(chats);
CREATE TABLE IF NOT EXISTS memory_session_deletions (
 session_id text PRIMARY KEY,workspace text NOT NULL REFERENCES memory_generations(id),session_key text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done')),deleted_conclusions integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz
);
-- An earlier write of a message that an edit or changed evidence replaced, forgotten in the engine by itself rather than
-- with its session (ADR-0357), and how many facts resting on it the engine deleted.
CREATE TABLE IF NOT EXISTS memory_write_deletions (
 receipt_id text PRIMARY KEY,workspace text NOT NULL REFERENCES memory_generations(id),session_id text NOT NULL,session_key text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done')),deleted_conclusions integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz
);
-- A write whose message was removed, not replaced (ADR-0461): memory is not read until nothing of it is left in the engine.
ALTER TABLE memory_write_deletions ADD COLUMN IF NOT EXISTS removed boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS memory_write_deletions_removing ON memory_write_deletions(workspace,session_id) WHERE removed AND state<>'done';
CREATE SEQUENCE IF NOT EXISTS memory_ingest_requests;
CREATE TABLE IF NOT EXISTS memory_workspace_deletions (
 workspace text PRIMARY KEY,state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done')),
 deleted_sessions integer NOT NULL DEFAULT 0,
 requested_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz
);
DROP TABLE IF EXISTS memory_context_snapshots;
CREATE TABLE IF NOT EXISTS interpretation_jobs (
 id text PRIMARY KEY,source_reference jsonb NOT NULL,workspace text NOT NULL,audience text NOT NULL,
 input_reference jsonb NOT NULL,binding jsonb NOT NULL,context_hash text NOT NULL,output_id text,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','publishing','done','failed')),
 attempts integer NOT NULL DEFAULT 0,result_ids jsonb NOT NULL DEFAULT '[]',publication_ids jsonb NOT NULL DEFAULT '[]',error_code text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS interpretation_inputs ON interpretation_jobs(context_hash,state);
ALTER TABLE interpretation_jobs ADD COLUMN IF NOT EXISTS rejected jsonb NOT NULL DEFAULT '[]';
`;
