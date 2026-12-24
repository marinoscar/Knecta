-- AlterTable
ALTER TABLE "ontology_builds" ADD COLUMN     "claim_token" UUID,
ADD COLUMN     "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
