-- Background deletion of an ontology (#747): one row per ontology, removed with it.

-- CreateEnum
CREATE TYPE "OntologyDeletionStatus" AS ENUM ('running', 'stopped');

-- CreateTable
CREATE TABLE "ontology_deletions" (
    "ontology_id" UUID NOT NULL,
    "status" "OntologyDeletionStatus" NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "error_code" VARCHAR(40),
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ontology_deletions_pkey" PRIMARY KEY ("ontology_id")
);

-- AddForeignKey
ALTER TABLE "ontology_deletions" ADD CONSTRAINT "ontology_deletions_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_deletions" ADD CONSTRAINT "ontology_deletions_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
