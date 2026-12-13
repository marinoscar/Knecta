-- DA2.9 (#117): record the reasoning effort each LLM call was sent with
ALTER TABLE "llm_traces" ADD COLUMN "reasoning_effort" VARCHAR(30);
