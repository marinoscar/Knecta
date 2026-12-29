-- Models of a provider, and several providers of one type (#1387, epic #1373). Additive, but for the unique index on llm_providers.type and provider names made unique without case.

-- Provider names become unique without case: of rows with the same name the oldest keeps it, the others get " (2)", " (3)"..., cut so that the result fits in 100 characters and never equal to another name.
DO $$
DECLARE
    provider RECORD;
    suffix TEXT;
    candidate TEXT;
    n INTEGER;
BEGIN
    FOR provider IN
        SELECT p."id", p."name"
        FROM "llm_providers" p
        WHERE EXISTS (
            SELECT 1 FROM "llm_providers" o
            WHERE lower(o."name") = lower(p."name")
              AND (o."created_at", o."id") < (p."created_at", p."id")
        )
        ORDER BY p."created_at", p."id"
    LOOP
        n := 2;
        LOOP
            suffix := ' (' || n || ')';
            candidate := left(provider."name", 100 - length(suffix)) || suffix;
            EXIT WHEN NOT EXISTS (
                SELECT 1 FROM "llm_providers" o
                WHERE o."id" <> provider."id" AND lower(o."name") = lower(candidate)
            );
            n := n + 1;
        END LOOP;
        UPDATE "llm_providers" SET "name" = candidate WHERE "id" = provider."id";
    END LOOP;
END $$;

-- DropIndex
DROP INDEX "llm_providers_type_key";

-- AlterTable
ALTER TABLE "llm_providers" ADD COLUMN     "models_upgrade_pending" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "llm_models" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "model" VARCHAR(200) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(160),
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "steps" JSONB,
    "last_tested_at" TIMESTAMPTZ,
    "last_test_result" BOOLEAN,
    "last_test_message" TEXT,
    "last_test_checks" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "llm_models_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "llm_models_provider_id_model_key" ON "llm_models"("provider_id", "model");

-- CreateIndex
CREATE INDEX "llm_providers_type_idx" ON "llm_providers"("type");

-- AddForeignKey
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "llm_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- The providers that exist now get their model from the start-up step (their configuration is encrypted, so SQL cannot read the model name)
UPDATE "llm_providers" SET "models_upgrade_pending" = true;

-- Not in schema.prisma: Prisma cannot declare a CHECK, a partial index or an expression index

-- A provider name is unique without case
CREATE UNIQUE INDEX "llm_providers_name_lower_key" ON "llm_providers"(lower("name"));

-- At most one default model
CREATE UNIQUE INDEX "llm_models_one_default" ON "llm_models"("is_default") WHERE "is_default";

-- The default model is enabled
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_default_enabled" CHECK (NOT "is_default" OR "enabled");

-- The column types hold the maximum lengths
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_model_not_empty" CHECK (char_length("model") >= 1);
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_name_not_empty" CHECK (char_length("name") >= 1);
