-- OB.4 (#694): one build record per ontology (steps and outcome). Additive.
-- CreateEnum
CREATE TYPE "OntologyBuildKind" AS ENUM ('create', 'rebuild', 'retry');

-- CreateEnum
CREATE TYPE "OntologyBuildStatus" AS ENUM ('running', 'completed', 'partial', 'failed');

-- CreateTable
CREATE TABLE "ontology_builds" (
    "ontology_id" UUID NOT NULL,
    "kind" "OntologyBuildKind" NOT NULL,
    "status" "OntologyBuildStatus" NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "report" JSONB,
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ontology_builds_pkey" PRIMARY KEY ("ontology_id")
);

-- AddForeignKey
ALTER TABLE "ontology_builds" ADD CONSTRAINT "ontology_builds_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_builds" ADD CONSTRAINT "ontology_builds_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

