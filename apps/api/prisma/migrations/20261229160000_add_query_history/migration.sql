-- AlterTable
ALTER TABLE "semantic_model_drafts" ADD COLUMN     "query_history" JSONB;

-- AlterTable
ALTER TABLE "semantic_model_runs" ADD COLUMN     "query_history" JSONB;

-- CreateTable
CREATE TABLE "connection_query_history" (
    "connection_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "days" INTEGER NOT NULL DEFAULT 90,
    "exclude_logins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "changed_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connection_query_history_pkey" PRIMARY KEY ("connection_id")
);

-- CreateTable
CREATE TABLE "semantic_model_history_watermarks" (
    "semantic_model_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "read_until" TIMESTAMPTZ NOT NULL,
    "settings_at" TIMESTAMPTZ NOT NULL,
    "window_days" INTEGER NOT NULL,
    "tables" TEXT[],
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_history_watermarks_pkey" PRIMARY KEY ("semantic_model_id","connection_id")
);

-- CreateIndex
CREATE INDEX "semantic_model_history_watermarks_connection_id_idx" ON "semantic_model_history_watermarks"("connection_id");

-- AddForeignKey
ALTER TABLE "connection_query_history" ADD CONSTRAINT "connection_query_history_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connection_query_history" ADD CONSTRAINT "connection_query_history_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_history_watermarks" ADD CONSTRAINT "semantic_model_history_watermarks_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_history_watermarks" ADD CONSTRAINT "semantic_model_history_watermarks_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

