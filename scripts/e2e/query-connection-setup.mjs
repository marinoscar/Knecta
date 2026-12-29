// The data of "another connection for a dataset from a query" (#1324, epic
// #1322), for `long-running.mjs --suite query-connection`: three PostgreSQL
// databases with a tested connection each. "Shop warehouse" is what a model
// reads; "Shipping warehouse" and "Shipping archive" have the same tables and
// different rows. The spec imports a model of its own per test from the
// document returned here. Sample data only, no model call.

/** The stack of this suite is served through nginx (the repository's configuration). */
export const nginx = true;

/** What the stand-in model answers when a dataset query is drafted: a query both shipping databases can run. */
export const queryDraft = {
  sql: "SELECT shipment_id, dispatcher, 'assistant' AS drafted_by\nFROM public.shipments",
  explanation: 'The shipments with who dispatched each one.',
};

const SHOP_SQL = `
CREATE TABLE customers (customer_id int PRIMARY KEY, customer_name text NOT NULL);
CREATE TABLE orders (order_id int PRIMARY KEY, order_number text NOT NULL, customer_id int NOT NULL REFERENCES customers, total numeric(10,2) NOT NULL);
INSERT INTO customers VALUES (1, 'Camila Rojas'), (2, 'Mateo Fuentes'), (3, 'Valentina Paredes');
INSERT INTO orders VALUES (10, 'SO-1001', 1, 120.50), (11, 'SO-1002', 2, 80.00), (12, 'SO-1003', 3, 45.25);
`;

const shippingSql = (carriers, shipments) => `
CREATE TABLE carriers (carrier_id int PRIMARY KEY, carrier_name text NOT NULL);
CREATE TABLE shipments (shipment_id int PRIMARY KEY, order_number text NOT NULL, carrier_id int NOT NULL REFERENCES carriers, dispatcher text NOT NULL);
INSERT INTO carriers VALUES ${carriers};
INSERT INTO shipments VALUES ${shipments};
`;

const SHIPPING_SQL = shippingSql(
  `(1, 'Ruta Norte'), (2, 'Ruta Sur')`,
  `(501, 'SO-1001', 1, 'Jorge Castillo'), (502, 'SO-1002', 2, 'Lucia Herrera'), (503, 'SO-1003', 1, 'Diego Vargas')`,
);
const ARCHIVE_SQL = shippingSql(
  `(1, 'Carga Antigua'), (2, 'Envios Valle')`,
  `(901, 'SO-0001', 1, 'Rosa Medina'), (902, 'SO-0002', 2, 'Andres Salazar')`,
);

const field = (name, description) => ({ name, description, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });

/** A model that reads the shop database only. `name` and `database` are put in by the spec. */
const DOCUMENT = {
  version: '0.1.1',
  semantic_model: [
    {
      name: '__NAME__',
      description: 'Customers and their orders',
      datasets: [
        {
          name: 'customers',
          source: '__DATABASE__.public.customers',
          primary_key: ['customer_id'],
          description: 'People who order',
          fields: [field('customer_id', 'Customer number'), field('customer_name', 'Name of the customer')],
        },
        {
          name: 'orders',
          source: '__DATABASE__.public.orders',
          primary_key: ['order_id'],
          description: 'Orders of customers',
          fields: [field('order_id', 'Order id'), field('order_number', 'Order number'), field('customer_id', 'Customer number'), field('total', 'Order value')],
        },
      ],
      relationships: [{ name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }],
    },
  ],
};

/** The databases made here beside the one the stack gives, and how to drop them. */
let made = [];
let server = null;

async function withClient(database, fn) {
  const client = new server.Client({ ...server.connection, database });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function prepare({ api, client, database, connection }) {
  server = { Client: client.constructor, connection };
  await client.query(SHOP_SQL);
  const others = { shipping: `${database}_shipping`, archive: `${database}_archive` };
  made = Object.values(others);
  await withClient('postgres', async (admin) => {
    for (const name of made) {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.query(`CREATE DATABASE "${name}"`);
    }
  });
  await withClient(others.shipping, (c) => c.query(SHIPPING_SQL));
  await withClient(others.archive, (c) => c.query(ARCHIVE_SQL));

  const connections = {};
  for (const [key, name, databaseName] of [
    ['shop', 'Shop warehouse', database],
    ['shipping', 'Shipping warehouse', others.shipping],
    ['archive', 'Shipping archive', others.archive],
  ]) {
    const { data } = await api('POST', '/connections', {
      name,
      dbType: 'postgresql',
      host: connection.host,
      port: connection.port,
      databaseName,
      username: connection.user,
      password: connection.password,
    });
    const test = await api('POST', `/connections/${data.id}/test`);
    if (test.data?.success === false) throw new Error(`the connection ${name} failed its test`);
    connections[key] = { id: data.id, name, database: databaseName };
  }

  // No built-in role has semantic_models:write without connections:read, and the
  // product has no route that edits a role. For that one journey the throwaway
  // application database takes the permission from the contributor role; the
  // tests that need it sign in as the administrator.
  const app = database.replace(/_data$/, '');
  const removed = await withClient(app, (c) =>
    c.query(`DELETE FROM role_permissions USING roles, permissions
      WHERE role_permissions.role_id = roles.id AND role_permissions.permission_id = permissions.id
        AND roles.name = 'contributor' AND permissions.name = 'connections:read'`),
  );
  if (removed.rowCount !== 1) throw new Error('the contributor role did not have connections:read to take away');

  return {
    E2E_QC_CONNECTIONS: JSON.stringify(connections),
    E2E_QC_DOCUMENT: JSON.stringify(DOCUMENT),
  };
}

/** The databases of the second and third connection, which the stack does not know. */
export async function cleanup() {
  if (!server) return;
  await withClient('postgres', async (admin) => {
    for (const name of made) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  });
}
