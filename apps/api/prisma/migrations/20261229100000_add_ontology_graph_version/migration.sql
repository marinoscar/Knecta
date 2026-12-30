-- SRV.1 (#1404): what a server compares its in-memory copy of an ontology's graph with.
-- Additive only: the previous version runs beside this one during an update and ignores the column.

-- AlterTable
ALTER TABLE "ontologies" ADD COLUMN "graph_version" INTEGER NOT NULL DEFAULT 0;
