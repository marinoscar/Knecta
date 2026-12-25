-- Background deletion of a semantic model (#826): one row per model, removed with it.
-- The new status is not used here: an enum value cannot be used in the transaction that adds it.

-- AlterEnum
ALTER TYPE "SemanticModelStatus" ADD VALUE 'deleting';

-- CreateEnum
CREATE TYPE "SemanticModelDeletionStatus" AS ENUM ('running', 'stopped');

-- CreateTable
CREATE TABLE "semantic_model_deletions" (
    "semantic_model_id" UUID NOT NULL,
    "status" "SemanticModelDeletionStatus" NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "error_code" VARCHAR(40),
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_deletions_pkey" PRIMARY KEY ("semantic_model_id")
);

-- AddForeignKey
ALTER TABLE "semantic_model_deletions" ADD CONSTRAINT "semantic_model_deletions_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_deletions" ADD CONSTRAINT "semantic_model_deletions_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
