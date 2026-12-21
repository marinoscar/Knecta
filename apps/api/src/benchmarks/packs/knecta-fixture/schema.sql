-- Benchmark fixture warehouse: a small, invented retail business.
-- Plain ANSI types only, so the same DDL loads into PostgreSQL (the benchmark
-- warehouse) and into DuckDB (used by the unit tests to check every reference
-- query without a database server).
--
-- Shape:
--   * two fact tables that share dimensions: order_items (sales, through
--     orders) and inventory (stock snapshots); both reach products, stores
--     and dim_date
--   * join paths 1 to 4 tables deep, for example
--     order_items -> orders -> customers -> states
--   * a bridge table: product_promotions (products <-> promotions)
--   * two relationships between the same pair of tables:
--     orders -> dim_date twice (order_date, ship_date) and
--     stores <-> employees twice (employees.store_id: works at,
--     stores.manager_id: manages)
--   * stored values that differ from how people say them: customers.state_code
--     holds 'CA' not 'California'; orders.status holds 'Cancelled'.
--   * stored values the value index does not hold (DA3.2 empty-result probe):
--     promotions.promo_code is a lower-case unique code ('holiday24'; a key, so
--     not indexed) and customers.postal_code is a zero-padded text code
--     ('02108'; number-like, so not indexed).

DROP SCHEMA IF EXISTS knecta_bench CASCADE;
CREATE SCHEMA knecta_bench;

CREATE TABLE knecta_bench.regions (
  region_id    INTEGER PRIMARY KEY,
  region_name  VARCHAR NOT NULL
);

CREATE TABLE knecta_bench.states (
  state_code   VARCHAR PRIMARY KEY,
  state_name   VARCHAR NOT NULL,
  region_id    INTEGER NOT NULL REFERENCES knecta_bench.regions (region_id)
);

CREATE TABLE knecta_bench.categories (
  category_id    INTEGER PRIMARY KEY,
  category_name  VARCHAR NOT NULL
);

CREATE TABLE knecta_bench.products (
  product_id    INTEGER PRIMARY KEY,
  product_name  VARCHAR NOT NULL,
  category_id   INTEGER NOT NULL REFERENCES knecta_bench.categories (category_id),
  unit_price    NUMERIC(10, 2) NOT NULL,
  unit_cost     NUMERIC(10, 2) NOT NULL,
  is_active     BOOLEAN NOT NULL
);

CREATE TABLE knecta_bench.promotions (
  promotion_id    INTEGER PRIMARY KEY,
  promotion_name  VARCHAR NOT NULL,
  promo_code      VARCHAR NOT NULL UNIQUE,
  discount_pct    NUMERIC(5, 2) NOT NULL,
  start_date      DATE NOT NULL,
  end_date        DATE NOT NULL
);

-- Bridge (junction) table: a product can be in several promotions and a
-- promotion covers several products.
CREATE TABLE knecta_bench.product_promotions (
  product_id    INTEGER NOT NULL REFERENCES knecta_bench.products (product_id),
  promotion_id  INTEGER NOT NULL REFERENCES knecta_bench.promotions (promotion_id),
  PRIMARY KEY (product_id, promotion_id)
);

CREATE TABLE knecta_bench.dim_date (
  date_key          DATE PRIMARY KEY,
  calendar_year     INTEGER NOT NULL,
  calendar_quarter  INTEGER NOT NULL,
  month_number      INTEGER NOT NULL,
  month_name        VARCHAR NOT NULL,
  day_name          VARCHAR NOT NULL,
  is_weekend        BOOLEAN NOT NULL
);

-- stores.manager_id points at employees.employee_id. It has no database-level
-- foreign key because employees.store_id also points back at stores (a cycle);
-- the semantic model declares the relationship.
CREATE TABLE knecta_bench.stores (
  store_id     INTEGER PRIMARY KEY,
  store_name   VARCHAR NOT NULL,
  state_code   VARCHAR NOT NULL REFERENCES knecta_bench.states (state_code),
  opened_date  DATE NOT NULL,
  manager_id   INTEGER NOT NULL
);

CREATE TABLE knecta_bench.employees (
  employee_id    INTEGER PRIMARY KEY,
  employee_name  VARCHAR NOT NULL,
  store_id       INTEGER NOT NULL REFERENCES knecta_bench.stores (store_id),
  job_title      VARCHAR NOT NULL,
  hire_date      DATE NOT NULL
);

CREATE TABLE knecta_bench.customers (
  customer_id    INTEGER PRIMARY KEY,
  customer_name  VARCHAR NOT NULL,
  email          VARCHAR NOT NULL,
  state_code     VARCHAR NOT NULL REFERENCES knecta_bench.states (state_code),
  city           VARCHAR NOT NULL,
  postal_code    VARCHAR NOT NULL,
  segment        VARCHAR NOT NULL,
  signup_date    DATE NOT NULL
);

CREATE TABLE knecta_bench.orders (
  order_id       INTEGER PRIMARY KEY,
  customer_id    INTEGER NOT NULL REFERENCES knecta_bench.customers (customer_id),
  store_id       INTEGER NOT NULL REFERENCES knecta_bench.stores (store_id),
  employee_id    INTEGER NOT NULL REFERENCES knecta_bench.employees (employee_id),
  order_date     DATE NOT NULL REFERENCES knecta_bench.dim_date (date_key),
  ship_date      DATE REFERENCES knecta_bench.dim_date (date_key),
  status         VARCHAR NOT NULL,
  shipping_cost  NUMERIC(8, 2) NOT NULL
);

CREATE TABLE knecta_bench.order_items (
  order_item_id  INTEGER PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES knecta_bench.orders (order_id),
  product_id     INTEGER NOT NULL REFERENCES knecta_bench.products (product_id),
  quantity       INTEGER NOT NULL,
  unit_price     NUMERIC(10, 2) NOT NULL,
  discount_pct   NUMERIC(5, 2) NOT NULL,
  line_total     NUMERIC(12, 2) NOT NULL
);

CREATE TABLE knecta_bench.inventory (
  inventory_id    INTEGER PRIMARY KEY,
  product_id      INTEGER NOT NULL REFERENCES knecta_bench.products (product_id),
  store_id        INTEGER NOT NULL REFERENCES knecta_bench.stores (store_id),
  snapshot_date   DATE NOT NULL REFERENCES knecta_bench.dim_date (date_key),
  units_on_hand   INTEGER NOT NULL
);
