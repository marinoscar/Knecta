-- AlterTable
ALTER TABLE "semantic_model_runs" ADD COLUMN     "claim_token" UUID,
ADD COLUMN     "heartbeat_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "data_import_runs" ADD COLUMN     "claim_token" UUID,
ADD COLUMN     "heartbeat_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "data_chat_messages" ADD COLUMN     "heartbeat_at" TIMESTAMPTZ;

-- The sweep of interrupted answers (#819) reads only live rows of a large table.
-- The run tables need no new index: their "status" index serves the sweep.
CREATE INDEX "data_chat_messages_live" ON "data_chat_messages"("heartbeat_at") WHERE "status" = 'generating';
