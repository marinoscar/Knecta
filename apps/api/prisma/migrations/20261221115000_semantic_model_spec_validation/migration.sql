-- SMQ.4 (#312): Ossie schema result of each stored semantic model.
-- Null until the model is first validated (a write, or scripts/backfill-semantic-model-extensions.mjs).
ALTER TABLE "semantic_models" ADD COLUMN "spec_version" TEXT;
ALTER TABLE "semantic_models" ADD COLUMN "spec_valid" BOOLEAN;
ALTER TABLE "semantic_models" ADD COLUMN "spec_problems" JSONB;
ALTER TABLE "semantic_models" ADD COLUMN "spec_validated_at" TIMESTAMPTZ;
