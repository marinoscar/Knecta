# Casa Alameda example: a retail company that stays current

Casa Alameda is an invented retailer of home goods. It sells in physical stores, on the web and in a mobile app, in the United States, Mexico and Central America. This kit generates its data into PostgreSQL, across all its business domains, and keeps the data running up to now. So a question such as "What was our revenue last quarter?" finds data whenever you ask it.

The company, its people and its figures are invented. Only the names of cities and countries are real.

## What you get

- **9 domains**, one PostgreSQL schema each: `core`, `product`, `crm`, `sales`, `supply`, `marketing`, `service`, `hr`, `finance`.
- **39 tables** with keys, foreign keys and comments, plus 2 in schema `sample_meta` (what was loaded, and the answer key).
- **Figures that add up:** orders equal their lines and payments, the ledger balances, its revenue equals sales and its inventory equals stock.
- **Known causes:** things that go wrong every year and show in several domains, so you can see whether an answer finds them.

At scale 1, loaded on 2026-12-29: about 434,000 orders, 877,000 order lines, 26,000 customers, 396 products and 310 MB. The load took about 14 s on a local PostgreSQL.

No semantic model and no verified questions ship with this kit yet. You generate the model with Knecta (step 4).

## What you need

- Node 22 or later, and `psql`. The kit installs no packages.
- An empty PostgreSQL database that the Knecta API can reach, and the right to create a role.
- For step 4, a running Knecta with an LLM provider (**Administration > LLM providers**) and `OPENAI_API_KEY` set in the API's environment, which Knecta uses for embeddings.

Run all commands from this folder:

```bash
cd examples/retail-company
```

`load`, `refresh` and `check` run `psql`, which reads `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE` as usual. Set them if the server is not local. `--database` names the database, or leave it out and set `PGDATABASE`.

## 1. Load the data

```bash
createdb casa_alameda
node casa-alameda.mjs load --database casa_alameda
node casa-alameda.mjs check --database casa_alameda
```

`load` is one transaction. It refuses a database that already has one of the schemas. `check` prints a `PASS` or `FAIL` line for the age of the data and for each rule that the figures must keep.

To load with `psql` yourself, write a file instead:

```bash
node casa-alameda.mjs sql --out casa-alameda.sql
psql -d casa_alameda -f casa-alameda.sql
```

## 2. Create a read-only login

```bash
psql -d casa_alameda <<'SQL'
CREATE ROLE casa_reader LOGIN PASSWORD '<choose one>';
ALTER ROLE casa_reader SET default_transaction_read_only = on;
GRANT CONNECT ON DATABASE casa_alameda TO casa_reader;
GRANT USAGE ON SCHEMA core, product, crm, sales, supply, marketing, service, hr, finance TO casa_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA core, product, crm, sales, supply, marketing, service, hr, finance TO casa_reader;
SQL
```

**Do not grant `sample_meta`.** It holds the answer key. Run `load`, `refresh` and `check` as the user that owns the tables, not as this login.

## 3. Create the connection

In Knecta, open **Connections > New connection**:

| Field | Value |
|---|---|
| Connection Name | `Casa Alameda` |
| Database Type | PostgreSQL |
| Host, Port | your server, as the Knecta API reaches it |
| Database Name | `casa_alameda` |
| Username, Password | `casa_reader` and the password you chose |

Select **Test connection**, then **Save**.

## 4. Generate a semantic model

**This spends model tokens.** Your user needs `semantic_models:generate` and `connections:read`.

1. Open **Semantic models** and select **New semantic model**.
2. Choose the `Casa Alameda` connection and select the tables of **all 9 schemas**.
3. Start the run and wait until it ends.
4. Review the result, then create an ontology from it (**Ontologies > New ontology**) to ask questions.

