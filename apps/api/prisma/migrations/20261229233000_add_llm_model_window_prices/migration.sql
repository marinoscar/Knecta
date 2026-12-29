-- What an administrator says about a model, and what its last passed test ran on (#1390, epic #1373). Additive; existing models keep null. The shown name and description get the lengths of the admin page.

-- AlterTable
ALTER TABLE "llm_models" ADD COLUMN     "context_window" INTEGER,
ADD COLUMN     "prices" JSONB,
ADD COLUMN     "tested_for" VARCHAR(64),
ALTER COLUMN "name" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "description" SET DATA TYPE VARCHAR(200);
