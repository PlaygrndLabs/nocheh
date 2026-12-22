import {sourceModelSchema} from '../source-model.js';
import {workflowSchema} from '../workflows/store.js';
import {derivedGuardSchema,controlGuardSchema} from './guard-schema.js';
import {derivativeSelectionSchema} from './selection-schema.js';
import {controlPolicySchema} from './policy-schema.js';
import {controlEntitySchema,derivedEntitySchema} from './entity-schema.js';
import {controlMemorySchema} from './memory-schema.js';
import {derivedLearnedSchema} from './learned-schema.js';
import {controlOperationSchema} from './operations.js';
import {runtimeContextSchema} from './prepared-context.js';
import {runtimeTurnSchema} from './turns.js';
import {oneTimeKeySchema} from './one-time-keys.js';
import {keyStopSchema} from './keys.js';
import {managedStorageSchema} from './browser-runs.js';
import {scheduleStorageSchema} from './schedules.js';
import {scheduleNoticeSchema} from './schedule-notices.js';
import {backgroundJobSchema} from './background-jobs.js';
import {machineSchema} from './machines.js';
import {runtimeProfileSchema} from './runtime-profiles.js';
import {securityCoreSchema} from '../security/store.js';
import {nativeReviewSchema} from './native-review.js';
import {memoryProblemSchema,noteLookupSchema} from './note-sources.js';
import {sharingContentSchema} from './sharing-schema.js';
import {portableHistorySchema} from './portable-schema.js';
import {storageWorkflowSchema} from './workflow-schema.js';
import {runtimeConfigurationSchema} from './runtime-configuration.js';
import {telegramActionSchema} from './telegram-action-schema.js';
import {telegramDispatchSchema} from './telegram-dispatch.js';
import {chatSendSchema} from './chat-sends.js';
import {privateAnswerSchema} from './private-answers.js';
import {storageWorkflowOwnerSchema} from './workflow-owner.js';
import {workflowSeenSchema} from './workflow-seen.js';
import {controlledActionSchema} from './controlled-action-schema.js';
import {turnReadsSchema} from './turn-reads.js';
import {actionContinuationSchema} from './action-continuations.js';
import {storageImportSchema} from './imports.js';
import {importedNamesSchema} from './imported-names.js';
import {importWorkflowSchema} from '../workflows/imports.js';
import {memoryAccessSchema} from './memory-access-schema.js';
import {ownerAutonomySchema} from './owner-autonomy.js';
import {taskSchema} from './tasks.js';
import {taskReadSchema} from './task-reads.js';
import {taskUpdateCardSchema} from './task-update-cards.js';
import {taskStatusSchema} from './task-status.js';
import {githubPullSchema} from './github-pulls.js';
import {notionSchema} from './notion.js';
import {sheetsSchema} from './sheets.js';
import {chatToolSchema} from './chat-tools.js';
import {promptSchema} from '../prompts.js';
import {telegramChatSchema} from './telegram-chats.js';
import {telegramTopicSchema} from './telegram-topics.js';
import {chatSchema} from './chat-schema.js';
import {chatRecordSchema} from './chats.js';
import {memberSchema} from './member-schema.js';
import {ownerMemberAskSchema} from './owner-member-asks.js';
import {sourceRetirementSchema} from './source-retirement.js';
import {reactionStateSchema} from './reaction-state.js';
import {exportedReactionSchema} from './exported-messages.js';
import {knowledgeManagementSchema} from './knowledge-schema.js';
import {stageTimingSchema} from './stage-timings.js';
import {schemaBuildSchema} from './dev-schema.js';
import {lexical} from './search-words.js';

