-- Synonym suggestions for many fields as a background job (#827): one row per job, deleted 24 hours after it ended.

-- CreateEnum
CREATE TYPE "SemanticModelSuggestionJobStatus" AS ENUM ('running', 'completed', 'failed', 'cancelled');

-- CreateTable
CREATE TABLE "semantic_model_suggestion_jobs" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "SemanticModelSuggestionJobStatus" NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "result" JSONB,
    "error_code" VARCHAR(40),
    "cancel_requested_at" TIMESTAMPTZ,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_suggestion_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_suggestion_jobs_semantic_model_id_user_id_st_idx" ON "semantic_model_suggestion_jobs"("semantic_model_id", "user_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "semantic_model_suggestion_jobs_finished_at_idx" ON "semantic_model_suggestion_jobs"("finished_at");

-- One running job per model and user (not in schema.prisma: Prisma cannot declare a partial index)
CREATE UNIQUE INDEX "semantic_model_suggestion_jobs_one_live" ON "semantic_model_suggestion_jobs"("semantic_model_id", "user_id") WHERE "status" = 'running';

-- AddForeignKey
ALTER TABLE "semantic_model_suggestion_jobs" ADD CONSTRAINT "semantic_model_suggestion_jobs_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_suggestion_jobs" ADD CONSTRAINT "semantic_model_suggestion_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
