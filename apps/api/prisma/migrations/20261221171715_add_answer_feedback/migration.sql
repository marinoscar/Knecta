-- CreateEnum
CREATE TYPE "AnswerFeedbackRating" AS ENUM ('up', 'down');

-- CreateEnum
CREATE TYPE "AnswerFeedbackReason" AS ENUM ('wrong_number', 'wrong_data', 'misunderstood', 'incomplete', 'other');

-- CreateEnum
CREATE TYPE "AnswerFeedbackReviewStatus" AS ENUM ('none', 'open', 'resolved', 'dismissed');

-- CreateTable
CREATE TABLE "data_agent_answer_feedback" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "chat_id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "rating" "AnswerFeedbackRating" NOT NULL,
    "reason" "AnswerFeedbackReason",
    "comment" VARCHAR(1000),
    "review_requested" BOOLEAN NOT NULL DEFAULT false,
    "review_status" "AnswerFeedbackReviewStatus" NOT NULL DEFAULT 'none',
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "data_agent_answer_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "data_agent_answer_feedback_ontology_id_review_status_idx" ON "data_agent_answer_feedback"("ontology_id", "review_status");

-- CreateIndex
CREATE INDEX "data_agent_answer_feedback_ontology_id_rating_idx" ON "data_agent_answer_feedback"("ontology_id", "rating");

-- CreateIndex
CREATE INDEX "data_agent_answer_feedback_chat_id_idx" ON "data_agent_answer_feedback"("chat_id");

-- CreateIndex
CREATE INDEX "data_agent_answer_feedback_user_id_idx" ON "data_agent_answer_feedback"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "data_agent_answer_feedback_message_id_user_id_key" ON "data_agent_answer_feedback"("message_id", "user_id");

-- AddForeignKey
ALTER TABLE "data_agent_answer_feedback" ADD CONSTRAINT "data_agent_answer_feedback_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "data_chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_feedback" ADD CONSTRAINT "data_agent_answer_feedback_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "data_chats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_feedback" ADD CONSTRAINT "data_agent_answer_feedback_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_feedback" ADD CONSTRAINT "data_agent_answer_feedback_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_feedback" ADD CONSTRAINT "data_agent_answer_feedback_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
