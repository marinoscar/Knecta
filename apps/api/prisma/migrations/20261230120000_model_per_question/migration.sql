-- A model for each question (#1393, epic #1373). Additive: the previous version neither reads nor writes these columns.
-- Nothing is copied here: `llm_provider` and `defaultProvider` are read as models when a question is asked (`ModelChoiceService`).

-- AlterTable
ALTER TABLE "user_settings" ADD COLUMN     "default_model_id" UUID,
ADD COLUMN     "default_model_name" VARCHAR(100);

-- AlterTable
ALTER TABLE "data_chats" ADD COLUMN     "last_model_name" VARCHAR(100),
ADD COLUMN     "llm_model_id" UUID;

-- AlterTable
ALTER TABLE "data_chat_messages" ADD COLUMN     "model_choice" JSONB;

-- CreateIndex
CREATE INDEX "user_settings_default_model_id_idx" ON "user_settings"("default_model_id");

-- CreateIndex
CREATE INDEX "data_chats_llm_model_id_idx" ON "data_chats"("llm_model_id");

-- AddForeignKey
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_default_model_id_fkey" FOREIGN KEY ("default_model_id") REFERENCES "llm_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_chats" ADD CONSTRAINT "data_chats_llm_model_id_fkey" FOREIGN KEY ("llm_model_id") REFERENCES "llm_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

