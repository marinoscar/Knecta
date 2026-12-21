-- BM.2 (#239): "Available in the Data Agent" switch.
-- Existing ontologies stay available (default true).
ALTER TABLE "ontologies" ADD COLUMN "data_agent_enabled" BOOLEAN NOT NULL DEFAULT true;
