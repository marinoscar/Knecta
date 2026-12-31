-- Package import as background jobs (OSL.10, #1514): one row per package. Only adds.

-- CreateEnum
CREATE TYPE "OntologyPackagePhase" AS ENUM ('read', 'check', 'import');

-- CreateEnum
CREATE TYPE "OntologyPackageStatus" AS ENUM ('running', 'completed', 'failed', 'cancelled', 'stopped');

-- CreateTable
CREATE TABLE "ontology_package_imports" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "phase" "OntologyPackagePhase" NOT NULL DEFAULT 'read',
    "status" "OntologyPackageStatus" NOT NULL DEFAULT 'running',
    "file" BYTEA,
    "file_name" VARCHAR(200),
    "manifest" JSONB,
    "report" JSONB,
    "ontology_name" VARCHAR(200),
    "model_name" VARCHAR(200),
    "source_map" JSONB,
    "checked_at" TIMESTAMPTZ,
    "steps" JSONB NOT NULL,
    "error_code" VARCHAR(60),
    "semantic_model_id" UUID,
    "ontology_id" UUID,
    "cancel_requested_at" TIMESTAMPTZ,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ontology_package_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ontology_package_imports_user_id_created_at_idx" ON "ontology_package_imports"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ontology_package_imports_status_heartbeat_at_idx" ON "ontology_package_imports"("status", "heartbeat_at");

-- CreateIndex
CREATE INDEX "ontology_package_imports_updated_at_idx" ON "ontology_package_imports"("updated_at");

-- CreateIndex
CREATE INDEX "ontology_package_imports_semantic_model_id_idx" ON "ontology_package_imports"("semantic_model_id");

-- CreateIndex
CREATE INDEX "ontology_package_imports_ontology_id_idx" ON "ontology_package_imports"("ontology_id");

-- AddForeignKey
ALTER TABLE "ontology_package_imports" ADD CONSTRAINT "ontology_package_imports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_package_imports" ADD CONSTRAINT "ontology_package_imports_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_package_imports" ADD CONSTRAINT "ontology_package_imports_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

