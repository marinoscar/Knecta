-- Evidence from SQL (#1346, epic #1334): claims read from views, SQL files and query history, and one row per read. No statement text and no login.

-- CreateEnum
CREATE TYPE "SemanticEvidenceClaimKind" AS ENUM ('table_use', 'join', 'filter', 'grouping', 'expression');

-- CreateEnum
CREATE TYPE "SemanticEvidenceSourceKind" AS ENUM ('view', 'sql_file', 'query_history');

-- CreateEnum
CREATE TYPE "SemanticEvidenceReadStatus" AS ENUM ('read', 'partial', 'failed', 'skipped');

-- CreateTable
CREATE TABLE "semantic_model_evidence_claims" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID,
    "run_id" UUID,
    "kind" "SemanticEvidenceClaimKind" NOT NULL,
    "subject" JSONB NOT NULL,
    "subject_hash" VARCHAR(64) NOT NULL,
    "expression" TEXT,
    "expression_hash" VARCHAR(64) NOT NULL DEFAULT '',
    "alias" TEXT,
    "filters" JSONB,
    "source_kind" "SemanticEvidenceSourceKind" NOT NULL,
    "source_ref" TEXT NOT NULL DEFAULT '',
    "source_key" TEXT,
    "statements" INTEGER NOT NULL DEFAULT 0,
    "fingerprints" INTEGER NOT NULL DEFAULT 0,
    "logins" INTEGER NOT NULL DEFAULT 0,
    "fingerprint_hashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "login_hashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "first_seen" TIMESTAMPTZ,
    "last_seen" TIMESTAMPTZ,
    "parser_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_evidence_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "semantic_model_evidence_reads" (
    "id" UUID NOT NULL,
    "semantic_model_id" UUID,
    "run_id" UUID,
    "source_kind" "SemanticEvidenceSourceKind" NOT NULL,
    "source_key" TEXT,
    "source_ref" TEXT NOT NULL DEFAULT '',
    "connection_id" UUID,
    "status" "SemanticEvidenceReadStatus" NOT NULL,
    "code" TEXT,
    "statements_read" INTEGER NOT NULL DEFAULT 0,
    "statements_parsed" INTEGER NOT NULL DEFAULT 0,
    "failed" JSONB NOT NULL DEFAULT '{}',
    "claims" JSONB NOT NULL DEFAULT '{}',
    "watermark" TIMESTAMPTZ,
    "window_days" INTEGER,
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "semantic_model_evidence_reads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "semantic_model_evidence_claims_run_id_idx" ON "semantic_model_evidence_claims"("run_id");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_model_evidence_claims_model_claim_key" ON "semantic_model_evidence_claims"("semantic_model_id", "kind", "subject_hash", "expression_hash", "source_kind", "source_ref");

-- CreateIndex
CREATE INDEX "semantic_model_evidence_reads_model_source_idx" ON "semantic_model_evidence_reads"("semantic_model_id", "source_kind", "created_at");

-- CreateIndex
CREATE INDEX "semantic_model_evidence_reads_run_id_idx" ON "semantic_model_evidence_reads"("run_id");

-- AddForeignKey
ALTER TABLE "semantic_model_evidence_claims" ADD CONSTRAINT "semantic_model_evidence_claims_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_evidence_claims" ADD CONSTRAINT "semantic_model_evidence_claims_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "semantic_model_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_evidence_reads" ADD CONSTRAINT "semantic_model_evidence_reads_semantic_model_id_fkey" FOREIGN KEY ("semantic_model_id") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_model_evidence_reads" ADD CONSTRAINT "semantic_model_evidence_reads_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "semantic_model_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Not in schema.prisma: Prisma cannot declare a partial index

-- While a run has no model yet, one claim per run
CREATE UNIQUE INDEX "semantic_model_evidence_claims_run_claim_key" ON "semantic_model_evidence_claims"("run_id", "kind", "subject_hash", "expression_hash", "source_kind", "source_ref") WHERE "semantic_model_id" IS NULL;
