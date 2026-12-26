-- Hash of the description the deterministic seed gave a concept (#1139). Null: seeded before this, or created by a person. No row is given a value.

-- AlterTable
ALTER TABLE "ontology_concepts" ADD COLUMN "seed_description_hash" TEXT;
