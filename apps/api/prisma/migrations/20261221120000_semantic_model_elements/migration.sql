-- CreateEnum
CREATE TYPE "SemanticElementKind" AS ENUM ('dataset', 'field', 'relationship', 'metric');

-- CreateEnum
CREATE TYPE "SemanticElementOrigin" AS ENUM ('declared', 'inferred', 'model_suggested', 'generated', 'imported', 'user');

-- CreateEnum
CREATE TYPE "SemanticElementReviewStatus" AS ENUM ('needs_review', 'accepted', 'rejected');

-- CreateEnum
CREATE TYPE "SemanticElementCheckStatus" AS ENUM ('passed', 'failed', 'inconclusive', 'not_checked');

-- CreateTable
CREATE TABLE "semantic_model_elements" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID NOT NULL,
    "kind" "SemanticElementKind" NOT NULL,
    "key" VARCHAR(500) NOT NULL,
    "origin" "SemanticElementOrigin" NOT NULL DEFAULT 'generated',
    "review_status" "SemanticElementReviewStatus" NOT NULL DEFAULT 'needs_review',
    "check_status" "SemanticElementCheckStatus" NOT NULL DEFAULT 'not_checked',
    "reason_code" VARCHAR(100),
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "in_model" BOOLEAN NOT NULL DEFAULT true,
    "proposal" JSONB,
    "edited_by_user" BOOLEAN NOT NULL DEFAULT false,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ,
    "run_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "semantic_model_elements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_elements_semantic_model_id_kind_review_statu_idx" ON "semantic_model_elements"("semantic_model_id", "kind", "review_status");

-- CreateIndex
CREATE INDEX "semantic_model_elements_semantic_model_id_check_status_idx" ON "semantic_model_elements"("semantic_model_id", "check_status");

-- CreateIndex
CREATE INDEX "semantic_model_elements_decided_by_user_id_idx" ON "semantic_model_elements"("decided_by_user_id");

-- CreateIndex
CREATE INDEX "semantic_model_elements_run_id_idx" ON "semantic_model_elements"("run_id");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_model_elements_semantic_model_id_kind_key_key" ON "semantic_model_elements"("semantic_model_id", "kind", "key");

-- AddForeignKey
ALTER TABLE "semantic_model_elements" ADD CONSTRAINT "semantic_model_elements_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_elements" ADD CONSTRAINT "semantic_model_elements_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_elements" ADD CONSTRAINT "semantic_model_elements_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "semantic_model_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

