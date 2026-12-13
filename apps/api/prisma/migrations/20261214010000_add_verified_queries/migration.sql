-- DA2.15 (#123): verified question and SQL pairs per ontology
CREATE TABLE "data_agent_verified_queries" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "sql" TEXT NOT NULL,
    "notes" TEXT,
    "embedding" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[],
    "source_message_id" UUID,
    "created_by_user_id" UUID,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "last_validated_at" TIMESTAMPTZ,
    "last_validation_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "data_agent_verified_queries_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "data_agent_verified_queries_ontology_id_status_idx" ON "data_agent_verified_queries"("ontology_id", "status");
CREATE INDEX "data_agent_verified_queries_created_by_user_id_idx" ON "data_agent_verified_queries"("created_by_user_id");

ALTER TABLE "data_agent_verified_queries" ADD CONSTRAINT "data_agent_verified_queries_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "data_agent_verified_queries" ADD CONSTRAINT "data_agent_verified_queries_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
