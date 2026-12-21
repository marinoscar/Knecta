-- AlterTable
ALTER TABLE "data_agent_preferences" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updated_at" DROP DEFAULT;

-- AlterTable
ALTER TABLE "data_chat_shares" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updated_at" DROP DEFAULT;

-- AlterTable
ALTER TABLE "data_import_runs" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "data_imports" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "llm_providers" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "oauth_authorization_codes" ALTER COLUMN "id" DROP DEFAULT;

-- CreateTable
CREATE TABLE "benchmark_suite_installs" (
    "id" UUID NOT NULL,
    "suite_key" VARCHAR(100) NOT NULL,
    "suite_version" VARCHAR(50) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'installing',
    "connection_id" UUID,
    "semantic_model_id" UUID,
    "ontology_id" UUID,
    "database_name" VARCHAR(200),
    "factory_model_hash" VARCHAR(100),
    "factory_examples_hash" VARCHAR(100),
    "data_fingerprint" VARCHAR(100),
    "error_message" TEXT,
    "installed_at" TIMESTAMPTZ,
    "restored_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "benchmark_suite_installs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmarks" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "name" VARCHAR(255) NOT NULL,
    "suite_key" VARCHAR(100) NOT NULL,
    "suite_version" VARCHAR(50) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'queued',
    "config" JSONB NOT NULL,
    "semantics_state" VARCHAR(30),
    "semantics_fingerprint" VARCHAR(100),
    "settings_snapshot" JSONB,
    "commit" VARCHAR(64),
    "spent_usd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "summary" JSONB,
    "baseline_id" UUID,
    "error_message" TEXT,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "benchmarks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_trials" (
    "id" UUID NOT NULL,
    "benchmark_id" UUID NOT NULL,
    "question_id" VARCHAR(100) NOT NULL,
    "category" VARCHAR(100) NOT NULL,
    "arm_ref" VARCHAR(100) NOT NULL,
    "arm_label" VARCHAR(255) NOT NULL,
    "trial_index" INTEGER NOT NULL,
    "slot" INTEGER NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "verdict" VARCHAR(30),
    "failure_reason" TEXT,
    "expected_outcome" VARCHAR(50),
    "outcome" VARCHAR(50),
    "checks" JSONB,
    "final_sql" TEXT,
    "result_summary" JSONB,
    "chat_id" UUID,
    "message_id" UUID,
    "duration_ms" INTEGER,
    "time_to_first_text_ms" INTEGER,
    "llm_calls" INTEGER,
    "prompt_tokens" INTEGER,
    "completion_tokens" INTEGER,
    "cost_usd" DECIMAL(12,6),
    "cost_known" BOOLEAN NOT NULL DEFAULT true,
    "phase_durations_ms" JSONB,
    "revisions_used" INTEGER,
    "retrieval_recall" DOUBLE PRECISION,
    "guards" JSONB,
    "caveat_count" INTEGER,
    "fallback_occurred" BOOLEAN NOT NULL DEFAULT false,
    "models" JSONB,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benchmark_trials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_check_runs" (
    "id" UUID NOT NULL,
    "suite_key" VARCHAR(100) NOT NULL,
    "suite_version" VARCHAR(50) NOT NULL,
    "semantics_fingerprint" VARCHAR(100),
    "status" VARCHAR(20) NOT NULL DEFAULT 'running',
    "results" JSONB,
    "commit" VARCHAR(64),
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,

    CONSTRAINT "benchmark_check_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "benchmark_suite_installs_suite_key_key" ON "benchmark_suite_installs"("suite_key");

-- CreateIndex
CREATE INDEX "benchmark_suite_installs_status_idx" ON "benchmark_suite_installs"("status");

-- CreateIndex
CREATE INDEX "benchmarks_user_id_idx" ON "benchmarks"("user_id");

-- CreateIndex
CREATE INDEX "benchmarks_status_idx" ON "benchmarks"("status");

-- CreateIndex
CREATE INDEX "benchmarks_suite_key_idx" ON "benchmarks"("suite_key");

-- CreateIndex
CREATE INDEX "benchmarks_created_at_idx" ON "benchmarks"("created_at");

-- CreateIndex
CREATE INDEX "benchmark_trials_benchmark_id_status_idx" ON "benchmark_trials"("benchmark_id", "status");

-- CreateIndex
CREATE INDEX "benchmark_trials_benchmark_id_slot_idx" ON "benchmark_trials"("benchmark_id", "slot");

-- CreateIndex
CREATE INDEX "benchmark_trials_benchmark_id_verdict_idx" ON "benchmark_trials"("benchmark_id", "verdict");

-- CreateIndex
CREATE INDEX "benchmark_trials_chat_id_idx" ON "benchmark_trials"("chat_id");

-- CreateIndex
CREATE INDEX "benchmark_trials_message_id_idx" ON "benchmark_trials"("message_id");

-- CreateIndex
CREATE UNIQUE INDEX "benchmark_trials_benchmark_id_question_id_arm_ref_trial_ind_key" ON "benchmark_trials"("benchmark_id", "question_id", "arm_ref", "trial_index");

-- CreateIndex
CREATE INDEX "benchmark_check_runs_suite_key_started_at_idx" ON "benchmark_check_runs"("suite_key", "started_at");

-- AddForeignKey
ALTER TABLE "benchmark_suite_installs" ADD CONSTRAINT "benchmark_suite_installs_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_suite_installs" ADD CONSTRAINT "benchmark_suite_installs_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_suite_installs" ADD CONSTRAINT "benchmark_suite_installs_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmarks" ADD CONSTRAINT "benchmarks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmarks" ADD CONSTRAINT "benchmarks_baseline_id_fkey" FOREIGN KEY ("baseline_id") REFERENCES "benchmarks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_trials" ADD CONSTRAINT "benchmark_trials_benchmark_id_fkey" FOREIGN KEY ("benchmark_id") REFERENCES "benchmarks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_trials" ADD CONSTRAINT "benchmark_trials_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "data_chats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_trials" ADD CONSTRAINT "benchmark_trials_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "data_chat_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "data_agent_preferences_user_ontology_key_unique" RENAME TO "data_agent_preferences_user_id_ontology_id_key_key";
