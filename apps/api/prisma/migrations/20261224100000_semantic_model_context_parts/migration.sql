-- CreateEnum
CREATE TYPE "SemanticContextPartKind" AS ENUM ('text', 'file');

-- AlterTable
ALTER TABLE "semantic_model_runs" ADD COLUMN     "cached_tokens" INTEGER,
ADD COLUMN     "context_parts" JSONB;

-- CreateTable
CREATE TABLE "semantic_model_context_parts" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "SemanticContextPartKind" NOT NULL DEFAULT 'text',
    "title" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL,
    "added_by_id" UUID,
    "added_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_context_parts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_context_parts_added_by_id_idx" ON "semantic_model_context_parts"("added_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_model_context_parts_semantic_model_id_position_key" ON "semantic_model_context_parts"("semantic_model_id", "position");

-- AddForeignKey
ALTER TABLE "semantic_model_context_parts" ADD CONSTRAINT "semantic_model_context_parts_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_context_parts" ADD CONSTRAINT "semantic_model_context_parts_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: one text part per model with a context, its text copied byte for
-- byte. The author is who wrote the current text (the last editor, else the
-- creator) and the time is that of the last change (else the model's creation).
-- semantic_models is not changed.
INSERT INTO "semantic_model_context_parts"
  ("id", "semantic_model_id", "position", "kind", "title", "text", "added_by_id", "added_at")
SELECT gen_random_uuid(), m."id", 0, 'text', '', m."generation_context",
       COALESCE(m."generation_context_updated_by_id", m."generation_context_created_by_id"),
       COALESCE(m."generation_context_updated_at", m."created_at")
FROM "semantic_models" AS m
WHERE m."generation_context" <> '';
