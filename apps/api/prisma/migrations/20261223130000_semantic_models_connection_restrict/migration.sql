-- A connection used by a semantic model or a generation run can no longer be
-- deleted (was ON DELETE CASCADE). ON UPDATE CASCADE is unchanged. (#637)

-- DropForeignKey
ALTER TABLE "semantic_models" DROP CONSTRAINT "semantic_models_connection_id_fkey";

-- DropForeignKey
ALTER TABLE "semantic_model_runs" DROP CONSTRAINT "semantic_model_runs_connection_id_fkey";

-- AddForeignKey
ALTER TABLE "semantic_models" ADD CONSTRAINT "semantic_models_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_runs" ADD CONSTRAINT "semantic_model_runs_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
