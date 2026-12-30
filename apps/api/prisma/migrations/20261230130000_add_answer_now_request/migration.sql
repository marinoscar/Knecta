-- The owner asked for the report of a Deep research answer now (#1422). The API process that writes it reads this: it need not be the one that got the request.
ALTER TABLE "data_chat_messages" ADD COLUMN "answer_now_requested_at" TIMESTAMPTZ;
