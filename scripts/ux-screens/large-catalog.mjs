/**
 * The catalog of the wizard's step "Tables" (#1343, docs/ux/mocks/semantic-model-context-and-evidence/04-tables.png):
 * a warehouse with 196 databases, of which a few hold tables. Invented sample data.
 */
export const LARGE_CONNECTION = { id: 'w-7', name: 'Almacén de ventas', dbType: 'snowflake' };

const count = (names, at) => Object.fromEntries(names.map((name, i) => [name, at(i)]));
const pad = (i) => String(i).padStart(3, '0');

const SCHEMAS = ['AUDITORIA', 'BODEGAS', 'CATALOGO', 'CLIENTES', 'FACTURACION', 'INVENTARIO', 'LOGISTICA', 'PRECIOS', 'REPORTES', 'STAGING', 'VENTAS'];
const SALES_TABLES = [
  'ORDERS', 'ORDER_LINES', 'ORDER_RETURNS', 'ORDER_STATUS', 'CUSTOMERS', 'CUSTOMER_SEGMENTS', 'PRODUCTS', 'PRODUCT_FAMILIES', 'PROMOTIONS', 'REGIONS', 'STORES', 'PRICE_LISTS',
  ...Array.from({ length: 30 }, (_, i) => `SALES_DAILY_${pad(i + 1)}`),
];

/** `{ database: { schema: tables } }`. */
export const LARGE_TREE = {
  ...count(Array.from({ length: 192 }, (_, i) => `SUCURSAL_${pad(i + 1)}`), () => ({ PUBLIC: 24 })),
  ANALITICA: { MARTS: 88, PUBLIC: 6 },
  COMPRAS_DEMO: { COMPRAS: 311 },
  LAB_GOMEZ: { PRUEBAS: 17 },
  VENTAS_DEMO: { ...count(SCHEMAS, (i) => [18, 31, 12, 27, 64, 40, 22, 9, 118, 1204, 42][i]), ...count(Array.from({ length: 27 }, (_, i) => `TIENDA_${pad(i + 1)}`), (i) => 8 + i) },
};

/** `[database, schema, table, type]`: 42 tables in VENTAS, and with those of the other connections 318 with "order" in the name. */
export const LARGE_TABLES = [
  ...SALES_TABLES.map((name) => ['VENTAS_DEMO', 'VENTAS', name, name === 'ORDER_STATUS' ? 'view' : 'table']),
  ...Array.from({ length: 311 }, (_, i) => ['COMPRAS_DEMO', 'COMPRAS', `PURCHASE_ORDERS_${pad(i + 1)}`, 'table']),
];

const at = (database, schema, table, way) => ({ connectionId: LARGE_CONNECTION.id, database, schema, table, ...way });
/** What the draft of the mock holds: a whole schema, a search, and 12 tables picked one by one. */
export const LARGE_SELECTION = [
  ...SALES_TABLES.map((name) => at('VENTAS_DEMO', 'VENTAS', name, { via: 'schema' })),
  ...Array.from({ length: 311 }, (_, i) => at('COMPRAS_DEMO', 'COMPRAS', `PURCHASE_ORDERS_${pad(i + 1)}`, { via: 'search', q: 'order' })),
  ...Array.from({ length: 12 }, (_, i) => at('ANALITICA', 'MARTS', `VENTAS_MENSUALES_${pad(i + 1)}`)),
];
