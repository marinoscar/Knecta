-- The sample data installed from the admin pages, with its latest background operation (#1007)
-- CreateTable
CREATE TABLE "sample_data_installs" (
    "id" UUID NOT NULL,
    "sample_key" VARCHAR(50) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'installing',
    "database_name" VARCHAR(63) NOT NULL,
    "database_owned" BOOLEAN NOT NULL DEFAULT false,
    "data_loaded_at" TIMESTAMPTZ,
    "connection_id" UUID,
    "semantic_model_id" UUID,
    "ontology_id" UUID,
    "installed_at" TIMESTAMPTZ,
    "kind" VARCHAR(20) NOT NULL,
    "job_status" VARCHAR(20) NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL,
    "error_code" VARCHAR(50),
    "started_by_user_id" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,

    CONSTRAINT "sample_data_installs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sample_data_installs_sample_key_key" ON "sample_data_installs"("sample_key");

-- CreateIndex
CREATE INDEX "sample_data_installs_status_idx" ON "sample_data_installs"("status");

-- AddForeignKey
ALTER TABLE "sample_data_installs" ADD CONSTRAINT "sample_data_installs_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "data_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_data_installs" ADD CONSTRAINT "sample_data_installs_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_data_installs" ADD CONSTRAINT "sample_data_installs_ontology_id_fkey" FOREIGN KEY ("ontology_id") REFERENCES "ontologies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_data_installs" ADD CONSTRAINT "sample_data_installs_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

