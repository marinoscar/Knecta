-- OD.2 (#570): Ontology Doctor check-ups, findings, acknowledgements and schedules. Additive.
-- CreateEnum
CREATE TYPE "OntologyDoctorTier" AS ENUM ('quick', 'full');

-- CreateEnum
CREATE TYPE "OntologyDoctorTrigger" AS ENUM ('manual', 'schedule', 'model_change', 'rebuild');

-- CreateEnum
CREATE TYPE "OntologyDoctorRunStatus" AS ENUM ('queued', 'running', 'completed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "OntologyDoctorVerdict" AS ENUM ('healthy', 'needs_attention', 'needs_treatment');

-- CreateTable
CREATE TABLE "ontology_doctor_runs" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "tier" "OntologyDoctorTier" NOT NULL,
    "trigger" "OntologyDoctorTrigger" NOT NULL,
    "status" "OntologyDoctorRunStatus" NOT NULL DEFAULT 'queued',
    "verdict" "OntologyDoctorVerdict",
    "counts" JSONB NOT NULL DEFAULT '{}',
    "layers" JSONB NOT NULL DEFAULT '[]',
    "progress" JSONB,
    "error_code" VARCHAR(60),
    "model_version" INTEGER,
    "model_hash" VARCHAR(100),
    "started_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ,
    "finished_at" TIMESTAMPTZ,
    "duration_ms" INTEGER,

    CONSTRAINT "ontology_doctor_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ontology_doctor_findings" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "severity" VARCHAR(20) NOT NULL,
    "layer" VARCHAR(30) NOT NULL,
    "subject" JSONB NOT NULL,
    "concepts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "caused_by" VARCHAR(64),
    "affects" JSONB NOT NULL,
    "evidence" JSONB NOT NULL,
    "treatment" JSONB NOT NULL,
    "first_seen_at" TIMESTAMPTZ NOT NULL,
    "carried_from_run_id" UUID,
    "carried_from_checked_at" TIMESTAMPTZ,

    CONSTRAINT "ontology_doctor_findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ontology_doctor_acknowledgements" (
    "id" UUID NOT NULL,
    "ontology_id" UUID NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "snoozed_until" TIMESTAMPTZ NOT NULL,
    "acknowledged_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ontology_doctor_acknowledgements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ontology_doctor_schedules" (
    "ontology_id" UUID NOT NULL,
    "quick_enabled" BOOLEAN NOT NULL DEFAULT true,
    "full_enabled" BOOLEAN NOT NULL DEFAULT false,
    "on_change_enabled" BOOLEAN NOT NULL DEFAULT true,
    "email_enabled" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" UUID,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ontology_doctor_schedules_pkey" PRIMARY KEY ("ontology_id")
);

-- CreateIndex
CREATE INDEX "ontology_doctor_runs_ontology_id_created_at_idx" ON "ontology_doctor_runs"("ontology_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ontology_doctor_findings_run_id_severity_idx" ON "ontology_doctor_findings"("run_id", "severity");

-- CreateIndex
CREATE INDEX "ontology_doctor_findings_ontology_id_fingerprint_idx" ON "ontology_doctor_findings"("ontology_id", "fingerprint");

-- CreateIndex
CREATE INDEX "ontology_doctor_findings_carried_from_run_id_idx" ON "ontology_doctor_findings"("carried_from_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "ontology_doctor_acknowledgements_ontology_id_fingerprint_key" ON "ontology_doctor_acknowledgements"("ontology_id", "fingerprint");

-- AddForeignKey
ALTER TABLE "ontology_doctor_runs" ADD CONSTRAINT "ontology_doctor_runs_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_runs" ADD CONSTRAINT "ontology_doctor_runs_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_findings" ADD CONSTRAINT "ontology_doctor_findings_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ontology_doctor_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_findings" ADD CONSTRAINT "ontology_doctor_findings_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_findings" ADD CONSTRAINT "ontology_doctor_findings_carried_from_run_id_fkey" FOREIGN KEY ("carried_from_run_id") REFERENCES "ontology_doctor_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_acknowledgements" ADD CONSTRAINT "ontology_doctor_acknowledgements_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_acknowledgements" ADD CONSTRAINT "ontology_doctor_acknowledgements_acknowledged_by_user_id_fkey" FOREIGN KEY ("acknowledged_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_schedules" ADD CONSTRAINT "ontology_doctor_schedules_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ontology_doctor_schedules" ADD CONSTRAINT "ontology_doctor_schedules_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One live (queued or running) run per ontology. Added by hand: Prisma cannot
-- declare a partial index (see the comment on OntologyDoctorRun in schema.prisma).
CREATE UNIQUE INDEX "ontology_doctor_runs_one_live" ON "ontology_doctor_runs"("ontology_id") WHERE "status" IN ('queued', 'running');
