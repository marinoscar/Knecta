-- Who can use a model (#1392, epic #1373): a grant can be on a model of an LLM provider. Additive: the previous version neither reads nor writes such a grant.

-- AlterTable
ALTER TABLE "access_grants" ADD COLUMN     "llm_model_id" UUID;

-- CreateIndex
CREATE INDEX "access_grants_llm_model_id_idx" ON "access_grants"("llm_model_id");

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_llm_model_id_fkey" FOREIGN KEY ("llm_model_id") REFERENCES "llm_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Not in schema.prisma: Prisma cannot declare a CHECK or a partial index

-- A grant is on exactly one item. A later item column is added to this list.
ALTER TABLE "access_grants" DROP CONSTRAINT "access_grants_one_item_check";
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_one_item_check"
    CHECK (num_nonnulls("connection_id", "semantic_model_id", "ontology_id", "llm_model_id") = 1);
-- A model is only used; administrators manage it
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_llm_model_level_check"
    CHECK ("llm_model_id" IS NULL OR "level" = 'use');

-- One grant per item and subject
CREATE UNIQUE INDEX "access_grants_llm_model_everyone_key" ON "access_grants"("llm_model_id") WHERE "subject" = 'everyone' AND "llm_model_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_llm_model_user_key" ON "access_grants"("llm_model_id", "user_id") WHERE "subject" = 'user' AND "llm_model_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_llm_model_group_key" ON "access_grants"("llm_model_id", "group_id") WHERE "subject" = 'group' AND "llm_model_id" IS NOT NULL;

-- Upgrade: everyone could choose every provider, so everyone keeps the model each one gets. The start-up step of the API makes those
-- models and grants them. Here only the models it made already, in a database that had `llm_models` before this migration (development):
-- it acts for nobody, so they have no creator and no audit entry. A model a person made has one of the two, also after that person was deleted.
INSERT INTO "access_grants" ("id", "subject", "llm_model_id", "level", "updated_at")
SELECT gen_random_uuid(), 'everyone', m."id", 'use', CURRENT_TIMESTAMP
FROM "llm_models" m
WHERE m."created_by_user_id" IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM "audit_events" a
      WHERE a."target_type" = 'llm_model' AND a."target_id" = m."id"::text AND a."action" = 'llm_model.created'
  );