// These fresh-install schemas deliberately contain no foreign database links.
// Cross-store references are checked by repositories and recoverable operations.
export const originalArchiveSchema=`
CREATE TABLE IF NOT EXISTS events (
 id text PRIMARY KEY, capture_sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 source_key text UNIQUE NOT NULL, channel text NOT NULL CHECK(channel<>'scheduler'),
 bot_id text NOT NULL, scope text NOT NULL, source_id text NOT NULL, revision text NOT NULL,
 origin text NOT NULL CHECK(origin IN ('live','import')),
 kind text NOT NULL CHECK(kind NOT IN ('runtime_context','transcript','extracted_text',
   'shared_knowledge','outbound_intent','outbound_result','schedule_definition','schedule_fire')),
 occurred_at text, received_at timestamptz NOT NULL DEFAULT now(),
 payload bytea NOT NULL, payload_hash text NOT NULL, original_text bytea,
 search_text text NOT NULL DEFAULT '', wire bytea
);
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_kind_check;
ALTER TABLE events ADD CONSTRAINT events_kind_check CHECK(kind NOT IN ('runtime_context','transcript','extracted_text',
 'shared_knowledge','outbound_intent','outbound_result','schedule_definition','schedule_fire','guard_result','learning_result','learned_memory','extraction_status',
 'memory_input','memory_result','memory_context','runtime_result','browser_result','scheduled_result','scheduled_prompt','scheduled_trigger','action_request','action_result','action_decision','owner_action_decision','action_control_reply','controlled_action_request','controlled_action_summary','controlled_action_result'));
CREATE INDEX IF NOT EXISTS events_scope_time ON events(scope,received_at,id);
-- An export's message is looked up by the second it was sent (ADR-0464).
CREATE INDEX IF NOT EXISTS events_scope_sent ON events(scope,occurred_at);
DROP INDEX IF EXISTS events_lexical;
CREATE INDEX IF NOT EXISTS events_words ON events USING gin(${lexical('search_text')});
CREATE TABLE IF NOT EXISTS artifacts (
 id text PRIMARY KEY, event_id text NOT NULL REFERENCES events(id), kind text NOT NULL,
 source_ref text NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
 file_hash text, byte_size bigint CHECK(byte_size>=0),
 CHECK((file_hash IS NULL)=(byte_size IS NULL)),
 CHECK(file_hash IS NULL OR file_hash ~ '^[a-f0-9]{64}$'), UNIQUE(event_id,source_ref)
);
CREATE OR REPLACE FUNCTION preserve_original_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.file_hash IS NOT NULL AND (NEW.file_hash IS DISTINCT FROM OLD.file_hash OR NEW.byte_size IS DISTINCT FROM OLD.byte_size)
 THEN RAISE EXCEPTION 'original_file_is_immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS preserve_original_file ON artifacts;
CREATE TRIGGER preserve_original_file BEFORE UPDATE ON artifacts FOR EACH ROW EXECUTE FUNCTION preserve_original_file();
${sourceModelSchema}
`;

export const initialDerivedSchema=`
CREATE TABLE IF NOT EXISTS derived_artifacts (
 id text PRIMARY KEY,event_id text,artifact_id text,kind text NOT NULL,
 content bytea NOT NULL,content_hash text NOT NULL,provenance jsonb NOT NULL,
 source_revision text NOT NULL,input_hash text NOT NULL,producer text NOT NULL,
 producer_version text NOT NULL,configuration_hash text NOT NULL,
 operation_id text UNIQUE NOT NULL,search_text text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS derived_event ON derived_artifacts(event_id,created_at,id);
ALTER TABLE derived_artifacts ALTER COLUMN event_id DROP NOT NULL;
ALTER TABLE derived_artifacts ADD COLUMN IF NOT EXISTS operation_reference jsonb;
ALTER TABLE derived_artifacts ADD COLUMN IF NOT EXISTS imported boolean NOT NULL DEFAULT false;
ALTER TABLE derived_artifacts DROP CONSTRAINT IF EXISTS derived_anchor;
ALTER TABLE derived_artifacts ADD CONSTRAINT derived_anchor CHECK(
 (event_id IS NOT NULL AND operation_reference IS NULL) OR
 (event_id IS NULL AND artifact_id IS NULL AND operation_reference IS NOT NULL AND
  coalesce(operation_reference->>'store'='control' AND operation_reference->>'kind'='operation'
    AND operation_reference ?& ARRAY['id','generation','input_hash'],false)));
CREATE INDEX IF NOT EXISTS derived_artifact ON derived_artifacts(artifact_id,kind,created_at,id);
DROP INDEX IF EXISTS derived_lexical;
CREATE INDEX IF NOT EXISTS derived_words ON derived_artifacts USING gin(${lexical('search_text')});
${derivedGuardSchema}
${runtimeContextSchema}
${derivativeSelectionSchema}
${derivedLearnedSchema}
${derivedEntitySchema}
${portableHistorySchema}
`;

