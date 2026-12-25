-- The latest background operation on a suite install and on its generated variant (#829)
-- CreateTable
CREATE TABLE "benchmark_suite_jobs" (
    "id" UUID NOT NULL,
    "install_id" UUID NOT NULL,
    "slot" VARCHAR(20) NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "error_code" VARCHAR(50),
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,

    CONSTRAINT "benchmark_suite_jobs_pkey" PRIMARY KEY ("id")
);

-- Component checks: the steps, who started them, and the claim of the process that runs them
-- AlterTable
ALTER TABLE "benchmark_check_runs" ADD COLUMN     "claim_token" UUID,
ADD COLUMN     "error_code" VARCHAR(50),
ADD COLUMN     "heartbeat_at" TIMESTAMPTZ,
ADD COLUMN     "started_by_user_id" UUID,
ADD COLUMN     "steps" JSONB,
ADD COLUMN     "updated_at" TIMESTAMPTZ;

-- CreateIndex
CREATE UNIQUE INDEX "benchmark_suite_jobs_install_id_slot_key" ON "benchmark_suite_jobs"("install_id", "slot");

-- CreateIndex
CREATE INDEX "benchmark_suite_jobs_status_idx" ON "benchmark_suite_jobs"("status");

-- AddForeignKey
ALTER TABLE "benchmark_suite_jobs" ADD CONSTRAINT "benchmark_suite_jobs_install_id_fkey" FOREIGN KEY ("install_id") REFERENCES "benchmark_suite_installs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_suite_jobs" ADD CONSTRAINT "benchmark_suite_jobs_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_check_runs" ADD CONSTRAINT "benchmark_check_runs_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
