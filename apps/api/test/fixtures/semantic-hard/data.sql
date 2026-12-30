-- Deterministic data: generate_series and arithmetic only, no random().
-- Rows go in key order, so a read of the first rows of a table reads the lowest keys.

INSERT INTO regions VALUES ('NORTH', 'North'), ('SOUTH', 'South'), ('EAST', 'East'), ('WEST', 'West');

INSERT INTO industries VALUES ('AGR', 'Agriculture'), ('AUT', 'Automotive'), ('CON', 'Construction'),
  ('PHA', 'Pharmaceutical'), ('RET', 'Retail'), ('TEC', 'Technology');

INSERT INTO carriers VALUES ('ANDES', 'Andes Freight', 'road'), ('PACIF', 'Pacifico Lines', 'sea'),
  ('CONDR', 'Condor Air Cargo', 'air'), ('LLANO', 'Llano Rail', 'rail'), ('SELVA', 'Selva Logistics', 'road'),
  ('PUMA', 'Puma Express', 'road');

INSERT INTO status_lookup VALUES (1, 'Booked'), (2, 'In transit'), (3, 'Delivered'), (4, 'Cancelled'), (5, 'Held');

INSERT INTO locations
SELECT i, 'LOC-' || lpad(i::text, 3, '0'),
       (ARRAY['Bogota', 'Lima', 'Quito', 'Santiago', 'Cordoba', 'Medellin', 'Guayaquil', 'Arequipa'])[1 + (i % 8)],
       (ARRAY['CO', 'PE', 'EC', 'CL', 'AR'])[1 + (i % 5)]
FROM generate_series(1, 40) i;

INSERT INTO employees
SELECT 'EMP' || lpad(i::text, 4, '0'),
       (ARRAY['Ana', 'Luis', 'Carmen', 'Jorge', 'Lucia', 'Diego', 'Sofia', 'Mateo'])[1 + (i % 8)] || ' ' ||
       (ARRAY['Rojas', 'Quispe', 'Herrera', 'Salazar', 'Benitez', 'Ortega', 'Vargas'])[1 + (i % 7)],
       'employee' || i || '@example.com',
       (ARRAY['NORTH', 'SOUTH', 'EAST', 'WEST'])[1 + (i % 4)]
FROM generate_series(1, 60) i;

-- industry_code holds an older external coding: it names industries but matches none of them
INSERT INTO "CustomerAccounts"
SELECT 'AC-' || lpad(i::text, 5, '0'), 'Comercial ' || (ARRAY['Rojas', 'Quispe', 'Herrera', 'Salazar'])[1 + (i % 4)] || ' ' || i,
       (ARRAY['NORTH', 'SOUTH', 'EAST', 'WEST'])[1 + (i % 4)],
       'X' || (10 + i % 9), date '2019-01-01' + (i * 7 % 1500)
FROM generate_series(1, 200) i;

-- 60 products; every third one has two older versions, every other one has one
INSERT INTO product_history
SELECT row_number() OVER (ORDER BY p, v)::integer,
       'P-' || lpad(p::text, 4, '0'), 'Product ' || p,
       (ARRAY['pallet', 'parcel', 'drum', 'crate'])[1 + (p % 4)],
       (5 + p % 20 + v)::numeric(8,2), (100 + p * 3 + v * 10)::numeric(10,2),
       date '2022-01-01' + (v - 1) * 365,
       CASE WHEN v = versions THEN NULL ELSE date '2022-01-01' + v * 365 - 1 END,
       v = versions
FROM (SELECT p, CASE WHEN p % 3 = 0 THEN 3 WHEN p % 2 = 0 THEN 2 ELSE 1 END AS versions
      FROM generate_series(1, 60) p) x,
     LATERAL generate_series(1, x.versions) v;

INSERT INTO price_list
SELECT 'P-' || lpad(p::text, 4, '0'), r.code, (90 + p * 3)::numeric(10,2)
FROM generate_series(1, 60) p CROSS JOIN regions r;

-- The first 1,500 shipments were all taken at the counter and delivered
INSERT INTO shipments
SELECT i, 'SH-' || lpad(i::text, 7, '0'),
       1 + (i * 7 % 40), 1 + ((i * 7 + 3 + i % 11) % 40),
       'AC-' || lpad((1 + i * 13 % 200)::text, 5, '0'),
       'EMP' || lpad((1 + i * 11 % 60)::text, 4, '0'),
       (ARRAY['ANDES', 'PACIF', 'CONDR', 'LLANO', 'SELVA', 'PUMA'])[1 + (i % 6)],
       s.status_code,
       CASE WHEN i <= 1500 THEN 'counter' ELSE (ARRAY['counter', 'web', 'phone'])[1 + (i % 3)] END,
       d.booked_on, d.booked_on + 5,
       CASE WHEN s.status_code = 3 THEN d.booked_on + 2 + (i % 6) END,
       (40 + i % 250 + (i % 7) * 0.5)::numeric(10,2)
FROM generate_series(1, 6000) i,
     LATERAL (SELECT date '2024-01-01' + (i / 8) AS booked_on) d,
     LATERAL (SELECT CASE WHEN i <= 1500 THEN 3 ELSE (ARRAY[3, 3, 3, 1, 2, 4, 5])[1 + (i % 7)] END AS status_code) s;

-- One to four lines per shipment: a join from shipments to lines repeats the freight amount
INSERT INTO shipment_lines
SELECT s.shipment_id, n, 1 + ((s.shipment_id * 3 + n * 17) % (SELECT count(*)::integer FROM product_history)), 1 + ((s.shipment_id + n) % 9)
FROM shipments s CROSS JOIN LATERAL generate_series(1, 1 + s.shipment_id % 4) n;

INSERT INTO invoices
SELECT 'INV-' || lpad(s.shipment_id::text, 7, '0') || CASE WHEN k = 2 THEN '-C' ELSE '' END,
       s.shipment_no, s.bill_to,
       CASE WHEN k = 1 THEN 'freight' ELSE 'credit' END,
       CASE WHEN k = 1 THEN s.freight_amount ELSE -10 END,
       s.booked_on + 1
FROM shipments s CROSS JOIN generate_series(1, 2) k
WHERE s.status_code = 3 AND (k = 1 OR s.shipment_id % 9 = 0)
ORDER BY s.shipment_id, k;

INSERT INTO shipment_telemetry (shipment_id, reading_no)
SELECT 1 + (i * 19 % 6000), i FROM generate_series(1, 300) i;
UPDATE shipment_telemetry SET sensor_001 = reading_no % 40, sensor_002 = reading_no % 7, sensor_148 = reading_no * 3;

-- Archive copies of two tables
CREATE TABLE "CustomerAccounts_old" AS SELECT * FROM "CustomerAccounts" WHERE "AccountNo" <= 'AC-00120';
CREATE TABLE shipments_2024 AS SELECT * FROM shipments WHERE booked_on < date '2025-01-01';

ANALYZE regions, industries, carriers, status_lookup, locations, employees, "CustomerAccounts", product_history,
  price_list, shipments, shipment_lines, invoices, shipment_telemetry, "CustomerAccounts_old", shipments_2024;
