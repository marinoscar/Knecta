-- YAML and JSON files run as background jobs next to the Excel workbooks (#1511): the job says what its file is. Only adds; the previous API version does not name the column and gets the default.

-- CreateEnum
CREATE TYPE "ExcelJobFormat" AS ENUM ('xlsx', 'document', 'package');

-- AlterTable
ALTER TABLE "excel_jobs" ADD COLUMN "format" "ExcelJobFormat" NOT NULL DEFAULT 'xlsx';
