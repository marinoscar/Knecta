-- Daily token cap of a person (#991). Null: no cap of their own. No row is given a value.

-- AlterTable
ALTER TABLE "users" ADD COLUMN "daily_token_cap" INTEGER;

-- CHECK constraint (not in schema.prisma: Prisma cannot declare it)
ALTER TABLE "users" ADD CONSTRAINT "users_daily_token_cap_range" CHECK (
    "daily_token_cap" IS NULL OR "daily_token_cap" BETWEEN 1000 AND 2000000000
);