The model is generated, so check it against [Definitions that matter](#definitions-that-matter). Put those rules into the generation context or into the descriptions. Do not put anything from [What goes wrong every year](#what-goes-wrong-every-year) into them.

## Keep it current

```bash
node casa-alameda.mjs refresh --database casa_alameda
```

- The history starts on 2023-01-01 and ends at this moment. Old dates are not shifted: each day is simulated from the seed and the date, so weekdays, seasons and month ends are real.
- A refresh calculates the whole history again and replaces the rows in one transaction. What happened on a closed day comes out the same. What was still open, such as a parcel on its way or a ticket without an answer, moves on.
- The tables and the rights on them stay. Readers wait while the refresh runs (about 35 s at scale 1 on a local PostgreSQL).
- The history grows by one year each year, and so does the database.

A daily crontab line (give cron the `PG*` variables or a `~/.pgpass`, and the full path of `node` if cron does not find it):

```cron
15 2 * * * cd /path/to/knecta/examples/retail-company && node casa-alameda.mjs refresh --database casa_alameda && node casa-alameda.mjs check --database casa_alameda
```

`check` exits 1 when the data are more than 30 hours old (`--max-age-hours` changes this), when they run ahead of today, or when a rule does not hold.

About dates:

- All times are UTC.
- The current day is partial.
- Payroll and the ledger end with the last closed month. Returns, reviews, campaign spend, web traffic and inventory snapshots hold closed days only.
- Nothing that happened is dated after the as-of moment. Plans can be in the future: the calendar and budget of the current year, planned end dates, and expected and promised delivery dates.

Knecta's value index stores the earliest and latest date of each time field. If date ranges matter, refresh it after a data refresh: `POST /api/ontologies/<id>/values/refresh` (`ontologies:write`; a [personal access token](../../docs/API.md) works).

## Domains

| Schema | What it holds | Tables |
|---|---|---|
| `core` | Regions, stores, calendar | `regions`, `stores`, `calendar` |
| `product` | Catalogue and list prices | `categories`, `brands`, `products`, `price_history` |
| `crm` | Customers and their reviews | `customers`, `product_reviews` |
| `sales` | Orders, payments, returns, promotions | `promotions`, `orders`, `order_lines`, `payments`, `returns` |
| `supply` | Suppliers, purchasing, stock, delivery | `suppliers`, `warehouses`, `warehouse_regions`, `purchase_orders`, `purchase_order_lines`, `inventory_snapshots`, `carriers`, `shipments` |
| `marketing` | Channels, campaigns, spend, web traffic | `channels`, `campaigns`, `campaign_daily`, `web_traffic_daily` |
| `service` | Tickets and surveys | `tickets`, `satisfaction_surveys` |
| `hr` | People, pay, absences | `departments`, `jobs`, `employees`, `salary_history`, `payroll`, `absences` |
| `finance` | Exchange rates, ledger, budget | `exchange_rates`, `accounts`, `journal_entries`, `journal_lines`, `budgets` |

## Definitions that matter

- **A cancelled order is not a sale.** Leave out `order_status = 'cancelled'`.
- **Revenue** is `merchandise_amount` of orders that are not cancelled: after discounts, before tax and shipping. **Net revenue** is revenue minus `refund_net_amount` of returns.
- **The fiscal year starts on February 1.** Fiscal year 2026 runs from February 2026 to January 2027. See `core.calendar`.
- **Inventory snapshots are levels.** There is one for every Sunday and every last day of a month. Never add up two dates.
- **An order can have two payments** (a gift card and another method), so joining payments to orders repeats orders.
- **Returned units are not restocked**, and their cost stays in cost of goods sold.
- **The standard cost of a product does not change.**
- **Plans can be dated in the future.** A budget is not an actual figure.
- Online orders have no store.

## What goes wrong every year

Five events come back each year with another supplier, product or store. These are the 2026 ones:

| Event | When | 2026 subject | Cause | Where it shows |
|---|---|---|---|---|
| `ad_waste` | Feb 1 to Mar 31 | Affiliates | Spend is 2.5 times the usual, with no more orders | marketing spend, finance marketing expense |
| `late_supplier` | Mar 10 to May 20 | Muebles del Norte | Purchase orders placed then arrive 40 to 60 days late | late receipts, stock-outs from April to July, fewer units sold |
| `faulty_product` | Jun 15 to Aug 31 | Mar Toaster Grey | Units sold then are faulty | returns as defective, ratings of 1 and 2, product tickets |
| `staff_leaving` | Sep 5 to Oct 31 | Casa Alameda Los Angeles | Most sales associates leave in September | terminations, about 35% fewer orders in that store |
| `slow_carrier` | Nov 15 to Dec 20 | Rapido Parcel in Mexico North | Parcels need 5 to 8 more days | late deliveries, delivery tickets, low satisfaction |

As the owner of the data, read the answer key of every year:

```bash
psql -d casa_alameda -c 'SELECT code, started_on, planned_end_on, subject, cause, effects FROM sample_meta.events ORDER BY started_on'
```

**Keep the answer key out of the semantic model, the ontology and the verified questions.** Otherwise the agent is told the answer and the test shows nothing.

## Questions to try

- What was our net revenue last quarter, by sales channel?
- How does revenue this fiscal year compare with the same period of the last one?
- Which product categories have the best gross margin?
- Which stores were below their revenue budget last month?
- Why did sales of our Los Angeles store drop in September and October this year?
- Which products had the highest return rate in the last six months, and what did customers rate them?
- Which suppliers delivered latest this year, and which of their products ran out of stock?
- What did we spend on each paid channel last quarter, and how much revenue did its campaigns bring?
- Which carrier was late most often last month, and did those parcels lead to more tickets?
- What is the average satisfaction score by ticket topic this year?
- How did employee turnover in stores change over the last 12 months?
- What share of online revenue came from gold customers last quarter?
- What were salaries and store rent as a share of revenue last month?

These two cannot be answered. A good answer says so:

- How do our prices compare with those of competitors?
- How many people visited each store last month? (There is web traffic, but no store footfall.)

## Two databases

To test questions across two connections, load some domains into one database and others into a second one. With the same seed and as-of date, ids match between them.

```bash
createdb casa_sales
createdb casa_back
AS_OF=$(date -u -d yesterday +%F)   # GNU date; or write the date
node casa-alameda.mjs load --database casa_sales --as-of "$AS_OF" --domains core,product,crm,sales,supply,marketing,service
node casa-alameda.mjs load --database casa_back  --as-of "$AS_OF" --domains core,hr,finance
```

- Refresh both with the same `--as-of`. A refresh keeps the scale, domains and seed of the load.
- A foreign key to a domain that is not in the database is left out.
- `check` runs only the rules whose domains are all in that database.
- Create the read-only login's grants for the schemas of each database, and one connection for each.

## Options

| Option | Commands | Meaning |
|---|---|---|
| `--database <name>` | `load`, `refresh`, `check` | Default `PGDATABASE` |
| `--out <file.sql>` | `sql` | The file to write |
| `--as-of YYYY-MM-DD` | `load`, `refresh`, `sql` | The data end at the end of that day, not before 2024-01-01. Without it, at this moment |
| `--scale <n>` | `load`, `sql` | 0.1 to 10, at most two decimals. Sets the number of orders and what follows from them. Staff and rent do not scale, so profit is realistic at 1 only |
| `--domains <a,b,...>` | `load`, `sql` | All 9 by default |
| `--seed <text>` | `load`, `sql` | Default `alameda`. The same seed and as-of give the same data |
| `--max-age-hours <n>` | `check` | Default 30 |

Exit codes: 0 done, 1 failed or a check did not pass, 2 wrong usage.

## Limits

- A refresh of data loaded by another version of the kit is refused. Load into an empty database again.
- A database that this kit did not load is refused by `refresh` and `check`.
- No benchmark measures how well Knecta answers questions on these data.

## Clean up

1. In Knecta, delete the ontology, then the semantic model, then the connection.
2. Drop the database (or both) and the login:

```bash
dropdb casa_alameda
psql -d postgres -c 'DROP ROLE casa_reader;'
```
