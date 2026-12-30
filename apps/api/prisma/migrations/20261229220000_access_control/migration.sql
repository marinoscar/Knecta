-- Access control, tables and upgrade (#1375, epic #1372, docs/specs/ACCESS-CONTROL.md): user groups, grants on connections, semantic models and ontologies, and their owner.

-- CreateEnum
CREATE TYPE "AccessSubject" AS ENUM ('everyone', 'user', 'group');

-- CreateEnum
CREATE TYPE "AccessGrantLevel" AS ENUM ('use', 'edit');

-- AlterTable
ALTER TABLE "data_connections" ADD COLUMN     "owner_user_id" UUID;

-- AlterTable
ALTER TABLE "ontologies" ADD COLUMN     "owner_user_id" UUID;

-- AlterTable
ALTER TABLE "semantic_models" ADD COLUMN     "owner_user_id" UUID;

-- CreateTable
CREATE TABLE "user_groups" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(300),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "user_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_group_members" (
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "added_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_group_members_pkey" PRIMARY KEY ("group_id","user_id")
);

-- CreateTable
CREATE TABLE "access_grants" (
    "id" UUID NOT NULL,
    "subject" "AccessSubject" NOT NULL,
    "user_id" UUID,
    "group_id" UUID,
    "connection_id" UUID,
    "semantic_model_id" UUID,
    "ontology_id" UUID,
    "level" "AccessGrantLevel" NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_group_members_user_id_idx" ON "user_group_members"("user_id");

-- CreateIndex
CREATE INDEX "access_grants_user_id_idx" ON "access_grants"("user_id");

-- CreateIndex
CREATE INDEX "access_grants_group_id_idx" ON "access_grants"("group_id");

-- CreateIndex
CREATE INDEX "access_grants_connection_id_idx" ON "access_grants"("connection_id");

-- CreateIndex
CREATE INDEX "access_grants_semantic_model_id_idx" ON "access_grants"("semantic_model_id");

-- CreateIndex
CREATE INDEX "access_grants_ontology_id_idx" ON "access_grants"("ontology_id");

-- CreateIndex
CREATE INDEX "data_connections_owner_user_id_idx" ON "data_connections"("owner_user_id");

-- CreateIndex
CREATE INDEX "ontologies_owner_user_id_idx" ON "ontologies"("owner_user_id");

-- CreateIndex
CREATE INDEX "semantic_models_owner_user_id_idx" ON "semantic_models"("owner_user_id");

-- AddForeignKey
ALTER TABLE "data_connections" ADD CONSTRAINT "data_connections_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_models" ADD CONSTRAINT "semantic_models_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontologies" ADD CONSTRAINT "ontologies_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_groups" ADD CONSTRAINT "user_groups_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_group_members" ADD CONSTRAINT "user_group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "user_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_group_members" ADD CONSTRAINT "user_group_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_group_members" ADD CONSTRAINT "user_group_members_added_by_user_id_fkey" FOREIGN KEY ("added_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "user_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Not in schema.prisma: Prisma cannot declare a CHECK, an expression index or a partial index

-- A group name is 1 to 80 characters, unique without case
ALTER TABLE "user_groups" ADD CONSTRAINT "user_groups_name_check" CHECK (char_length("name") >= 1);
CREATE UNIQUE INDEX "user_groups_name_lower_key" ON "user_groups"(lower("name"));

-- A grant is on exactly one item. A later item column is added to this list.
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_one_item_check"
    CHECK (num_nonnulls("connection_id", "semantic_model_id", "ontology_id") = 1);
-- A user only for `user`, a group only for `group`
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_subject_check"
    CHECK (("subject" = 'user') = ("user_id" IS NOT NULL) AND ("subject" = 'group') = ("group_id" IS NOT NULL));
-- A connection is only used; editing it is its owner's
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_connection_level_check"
    CHECK ("connection_id" IS NULL OR "level" = 'use');

-- One grant per item and subject
CREATE UNIQUE INDEX "access_grants_connection_everyone_key" ON "access_grants"("connection_id") WHERE "subject" = 'everyone' AND "connection_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_connection_user_key" ON "access_grants"("connection_id", "user_id") WHERE "subject" = 'user' AND "connection_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_connection_group_key" ON "access_grants"("connection_id", "group_id") WHERE "subject" = 'group' AND "connection_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_semantic_model_everyone_key" ON "access_grants"("semantic_model_id") WHERE "subject" = 'everyone' AND "semantic_model_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_semantic_model_user_key" ON "access_grants"("semantic_model_id", "user_id") WHERE "subject" = 'user' AND "semantic_model_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_semantic_model_group_key" ON "access_grants"("semantic_model_id", "group_id") WHERE "subject" = 'group' AND "semantic_model_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_ontology_everyone_key" ON "access_grants"("ontology_id") WHERE "subject" = 'everyone' AND "ontology_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_ontology_user_key" ON "access_grants"("ontology_id", "user_id") WHERE "subject" = 'user' AND "ontology_id" IS NOT NULL;
CREATE UNIQUE INDEX "access_grants_ontology_group_key" ON "access_grants"("ontology_id", "group_id") WHERE "subject" = 'group' AND "ontology_id" IS NOT NULL;

-- Upgrade: the owner is the creator (none: administrators manage the item), and what
-- everyone could reach stays reachable. The role still decides who may edit.
UPDATE "data_connections" SET "owner_user_id" = "created_by_user_id";
UPDATE "semantic_models" SET "owner_user_id" = "created_by_user_id";
UPDATE "ontologies" SET "owner_user_id" = "created_by_user_id";

INSERT INTO "access_grants" ("id", "subject", "connection_id", "level", "updated_at")
SELECT gen_random_uuid(), 'everyone', "id", 'use', CURRENT_TIMESTAMP FROM "data_connections";
INSERT INTO "access_grants" ("id", "subject", "semantic_model_id", "level", "updated_at")
SELECT gen_random_uuid(), 'everyone', "id", 'edit', CURRENT_TIMESTAMP FROM "semantic_models";
INSERT INTO "access_grants" ("id", "subject", "ontology_id", "level", "updated_at")
SELECT gen_random_uuid(), 'everyone', "id", 'edit', CURRENT_TIMESTAMP FROM "ontologies";
