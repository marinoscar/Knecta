-- AI usage ledger (#989): one row per model call, with token counts and no content.

-- CreateTable
CREATE TABLE "ai_usage_events" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usage_date" DATE NOT NULL,
    "user_id" UUID,
    "feature" VARCHAR(40) NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "cached_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "reasoning_tokens" INTEGER NOT NULL DEFAULT 0,
    "embedding_tokens" INTEGER NOT NULL DEFAULT 0,
    "total_tokens" INTEGER NOT NULL,
    "counts_toward_cap" BOOLEAN NOT NULL,
    "estimated" BOOLEAN NOT NULL DEFAULT false,
    "source_type" VARCHAR(40),
    "source_id" UUID,

    CONSTRAINT "ai_usage_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_usage_events_user_id_usage_date_idx" ON "ai_usage_events"("user_id", "usage_date");

-- CreateIndex
CREATE INDEX "ai_usage_events_usage_date_idx" ON "ai_usage_events"("usage_date");

-- CreateIndex
CREATE INDEX "ai_usage_events_occurred_at_idx" ON "ai_usage_events"("occurred_at");

-- AddForeignKey
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CHECK constraints (not in schema.prisma: Prisma cannot declare them)
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_tokens_not_negative" CHECK (
    "input_tokens" >= 0 AND "cached_input_tokens" >= 0 AND "output_tokens" >= 0
    AND "reasoning_tokens" >= 0 AND "embedding_tokens" >= 0 AND "total_tokens" >= 0
);
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_total_is_sum" CHECK (
    "total_tokens" = "input_tokens" + "cached_input_tokens" + "output_tokens" + "reasoning_tokens" + "embedding_tokens"
);
