-- #1406: request limits, unknown-email lockouts and one-time proofs counted in
-- PostgreSQL, so they hold across API processes. Additive only.

-- One row per limiter and key: the current window of that pair.
CREATE TABLE "rate_limit_windows" (
    "limiter" VARCHAR(64) NOT NULL,
    "key_hash" VARCHAR(64) NOT NULL,
    "hits" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rate_limit_windows_pkey" PRIMARY KEY ("limiter", "key_hash")
);

CREATE INDEX "rate_limit_windows_expires_at_idx" ON "rate_limit_windows"("expires_at");

-- Failed sign-ins of emails without a password; the email only as a keyed hash.
CREATE TABLE "unknown_login_attempts" (
    "email_hash" VARCHAR(64) NOT NULL,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "last_failed_at" TIMESTAMPTZ(3),

    CONSTRAINT "unknown_login_attempts_pkey" PRIMARY KEY ("email_hash")
);

CREATE INDEX "unknown_login_attempts_last_failed_at_idx" ON "unknown_login_attempts"("last_failed_at");

-- Used `private_key_jwt` proofs (client and jti, as one keyed hash).
CREATE TABLE "client_assertion_proofs" (
    "proof_hash" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "client_assertion_proofs_pkey" PRIMARY KEY ("proof_hash")
);

CREATE INDEX "client_assertion_proofs_expires_at_idx" ON "client_assertion_proofs"("expires_at");
