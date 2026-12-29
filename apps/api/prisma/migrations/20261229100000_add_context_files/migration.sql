-- CreateEnum
CREATE TYPE "SemanticContextReadStatus" AS ENUM ('read', 'partial', 'unreadable');

-- CreateEnum
CREATE TYPE "SemanticModelContextFileJobStatus" AS ENUM ('running', 'completed', 'failed', 'cancelled');

-- AlterEnum
ALTER TYPE "SemanticContextPartKind" ADD VALUE 'sql';

-- DropIndex
DROP INDEX "semantic_model_context_parts_semantic_model_id_position_key";

-- AlterTable
ALTER TABLE "semantic_model_context_parts" ADD COLUMN     "bytes" INTEGER,
ADD COLUMN     "chars" INTEGER,
ADD COLUMN     "file_name" TEXT,
ADD COLUMN     "mime" VARCHAR(100),
ADD COLUMN     "page_starts" JSONB,
ADD COLUMN     "pages" INTEGER,
ADD COLUMN     "pages_without_text" INTEGER,
ADD COLUMN     "read_code" VARCHAR(40),
ADD COLUMN     "read_status" "SemanticContextReadStatus",
ADD COLUMN     "sha256" VARCHAR(64),
ADD COLUMN     "staged_at" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "semantic_model_context_file_jobs" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID,
    "part_id" UUID,
    "staged" BOOLEAN NOT NULL DEFAULT false,
    "user_id" UUID NOT NULL,
    "status" "SemanticModelContextFileJobStatus" NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "error_code" VARCHAR(40),
    "cancel_requested_at" TIMESTAMPTZ,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_context_file_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_context_file_jobs_semantic_model_id_user_id__idx" ON "semantic_model_context_file_jobs"("semantic_model_id", "user_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "semantic_model_context_file_jobs_user_id_status_idx" ON "semantic_model_context_file_jobs"("user_id", "status");

-- CreateIndex
CREATE INDEX "semantic_model_context_file_jobs_status_heartbeat_at_idx" ON "semantic_model_context_file_jobs"("status", "heartbeat_at");

-- CreateIndex
CREATE INDEX "semantic_model_context_file_jobs_part_id_idx" ON "semantic_model_context_file_jobs"("part_id");

-- CreateIndex
CREATE INDEX "semantic_model_context_file_jobs_finished_at_idx" ON "semantic_model_context_file_jobs"("finished_at");

-- CreateIndex
CREATE INDEX "semantic_model_context_parts_semantic_model_id_staged_at_idx" ON "semantic_model_context_parts"("semantic_model_id", "staged_at");

-- AddForeignKey
ALTER TABLE "semantic_model_context_file_jobs" ADD CONSTRAINT "semantic_model_context_file_jobs_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_context_file_jobs" ADD CONSTRAINT "semantic_model_context_file_jobs_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "semantic_model_context_parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_context_file_jobs" ADD CONSTRAINT "semantic_model_context_file_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Added by hand: Prisma cannot declare a partial index. Positions are unique
-- among the saved parts of a model; a staged part (read, not yet saved by a
-- person) is outside the list and holds no position of it.
CREATE UNIQUE INDEX "semantic_model_context_parts_position_key"
  ON "semantic_model_context_parts"("semantic_model_id", "position")
  WHERE "staged_at" IS NULL;