export const initialControlSchema=`
CREATE TABLE IF NOT EXISTS service_heartbeats (
 service text PRIMARY KEY,seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS spending_pause (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 month text NOT NULL CHECK(month ~ '^[0-9]{4}-[0-9]{2}$'),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS installation (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 generation uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS capture_handoffs (
 event_id text PRIMARY KEY,source_revision text NOT NULL,payload_hash text NOT NULL,
 requested_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS source_intakes (
 event_id text PRIMARY KEY,source_revision text NOT NULL,input_hash text NOT NULL,
 transport text NOT NULL CHECK(transport IN ('capture','import')),
 state text NOT NULL CHECK(state IN ('pending','ready')),created_at timestamptz NOT NULL DEFAULT now()
);
${workflowSchema}
${importWorkflowSchema}
${storageImportSchema}
${importedNamesSchema}
${storageWorkflowSchema}
${runtimeConfigurationSchema}
${telegramActionSchema}
${telegramDispatchSchema}
${chatSendSchema}
${privateAnswerSchema}
${controlledActionSchema}
${turnReadsSchema}
${actionContinuationSchema}
${controlGuardSchema}
${controlPolicySchema}
${controlEntitySchema}
${controlMemorySchema}
${controlOperationSchema}
${runtimeTurnSchema}
${oneTimeKeySchema}
${keyStopSchema}
${runtimeProfileSchema}
${managedStorageSchema}
${scheduleStorageSchema}
${scheduleNoticeSchema}
${backgroundJobSchema}
${machineSchema}
${securityCoreSchema}
${nativeReviewSchema}
${memoryProblemSchema}
${noteLookupSchema}
${sharingContentSchema}
${memoryAccessSchema}
${ownerAutonomySchema}
${taskSchema}
${taskReadSchema}
${taskUpdateCardSchema}
${taskStatusSchema}
${githubPullSchema}
${notionSchema}
${sheetsSchema}
${chatToolSchema}
${promptSchema}
${telegramChatSchema}
${telegramTopicSchema}
${chatSchema}
${chatRecordSchema}
${memberSchema}
${ownerMemberAskSchema}
${sourceRetirementSchema}
${reactionStateSchema}
${exportedReactionSchema}
${knowledgeManagementSchema}
${stageTimingSchema}
CREATE TABLE IF NOT EXISTS attachment_retrievals (
 artifact_id text PRIMARY KEY,event_id text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','done','failed')),
 attempts integer NOT NULL DEFAULT 0,next_attempt timestamptz NOT NULL DEFAULT now(),error_code text
);
CREATE TABLE IF NOT EXISTS reprocess_jobs (
 id text PRIMARY KEY,request_hash text NOT NULL,file_reference jsonb NOT NULL,
 producer text NOT NULL,producer_version text NOT NULL,configuration jsonb NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','done','failed')),
 derived_id text,attempts integer NOT NULL DEFAULT 0,error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS capture_reconciliation (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 after_sequence bigint NOT NULL DEFAULT 0 CHECK(after_sequence>=0)
);
INSERT INTO capture_reconciliation(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS spool_failures (
 file_name text PRIMARY KEY,attempts integer NOT NULL DEFAULT 1,error_code text NOT NULL,
 seen_at timestamptz NOT NULL DEFAULT now()
);
${storageWorkflowOwnerSchema}
${workflowSeenSchema}
${schemaBuildSchema}
`;

export const storeSchemas={archive:originalArchiveSchema,derived:initialDerivedSchema,control:initialControlSchema} as const;
