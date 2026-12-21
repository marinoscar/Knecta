-- Business layer of the ontology (epic #202, BO.3): concepts, relationships and
-- mappings shaped after the Apache Ossie 0.3.0.dev0 ontology and mapping drafts.
-- Every table cascades with its ontology.

-- CreateEnum
CREATE TYPE "BusinessConceptType" AS ENUM ('entity', 'value');

-- CreateEnum
CREATE TYPE "BusinessConceptOrigin" AS ENUM ('seeded', 'user', 'import');

-- CreateEnum
CREATE TYPE "BusinessReviewStatus" AS ENUM ('draft', 'reviewed');

-- CreateEnum
CREATE TYPE "BusinessMultiplicity" AS ENUM ('many_to_one', 'one_to_one');

-- CreateTable
CREATE TABLE "ontology_business_models" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ai_context" JSONB,
    "prefixes" JSONB,
    "requires" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "annotations" JSONB,
    "spec_version" VARCHAR(20) NOT NULL DEFAULT '0.3.0.dev0',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ontology_business_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ontology_concepts" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" "BusinessConceptType" NOT NULL,
    "description" TEXT,
    "extends" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "identify_by" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "derived_by" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requires" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "iri" TEXT,
    "annotations" JSONB,
    "domain" TEXT,
    "display_name" TEXT,
    "synonyms" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "origin" "BusinessConceptOrigin" NOT NULL DEFAULT 'user',
    "review_status" "BusinessReviewStatus" NOT NULL DEFAULT 'draft',
    "position" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ontology_concepts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ontology_concept_relationships" (
    "id" UUID NOT NULL,
    "concept_id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "roles" JSONB NOT NULL DEFAULT '[]',
    "multiplicity" "BusinessMultiplicity",
    "verbalizes" TEXT[],
    "derived_by" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requires" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "iri" TEXT,
    "annotations" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ontology_concept_relationships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ontology_concept_mappings" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "concept_id" UUID NOT NULL,
    "object_mappings" JSONB NOT NULL DEFAULT '[]',
    "link_mappings" JSONB NOT NULL DEFAULT '[]',
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ontology_concept_mappings_pkey" PRIMARY KEY ("id")
);

-- A relationship needs at least one verbalization (Ossie: verbalizes is required)
ALTER TABLE "ontology_concept_relationships" ADD CONSTRAINT "ontology_concept_relationships_verbalizes_check" CHECK (cardinality("verbalizes") >= 1);

-- CreateIndex
CREATE UNIQUE INDEX "ontology_business_models_ontology_id_key" ON "ontology_business_models"("ontology_id");

-- CreateIndex
CREATE INDEX "ontology_concepts_ontology_id_domain_idx" ON "ontology_concepts"("ontology_id", "domain");

-- CreateIndex
CREATE INDEX "ontology_concepts_ontology_id_type_idx" ON "ontology_concepts"("ontology_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "ontology_concepts_ontology_id_name_key" ON "ontology_concepts"("ontology_id", "name");

-- CreateIndex
CREATE INDEX "ontology_concept_relationships_ontology_id_idx" ON "ontology_concept_relationships"("ontology_id");

-- CreateIndex
CREATE UNIQUE INDEX "ontology_concept_relationships_concept_id_name_key" ON "ontology_concept_relationships"("concept_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ontology_concept_mappings_concept_id_key" ON "ontology_concept_mappings"("concept_id");

-- CreateIndex
CREATE INDEX "ontology_concept_mappings_ontology_id_idx" ON "ontology_concept_mappings"("ontology_id");

-- AddForeignKey
ALTER TABLE "ontology_business_models" ADD CONSTRAINT "ontology_business_models_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_business_models" ADD CONSTRAINT "ontology_business_models_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_business_models" ADD CONSTRAINT "ontology_business_models_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concepts" ADD CONSTRAINT "ontology_concepts_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concepts" ADD CONSTRAINT "ontology_concepts_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concepts" ADD CONSTRAINT "ontology_concepts_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_relationships" ADD CONSTRAINT "ontology_concept_relationships_concept_id_fkey" FOREIGN KEY ("concept_id") REFERENCES "ontology_concepts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_relationships" ADD CONSTRAINT "ontology_concept_relationships_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_relationships" ADD CONSTRAINT "ontology_concept_relationships_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_relationships" ADD CONSTRAINT "ontology_concept_relationships_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_mappings" ADD CONSTRAINT "ontology_concept_mappings_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_mappings" ADD CONSTRAINT "ontology_concept_mappings_concept_id_fkey" FOREIGN KEY ("concept_id") REFERENCES "ontology_concepts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_mappings" ADD CONSTRAINT "ontology_concept_mappings_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_concept_mappings" ADD CONSTRAINT "ontology_concept_mappings_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
