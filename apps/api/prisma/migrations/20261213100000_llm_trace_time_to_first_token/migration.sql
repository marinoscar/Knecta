-- DA2.10: time to first token for streamed LLM calls (null for non-streamed calls)
ALTER TABLE "llm_traces" ADD COLUMN "time_to_first_token_ms" INTEGER;
