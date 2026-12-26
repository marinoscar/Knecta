-- Change history (CH.2, #1163; docs/specs/CHANGE-HISTORY.md): who changed a
-- semantic model or the business layer of an ontology, when, and what each
-- element was before and after. Additive only: four new tables and one new
-- nullable column. No existing row is read or changed; the history of a model
-- or a layer starts at its first write or read after this migration.

-- AlterTable
ALTER TABLE "ontologies" ADD COLUMN     "source_model_version" INTEGER;

-- CreateTable
CREATE TABLE "change_versions" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID,
    "ontology_id" UUID,
    "version" INTEGER NOT NULL,
    "action" VARCHAR(40) NOT NULL,
    "actor_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "item_count" INTEGER NOT NULL DEFAULT 0,
    "state_hash" VARCHAR(80) NOT NULL,
    "list_order" JSONB,
    "restored_from_version" INTEGER,
    "reason" VARCHAR(500),
    "file_name" VARCHAR(200),
    "run_id" UUID,
    "untracked_before" BOOLEAN NOT NULL DEFAULT false,
    "detail_omitted" BOOLEAN NOT NULL DEFAULT false,
    "before_import" BOOLEAN NOT NULL DEFAULT false,
    "before_restore" BOOLEAN NOT NULL DEFAULT false,
    "built_ontology" BOOLEAN NOT NULL DEFAULT false,
    "pin_name" VARCHAR(120),
    "pinned_by_user_id" UUID,
    "pinned_at" TIMESTAMPTZ,
    "blob_hashes" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "change_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_items" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "lineage_id" UUID NOT NULL,
    "parent_lineage_id" UUID,
    "element_id" UUID,
    "key" VARCHAR(500) NOT NULL,
    "previous_key" VARCHAR(500),
    "change" VARCHAR(10) NOT NULL,
    "fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "before" JSONB,
    "after" JSONB,

    CONSTRAINT "change_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_snapshots" (
    "version_id" UUID NOT NULL,
    "data" BYTEA NOT NULL,
    "raw_bytes" INTEGER NOT NULL,

    CONSTRAINT "change_snapshots_pkey" PRIMARY KEY ("version_id")
);

-- CreateTable
CREATE TABLE "change_blobs" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "change_blobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "change_versions_semantic_model_id_created_at_idx" ON "change_versions"("semantic_model_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "change_versions_ontology_id_created_at_idx" ON "change_versions"("ontology_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "change_versions_actor_user_id_idx" ON "change_versions"("actor_user_id");

-- CreateIndex
CREATE INDEX "change_versions_pinned_by_user_id_idx" ON "change_versions"("pinned_by_user_id");

-- CreateIndex
CREATE INDEX "change_versions_created_at_idx" ON "change_versions"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "change_versions_semantic_model_id_version_key" ON "change_versions"("semantic_model_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "change_versions_ontology_id_version_key" ON "change_versions"("ontology_id", "version");

-- CreateIndex
CREATE INDEX "change_items_version_id_kind_idx" ON "change_items"("version_id", "kind");

-- CreateIndex
CREATE INDEX "change_items_lineage_id_idx" ON "change_items"("lineage_id");

-- CreateIndex
CREATE INDEX "change_items_key_idx" ON "change_items"("key");

-- CreateIndex
CREATE UNIQUE INDEX "change_blobs_semantic_model_id_sha256_key" ON "change_blobs"("semantic_model_id", "sha256");

-- AddForeignKey
ALTER TABLE "change_versions" ADD CONSTRAINT "change_versions_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_versions" ADD CONSTRAINT "change_versions_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_versions" ADD CONSTRAINT "change_versions_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_versions" ADD CONSTRAINT "change_versions_pinned_by_user_id_fkey" FOREIGN KEY ("pinned_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_items" ADD CONSTRAINT "change_items_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "change_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_snapshots" ADD CONSTRAINT "change_snapshots_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "change_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_blobs" ADD CONSTRAINT "change_blobs_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CHECK constraint (not in schema.prisma: Prisma cannot declare it), as llm_traces has:
-- a version belongs to exactly one of a semantic model and an ontology
ALTER TABLE "change_versions" ADD CONSTRAINT "change_versions_subject_check" CHECK (num_nonnulls("semantic_model_id", "ontology_id") = 1);
