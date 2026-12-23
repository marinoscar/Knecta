-- DIAG2.3 (#545): one review per assistant message, shared by all reviewers. Additive.
-- No partial index for keep_traces: the unique index on message_id serves the retention anti-join.
-- CreateEnum
CREATE TYPE "AnswerReviewCause" AS ENUM ('wrong_dataset', 'missing_concept', 'wrong_concept_mapping', 'missing_join', 'wrong_join', 'wrong_metric', 'wrong_filter_or_date', 'wrong_sql', 'wrong_explanation', 'should_have_refused', 'should_have_asked', 'data_problem', 'other');

-- CreateEnum
CREATE TYPE "AnswerReviewOutcome" AS ENUM ('answer', 'clarification', 'cannot_answer');

-- CreateTable
CREATE TABLE "data_agent_answer_reviews" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "chat_id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "root_cause" "AnswerReviewCause" NOT NULL,
    "expected_outcome" "AnswerReviewOutcome",
    "expected_datasets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expected_concepts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "corrected_sql" TEXT,
    "corrected_sql_checked_at" TIMESTAMPTZ,
    "note" VARCHAR(2000),
    "keep_traces" BOOLEAN NOT NULL DEFAULT false,
    "keep_traces_set_by" UUID,
    "keep_traces_set_at" TIMESTAMPTZ,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "data_agent_answer_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "data_agent_answer_reviews_message_id_key" ON "data_agent_answer_reviews"("message_id");

-- CreateIndex
CREATE INDEX "data_agent_answer_reviews_ontology_id_root_cause_idx" ON "data_agent_answer_reviews"("ontology_id", "root_cause");

-- CreateIndex
CREATE INDEX "data_agent_answer_reviews_chat_id_idx" ON "data_agent_answer_reviews"("chat_id");

-- AddForeignKey
ALTER TABLE "data_agent_answer_reviews" ADD CONSTRAINT "data_agent_answer_reviews_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "data_chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_reviews" ADD CONSTRAINT "data_agent_answer_reviews_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "data_chats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_reviews" ADD CONSTRAINT "data_agent_answer_reviews_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_reviews" ADD CONSTRAINT "data_agent_answer_reviews_keep_traces_set_by_fkey" FOREIGN KEY ("keep_traces_set_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_reviews" ADD CONSTRAINT "data_agent_answer_reviews_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_agent_answer_reviews" ADD CONSTRAINT "data_agent_answer_reviews_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

