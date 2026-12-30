-- CreateEnum
CREATE TYPE "SemanticContextSectionScope" AS ENUM ('general', 'targeted');

-- AlterTable
ALTER TABLE "semantic_model_context_parts" ADD COLUMN     "sections_splitter_version" INTEGER;

-- CreateTable
CREATE TABLE "semantic_model_context_sections" (
    "id" UUID NOT NULL,
    "part_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "heading" TEXT,
    "page_from" INTEGER,
    "page_to" INTEGER,
    "text" TEXT NOT NULL,
    "chars" INTEGER NOT NULL,
    "content_hash" VARCHAR(64) NOT NULL,
    "scope" "SemanticContextSectionScope" NOT NULL DEFAULT 'general',
    "targets" JSONB NOT NULL DEFAULT '[]',
    "matched_at_model_version" INTEGER,

    CONSTRAINT "semantic_model_context_sections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_context_sections_part_id_scope_idx" ON "semantic_model_context_sections"("part_id", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_model_context_sections_part_id_position_key" ON "semantic_model_context_sections"("part_id", "position");

-- AddForeignKey
ALTER TABLE "semantic_model_context_sections" ADD CONSTRAINT "semantic_model_context_sections_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "semantic_model_context_parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

