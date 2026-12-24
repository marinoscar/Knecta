-- A semantic model that has ontologies is not deleted (#746): no path may cascade
-- from a model to its ontologies.

-- DropForeignKey
ALTER TABLE "ontologies" DROP CONSTRAINT "ontologies_semantic_model_id_fkey";

-- AddForeignKey
ALTER TABLE "ontologies" ADD CONSTRAINT "ontologies_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
