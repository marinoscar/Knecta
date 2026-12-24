-- Knecta two sources (#649): one invented software reseller whose data is in
-- two databases that no warehouse joins. Plain ANSI types only, so the same
-- DDL loads into PostgreSQL and into DuckDB (unit tests).
--
--   * bench_erp (connection "erp"): customers, products, orders, order lines
--   * bench_support (connection "support"): agents, tickets, web sessions
--
-- Tickets name customers and products by the codes of the ERP. A foreign key
-- cannot cross databases, so nothing declares it here: the gold semantic
-- model does. web_sessions has no link to a customer on purpose.
--
-- Every statement names one schema: the install runs each on its own database.

DROP SCHEMA IF EXISTS bench_erp CASCADE;
CREATE SCHEMA bench_erp;

CREATE TABLE bench_erp.customers (
  customer_code  VARCHAR PRIMARY KEY,
  customer_name  VARCHAR NOT NULL,
  segment        VARCHAR NOT NULL,
  region         VARCHAR NOT NULL
);

CREATE TABLE bench_erp.products (
  product_code  VARCHAR PRIMARY KEY,
  product_name  VARCHAR NOT NULL,
  category      VARCHAR NOT NULL,
  unit_price    NUMERIC(10, 2) NOT NULL
);

CREATE TABLE bench_erp.orders (
  order_id       INTEGER PRIMARY KEY,
  customer_code  VARCHAR NOT NULL REFERENCES bench_erp.customers (customer_code),
  order_date     DATE NOT NULL,
  status         VARCHAR NOT NULL
);

CREATE TABLE bench_erp.order_items (
  order_item_id  INTEGER PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES bench_erp.orders (order_id),
  product_code   VARCHAR NOT NULL REFERENCES bench_erp.products (product_code),
  quantity       INTEGER NOT NULL,
  line_total     NUMERIC(12, 2) NOT NULL
);

DROP SCHEMA IF EXISTS bench_support CASCADE;
CREATE SCHEMA bench_support;

CREATE TABLE bench_support.agents (
  agent_id    INTEGER PRIMARY KEY,
  agent_name  VARCHAR NOT NULL,
  team        VARCHAR NOT NULL
);

CREATE TABLE bench_support.tickets (
  ticket_id     INTEGER PRIMARY KEY,
  customer_ref  VARCHAR NOT NULL,
  product_ref   VARCHAR,
  agent_id      INTEGER NOT NULL REFERENCES bench_support.agents (agent_id),
  opened_on     DATE NOT NULL,
  priority      VARCHAR NOT NULL,
  status        VARCHAR NOT NULL,
  hours_spent   NUMERIC(6, 2) NOT NULL
);

CREATE TABLE bench_support.web_sessions (
  session_id    INTEGER PRIMARY KEY,
  started_on    DATE NOT NULL,
  landing_page  VARCHAR NOT NULL,
  page_views    INTEGER NOT NULL
);
