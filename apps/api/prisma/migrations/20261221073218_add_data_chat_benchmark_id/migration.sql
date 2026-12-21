-- AlterTable
ALTER TABLE "data_chats" ADD COLUMN     "benchmark_id" UUID;

-- CreateIndex
CREATE INDEX "data_chats_benchmark_id_idx" ON "data_chats"("benchmark_id");

-- AddForeignKey
ALTER TABLE "data_chats" ADD CONSTRAINT "data_chats_benchmark_id_fkey" FOREIGN KEY ("benchmark_id") REFERENCES "benchmarks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
