-- The date range each time field covers (#854): earliest and latest value in the
-- warehouse, as ISO text. Warehouse values, kept with the value index.

-- AlterTable
ALTER TABLE "ontology_field_value_stats" ADD COLUMN     "range_max" TEXT,
ADD COLUMN     "range_min" TEXT,
ADD COLUMN     "range_refreshed_at" TIMESTAMPTZ;
