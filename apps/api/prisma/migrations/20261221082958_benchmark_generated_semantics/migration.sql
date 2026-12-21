-- AlterTable
ALTER TABLE "benchmark_suite_installs" ADD COLUMN     "generated_at" TIMESTAMPTZ,
ADD COLUMN     "generated_cache_key" VARCHAR(100),
ADD COLUMN     "generated_error_message" TEXT,
ADD COLUMN     "generated_ontology_id" UUID,
ADD COLUMN     "generated_run_id" UUID,
ADD COLUMN     "generated_score" JSONB,
ADD COLUMN     "generated_semantic_model_id" UUID,
ADD COLUMN     "generated_settings" JSONB,
ADD COLUMN     "generated_status" VARCHAR(20) NOT NULL DEFAULT 'none';

-- AlterTable
ALTER TABLE "semantic_model_runs" ADD COLUMN     "completion_tokens" INTEGER,
ADD COLUMN     "llm_calls" INTEGER,
ADD COLUMN     "llm_model" VARCHAR(200),
ADD COLUMN     "llm_provider" VARCHAR(50),
ADD COLUMN     "prompt_tokens" INTEGER,
ADD COLUMN     "total_tokens" INTEGER;

-- AddForeignKey
ALTER TABLE "benchmark_suite_installs" ADD CONSTRAINT "benchmark_suite_installs_generated_semantic_model_id_fkey" FOREIGN KEY ("generated_semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_suite_installs" ADD CONSTRAINT "benchmark_suite_installs_generated_ontology_id_fkey" FOREIGN KEY ("generated_ontology_id") REFERENCES "ontologies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_suite_installs" ADD CONSTRAINT "benchmark_suite_installs_generated_run_id_fkey" FOREIGN KEY ("generated_run_id") REFERENCES "semantic_model_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
