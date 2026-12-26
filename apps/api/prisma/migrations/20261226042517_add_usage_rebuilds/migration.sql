-- Building usage records from stored answers as a background job (#1055): one row per rebuild; finished rows are
-- deleted after 30 days. Also an index for the set-null of data_agent_answer_usage.user_id when a user is deleted.

-- CreateEnum
CREATE TYPE "DataAgentUsageRebuildStatus" AS ENUM ('running', 'completed', 'failed', 'cancelled');

-- CreateTable
CREATE TABLE "data_agent_usage_rebuilds" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "started_by_id" UUID,
    "status" "DataAgentUsageRebuildStatus" NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "error_code" VARCHAR(40),
    "cancel_requested_at" TIMESTAMPTZ,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_agent_usage_rebuilds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "data_agent_usage_rebuilds_ontology_id_started_at_idx" ON "data_agent_usage_rebuilds"("ontology_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "data_agent_usage_rebuilds_finished_at_idx" ON "data_agent_usage_rebuilds"("finished_at");

-- CreateIndex
CREATE INDEX "data_agent_answer_usage_user_id_idx" ON "data_agent_answer_usage"("user_id");

-- One running rebuild per ontology (not in schema.prisma: Prisma cannot declare a partial index)
CREATE UNIQUE INDEX "data_agent_usage_rebuilds_one_live" ON "data_agent_usage_rebuilds"("ontology_id") WHERE "status" = 'running';

-- AddForeignKey
ALTER TABLE "data_agent_usage_rebuilds" ADD CONSTRAINT "data_agent_usage_rebuilds_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_usage_rebuilds" ADD CONSTRAINT "data_agent_usage_rebuilds_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
