-- SMS.2: LLM traces of suggestion calls, linked to the semantic model itself
-- (a suggestion is not part of a generation run). A trace now belongs to
-- exactly one of: a Data Agent message, a semantic model run, a semantic model.
ALTER TABLE "llm_traces" ADD COLUMN "semantic_model_id" UUID;

ALTER TABLE "llm_traces"
  ADD CONSTRAINT "llm_traces_semantic_model_id_fkey"
  FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "llm_traces" DROP CONSTRAINT "llm_traces_owner_check";
ALTER TABLE "llm_traces"
  ADD CONSTRAINT "llm_traces_owner_check"
  CHECK (num_nonnulls("message_id", "semantic_model_run_id", "semantic_model_id") = 1);

CREATE INDEX "llm_traces_semantic_model_id_idx" ON "llm_traces"("semantic_model_id");
