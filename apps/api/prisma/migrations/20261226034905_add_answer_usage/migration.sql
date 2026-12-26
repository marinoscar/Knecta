-- CreateTable
CREATE TABLE "data_agent_answer_usage" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "chat_id" UUID NOT NULL,
    "user_id" UUID,
    "answered_at" TIMESTAMPTZ NOT NULL,
    "mode" TEXT NOT NULL,
    "tier" TEXT,
    "outcome" TEXT NOT NULL,
    "cannot_answer_reason" TEXT,
    "duration_ms" INTEGER,
    "llm_calls" INTEGER,
    "tokens_total" INTEGER,
    "evidence_source" TEXT,
    "statement_count" INTEGER NOT NULL,
    "sql_fingerprint" TEXT,
    "pattern" JSONB,
    "pattern_key" TEXT,
    "pattern_status" TEXT NOT NULL,
    "pattern_gaps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "period_kind" TEXT,
    "verified_query_id" UUID,
    "nearest_verified_query_id" UUID,
    "nearest_verified_score" DOUBLE PRECISION,
    "derive_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_agent_answer_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_agent_answer_usage_elements" (
    "id" UUID NOT NULL,
    "usage_id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "answered_at" TIMESTAMPTZ NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "data_agent_answer_usage_elements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "data_agent_answer_usage_message_id_key" ON "data_agent_answer_usage"("message_id");

-- CreateIndex
CREATE INDEX "data_agent_answer_usage_ontology_id_answered_at_idx" ON "data_agent_answer_usage"("ontology_id", "answered_at");

-- CreateIndex
CREATE INDEX "data_agent_answer_usage_ontology_id_pattern_key_idx" ON "data_agent_answer_usage"("ontology_id", "pattern_key");

-- CreateIndex
CREATE INDEX "data_agent_answer_usage_ontology_id_sql_fingerprint_idx" ON "data_agent_answer_usage"("ontology_id", "sql_fingerprint");

-- CreateIndex
CREATE INDEX "data_agent_answer_usage_elements_ontology_id_kind_name_answ_idx" ON "data_agent_answer_usage_elements"("ontology_id", "kind", "name", "answered_at");

-- CreateIndex
CREATE UNIQUE INDEX "data_agent_answer_usage_elements_usage_id_kind_name_role_key" ON "data_agent_answer_usage_elements"("usage_id", "kind", "name", "role");

-- AddForeignKey
ALTER TABLE "data_agent_answer_usage" ADD CONSTRAINT "data_agent_answer_usage_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_usage" ADD CONSTRAINT "data_agent_answer_usage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_usage_elements" ADD CONSTRAINT "data_agent_answer_usage_elements_usage_id_fkey" FOREIGN KEY ("usage_id") REFERENCES "data_agent_answer_usage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
