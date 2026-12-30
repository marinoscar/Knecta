-- CreateEnum
CREATE TYPE "SemanticModelDraftStep" AS ENUM ('name', 'context', 'connections', 'tables', 'generate');

-- AlterTable
ALTER TABLE "semantic_model_context_file_jobs" ADD COLUMN     "draft_id" UUID;

-- AlterTable
ALTER TABLE "semantic_model_context_parts" ADD COLUMN     "draft_id" UUID,
ADD COLUMN     "run_id" UUID,
ALTER COLUMN "semantic_model_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "semantic_model_drafts" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "step" "SemanticModelDraftStep" NOT NULL DEFAULT 'name',
    "connection_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "selection" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_drafts_owner_id_updated_at_idx" ON "semantic_model_drafts"("owner_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "semantic_model_drafts_updated_at_idx" ON "semantic_model_drafts"("updated_at");

-- CreateIndex
CREATE INDEX "semantic_model_context_file_jobs_draft_id_user_id_started_a_idx" ON "semantic_model_context_file_jobs"("draft_id", "user_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "semantic_model_context_parts_draft_id_staged_at_idx" ON "semantic_model_context_parts"("draft_id", "staged_at");

-- CreateIndex
CREATE INDEX "semantic_model_context_parts_run_id_staged_at_idx" ON "semantic_model_context_parts"("run_id", "staged_at");

-- AddForeignKey
ALTER TABLE "semantic_model_context_parts" ADD CONSTRAINT "semantic_model_context_parts_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "semantic_model_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_context_parts" ADD CONSTRAINT "semantic_model_context_parts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "semantic_model_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_context_file_jobs" ADD CONSTRAINT "semantic_model_context_file_jobs_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "semantic_model_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_drafts" ADD CONSTRAINT "semantic_model_drafts_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Not in schema.prisma: Prisma cannot declare a CHECK or a partial index

-- A context part belongs to exactly one of a model, a draft and a run
ALTER TABLE "semantic_model_context_parts" ADD CONSTRAINT "semantic_model_context_parts_one_owner" CHECK (num_nonnulls("semantic_model_id", "draft_id", "run_id") = 1);

-- A context file job belongs to exactly one of a model and a draft
ALTER TABLE "semantic_model_context_file_jobs" ADD CONSTRAINT "semantic_model_context_file_jobs_one_owner" CHECK (num_nonnulls("semantic_model_id", "draft_id") = 1);

-- Positions are unique among the saved parts of each owner.
-- semantic_model_context_parts_position_key keeps them for a model.
CREATE UNIQUE INDEX "semantic_model_context_parts_draft_position_key"
  ON "semantic_model_context_parts"("draft_id", "position")
  WHERE "staged_at" IS NULL;
CREATE UNIQUE INDEX "semantic_model_context_parts_run_position_key"
  ON "semantic_model_context_parts"("run_id", "position")
  WHERE "staged_at" IS NULL;
