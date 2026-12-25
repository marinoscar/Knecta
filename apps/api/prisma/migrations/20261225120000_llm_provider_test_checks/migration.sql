-- The three checks of a provider's last test (#849): connection, structured
-- output and tool calling, each a status and a short message.

-- AlterTable
ALTER TABLE "llm_providers" ADD COLUMN     "last_test_checks" JSONB;
