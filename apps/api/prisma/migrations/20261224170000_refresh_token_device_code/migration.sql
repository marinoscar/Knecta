-- The device session a refresh token was issued to, so that revoking the session
-- can revoke its tokens (#783).

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "device_code_id" UUID;

-- CreateIndex
CREATE INDEX "refresh_tokens_device_code_id_idx" ON "refresh_tokens"("device_code_id");

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_device_code_id_fkey" FOREIGN KEY ("device_code_id") REFERENCES "device_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
