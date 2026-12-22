-- AlterTable
ALTER TABLE "semantic_models" ADD COLUMN     "generation_context" TEXT,
ADD COLUMN     "generation_context_created_by_id" UUID,
ADD COLUMN     "generation_context_updated_by_id" UUID,
ADD COLUMN     "generation_context_updated_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX "semantic_models_generation_context_created_by_id_idx" ON "semantic_models"("generation_context_created_by_id");

-- CreateIndex
CREATE INDEX "semantic_models_generation_context_updated_by_id_idx" ON "semantic_models"("generation_context_updated_by_id");

-- AddForeignKey
ALTER TABLE "semantic_models" ADD CONSTRAINT "semantic_models_generation_context_created_by_id_fkey" FOREIGN KEY ("generation_context_created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_models" ADD CONSTRAINT "semantic_models_generation_context_updated_by_id_fkey" FOREIGN KEY ("generation_context_updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: take the instructions of each model's earliest run that had any.
-- semantic_models.updated_at and model_version are left as they are.
UPDATE "semantic_models" AS m
SET "generation_context" = r."instructions",
    "generation_context_created_by_id" = r."created_by_user_id",
    "generation_context_updated_at" = now()
FROM (
  SELECT DISTINCT ON ("semantic_model_id") "semantic_model_id", "instructions", "created_by_user_id"
  FROM "semantic_model_runs"
  WHERE "semantic_model_id" IS NOT NULL AND "instructions" ~ '\S'
  ORDER BY "semantic_model_id", "created_at", "id"
) AS r
WHERE m."id" = r."semantic_model_id" AND m."generation_context" IS NULL;
