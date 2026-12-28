-- Excel export, check and import as background jobs (#1260, epic #1257): one row per job, its file and report apart. Deleted 24 hours after it ended.

-- CreateEnum
CREATE TYPE "ExcelJobKind" AS ENUM ('export', 'check', 'import');

-- CreateEnum
CREATE TYPE "ExcelJobStatus" AS ENUM ('running', 'completed', 'failed', 'cancelled');

-- CreateTable
CREATE TABLE "excel_jobs" (
    "id" UUID NOT NULL,
    "kind" "ExcelJobKind" NOT NULL,
    "status" "ExcelJobStatus" NOT NULL DEFAULT 'running',
    "semantic_model_id" UUID,
    "ontology_id" UUID,
    "new_model_name" VARCHAR(200),
    "user_id" UUID NOT NULL,
    "check_job_id" UUID,
    "mode" VARCHAR(10),
    "subject_version" INTEGER,
    "file_version" INTEGER,
    "steps" JSONB NOT NULL,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "error_code" VARCHAR(60),
    "cancel_requested_at" TIMESTAMPTZ,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excel_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excel_job_contents" (
    "job_id" UUID NOT NULL,
    "file" BYTEA,
    "file_name" VARCHAR(200),
    "report" JSONB,

    CONSTRAINT "excel_job_contents_pkey" PRIMARY KEY ("job_id")
);

-- CreateIndex
CREATE INDEX "excel_jobs_semantic_model_id_user_id_started_at_idx" ON "excel_jobs"("semantic_model_id", "user_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "excel_jobs_ontology_id_user_id_started_at_idx" ON "excel_jobs"("ontology_id", "user_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "excel_jobs_user_id_started_at_idx" ON "excel_jobs"("user_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "excel_jobs_finished_at_idx" ON "excel_jobs"("finished_at");

-- AddForeignKey
ALTER TABLE "excel_jobs" ADD CONSTRAINT "excel_jobs_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excel_jobs" ADD CONSTRAINT "excel_jobs_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excel_jobs" ADD CONSTRAINT "excel_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excel_jobs" ADD CONSTRAINT "excel_jobs_check_job_id_fkey" FOREIGN KEY ("check_job_id") REFERENCES "excel_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excel_job_contents" ADD CONSTRAINT "excel_job_contents_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "excel_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Not in schema.prisma: Prisma cannot declare a CHECK or a partial index

-- A job works on exactly one thing
ALTER TABLE "excel_jobs" ADD CONSTRAINT "excel_jobs_one_subject" CHECK (num_nonnulls("semantic_model_id", "ontology_id", "new_model_name") = 1);

-- One running job per person and subject
CREATE UNIQUE INDEX "excel_jobs_one_live_model" ON "excel_jobs"("semantic_model_id", "user_id") WHERE "status" = 'running' AND "semantic_model_id" IS NOT NULL;
CREATE UNIQUE INDEX "excel_jobs_one_live_ontology" ON "excel_jobs"("ontology_id", "user_id") WHERE "status" = 'running' AND "ontology_id" IS NOT NULL;
CREATE UNIQUE INDEX "excel_jobs_one_live_new" ON "excel_jobs"("user_id") WHERE "status" = 'running' AND "new_model_name" IS NOT NULL;
