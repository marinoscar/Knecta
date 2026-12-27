-- BF.1: an ontology can exist without a semantic model ("Business only").
-- Only relaxes the constraint: no row is written, and the foreign key stays ON DELETE RESTRICT.
-- An earlier build does not know a null model: connect or delete these ontologies before rolling back.
ALTER TABLE "ontologies" ALTER COLUMN "semantic_model_id" DROP NOT NULL;
