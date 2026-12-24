-- Foreign keys to ontologies that had no index: deleting an ontology looks up the
-- rows that reference it (#747).

-- CreateIndex
CREATE INDEX "benchmark_suite_installs_ontology_id_idx" ON "benchmark_suite_installs"("ontology_id");

-- CreateIndex
CREATE INDEX "benchmark_suite_installs_generated_ontology_id_idx" ON "benchmark_suite_installs"("generated_ontology_id");
