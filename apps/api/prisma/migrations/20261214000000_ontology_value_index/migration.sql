-- DA2.14 (#122): the value index — distinct values of low-cardinality text
-- columns, used to turn filter terms into the literals a column stores.

-- CreateTable
CREATE TABLE "ontology_field_values" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "dataset_name" TEXT NOT NULL,
    "field_name" TEXT NOT NULL,
    "value" VARCHAR(200) NOT NULL,
    "value_normalized" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ontology_field_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ontology_field_value_stats" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "dataset_name" TEXT NOT NULL,
    "field_name" TEXT NOT NULL,
    "distinct_count" INTEGER,
    "indexed" BOOLEAN NOT NULL DEFAULT false,
    "reason_skipped" VARCHAR(50),
    "refreshed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ontology_field_value_stats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ontology_field_values_ontology_id_dataset_name_field_name_v_key" ON "ontology_field_values"("ontology_id", "dataset_name", "field_name", "value");

-- CreateIndex
CREATE INDEX "ontology_field_values_ontology_id_value_normalized_idx" ON "ontology_field_values"("ontology_id", "value_normalized");

-- CreateIndex
CREATE UNIQUE INDEX "ontology_field_value_stats_ontology_id_dataset_name_field_n_key" ON "ontology_field_value_stats"("ontology_id", "dataset_name", "field_name");

-- AddForeignKey
ALTER TABLE "ontology_field_values" ADD CONSTRAINT "ontology_field_values_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_field_value_stats" ADD CONSTRAINT "ontology_field_value_stats_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Trigram similarity for value matching, when the server allows the extension.
-- Matching checks pg_extension at run time and skips the trigram step without it.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm is not available (%); value matching will use exact and prefix matches only', SQLERRM;
END
$$;
