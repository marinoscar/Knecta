-- A person asked to stop the answer (#817). The API process that writes it reads this: it need not be the one that got the request.
-- AlterTable
ALTER TABLE "data_chat_messages" ADD COLUMN     "stop_requested_at" TIMESTAMPTZ;
