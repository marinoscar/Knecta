-- The process that runs a check-up holds its row by a token and a sign of life; a person's request to stop it is read by that process (#824).
-- No new index: the sweep reads only live runs, which the partial unique index "ontology_doctor_runs_one_live" holds.
-- AlterTable
ALTER TABLE "ontology_doctor_runs" ADD COLUMN     "claim_token" UUID,
ADD COLUMN     "heartbeat_at" TIMESTAMPTZ,
ADD COLUMN     "cancel_requested_at" TIMESTAMPTZ;
