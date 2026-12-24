-- Status of an ontology that is being deleted (#747). Alone in its migration: a
-- new enum value cannot be used in the transaction that adds it.

-- AlterEnum
ALTER TYPE "OntologyStatus" ADD VALUE 'deleting';
