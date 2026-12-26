-- Suggested verified queries a person dismissed (#1057): one row per ontology and pattern key.

-- CreateTable
CREATE TABLE "data_agent_query_suggestion_dismissals" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "pattern_key" TEXT NOT NULL,
    "dismissed_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_agent_query_suggestion_dismissals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "data_agent_query_suggestion_dismissals_dismissed_by_id_idx" ON "data_agent_query_suggestion_dismissals"("dismissed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "data_agent_query_suggestion_dismissals_ontology_id_pattern__key" ON "data_agent_query_suggestion_dismissals"("ontology_id", "pattern_key");

-- AddForeignKey
ALTER TABLE "data_agent_query_suggestion_dismissals" ADD CONSTRAINT "data_agent_query_suggestion_dismissals_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_query_suggestion_dismissals" ADD CONSTRAINT "data_agent_query_suggestion_dismissals_dismissed_by_id_fkey" FOREIGN KEY ("dismissed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
