-- SMQ.3: LLM traces for semantic model generation runs.
-- A trace belongs to a Data Agent message or to a semantic model run, never both.
ALTER TABLE "llm_traces" ALTER COLUMN "message_id" DROP NOT NULL;
ALTER TABLE "llm_traces" ADD COLUMN "semantic_model_run_id" UUID;

ALTER TABLE "llm_traces"
  ADD CONSTRAINT "llm_traces_semantic_model_run_id_fkey"
  FOREIGN KEY ("semantic_model_run_id") REFERENCES "semantic_model_runs"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "llm_traces"
  ADD CONSTRAINT "llm_traces_owner_check"
  CHECK (("message_id" IS NOT NULL) <> ("semantic_model_run_id" IS NOT NULL));

CREATE INDEX "llm_traces_semantic_model_run_id_idx" ON "llm_traces"("semantic_model_run_id");
CREATE INDEX "llm_traces_semantic_model_run_id_phase_idx" ON "llm_traces"("semantic_model_run_id", "phase");
