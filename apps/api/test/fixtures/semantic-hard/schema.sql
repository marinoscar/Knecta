-- The hard test schema of semantic model generation (SCE.2, #1336): an invented
-- freight company. No primary key, foreign key or unique constraint is declared
-- anywhere, on purpose. gold.json beside this file says what is true.
-- Names are unqualified: the loader sets the search path.

CREATE TABLE regions (code text, name text);
CREATE TABLE industries (code text, label text);
CREATE TABLE carriers (code text, carrier_name text, transport_mode text);
CREATE TABLE status_lookup (status_code integer, label text);
CREATE TABLE locations (location_id integer, location_code text, city text, country_code text);
CREATE TABLE employees (badge text, full_name text, email text, region_code text);

-- Mixed-case names
CREATE TABLE "CustomerAccounts" (
  "AccountNo" text, "AccountName" text, "RegionCode" text, industry_code text, "OpenedOn" date);

-- Slowly changing dimension: one row per version of a product
CREATE TABLE product_history (
  product_sk integer, product_no text, product_name text, category text,
  unit_weight_kg numeric(8,2), list_price numeric(10,2), valid_from date, valid_to date, is_current boolean);

CREATE TABLE price_list (product_no text, region_code text, price numeric(10,2));

-- Larger than the profile sample (1,000 rows), and its first rows differ from the rest.
-- locations is joined twice, as origin and as destination.
CREATE TABLE shipments (
  shipment_id integer, shipment_no text, origin_location_id integer, destination_location_id integer,
  bill_to text, booked_by text, carrier_code text, status_code integer, booking_channel text,
  booked_on date, promised_on date, delivered_on date, freight_amount numeric(10,2));

CREATE TABLE shipment_lines (shipment_id integer, line_no integer, product_sk integer, quantity integer);

CREATE TABLE invoices (
  invoice_no text, shipment_no text, account_no text, invoice_kind text, amount numeric(10,2), issued_on date);

-- Wide table: 150 columns (the loader's data adds the sensor columns below)
CREATE TABLE shipment_telemetry (shipment_id integer, reading_no integer);
DO $$
BEGIN
  FOR i IN 1..148 LOOP
    EXECUTE format('ALTER TABLE shipment_telemetry ADD COLUMN sensor_%s integer', lpad(i::text, 3, '0'));
  END LOOP;
END $$;
