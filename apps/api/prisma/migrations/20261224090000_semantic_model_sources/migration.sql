-- Model sources (#638): a semantic model reads a list of sources instead of one
-- (connection, database) pair. Only adds, then backfills. The legacy pair stays,
-- nullable, kept filled with the first source for one release.

-- AlterTable
ALTER TABLE "semantic_model_runs" ADD COLUMN     "selection" JSONB,
ALTER COLUMN "connection_id" DROP NOT NULL,
ALTER COLUMN "database_name" DROP NOT NULL;

-- AlterTable
ALTER TABLE "semantic_models" ALTER COLUMN "connection_id" DROP NOT NULL,
ALTER COLUMN "database_name" DROP NOT NULL;

-- CreateTable
CREATE TABLE "semantic_model_sources" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "database_name" TEXT,
    "key" VARCHAR(40) NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "semantic_model_sources_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_sources_connection_id_idx" ON "semantic_model_sources"("connection_id");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_model_sources_semantic_model_id_connection_id_data_key" ON "semantic_model_sources"("semantic_model_id", "connection_id", "database_name");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_model_sources_semantic_model_id_key_key" ON "semantic_model_sources"("semantic_model_id", "key");

-- Added by hand (Prisma cannot express a partial index): nulls are distinct in the
-- unique index above, so one source per connection with no database.
CREATE UNIQUE INDEX "semantic_model_sources_model_connection_no_database_key"
  ON "semantic_model_sources"("semantic_model_id", "connection_id")
  WHERE "database_name" IS NULL;

-- AddForeignKey
ALTER TABLE "semantic_model_sources" ADD CONSTRAINT "semantic_model_sources_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_sources" ADD CONSTRAINT "semantic_model_sources_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill: one source per existing model from its pair. The key is the slug of the
-- connection name: decompose (NFD), drop combining marks, lower case, every run of
-- other characters becomes one '-', no '-' at either end, at most 40, and 'source'
-- when nothing is left. A model has one source here, so keys cannot collide.
INSERT INTO "semantic_model_sources"
  ("id", "semantic_model_id", "connection_id", "database_name", "key", "position", "created_at", "updated_at")
SELECT
  gen_random_uuid(),
  m."id",
  m."connection_id",
  NULLIF(m."database_name", ''),
  COALESCE(
    NULLIF(
      rtrim(
        left(
          btrim(
            regexp_replace(
              lower(regexp_replace(normalize(c."name", NFD), '[\u0300-\u036f]', '', 'g')),
              '[^a-z0-9]+', '-', 'g'
            ),
            '-'
          ),
          40
        ),
        '-'
      ),
      ''
    ),
    'source'
  ),
  0,
  m."created_at",
  CURRENT_TIMESTAMP
FROM "semantic_models" m
JOIN "data_connections" c ON c."id" = m."connection_id";
