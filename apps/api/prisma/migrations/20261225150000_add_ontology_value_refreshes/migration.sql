-- The last refresh of the value index of an ontology (#825): one row per ontology, removed with it. Counts and codes only.

-- CreateEnum
CREATE TYPE "OntologyValueRefreshStatus" AS ENUM ('running', 'completed', 'failed', 'cancelled');

-- CreateTable
CREATE TABLE "ontology_value_refreshes" (
    "ontology_id" UUID NOT NULL,
    "status" "OntologyValueRefreshStatus" NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "fields_indexed" INTEGER,
    "fields_skipped" INTEGER,
    "values_stored" INTEGER,
    "error_code" VARCHAR(40),
    "claim_token" UUID,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ontology_value_refreshes_pkey" PRIMARY KEY ("ontology_id")
);

-- AddForeignKey
ALTER TABLE "ontology_value_refreshes" ADD CONSTRAINT "ontology_value_refreshes_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_value_refreshes" ADD CONSTRAINT "ontology_value_refreshes_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
