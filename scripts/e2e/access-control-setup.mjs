// The data of the access control flow (#1386), for
// `long-running.mjs --suite access-control`: a small purchasing schema and two
// connections of the administrator, one of which is shared during the spec.
// Invented companies. Groups, grants, the model and the ontology are made by the
// spec, through the screens.
const SQL = `
CREATE TABLE vendor_master (vendor_no text PRIMARY KEY, vendor_name text NOT NULL, cntry_cd text NOT NULL);
CREATE TABLE contract (contract_no text PRIMARY KEY, vendor_no text NOT NULL REFERENCES vendor_master, total_amount numeric(12,2) NOT NULL);
INSERT INTO vendor_master VALUES ('V-100', 'Aceros del Valle', 'CO'), ('V-200', 'Papelera Ortega', 'CO'), ('V-300', 'Transportes Quiroga', 'EC');
INSERT INTO contract VALUES ('C-1', 'V-100', 120000), ('C-2', 'V-100', 80000), ('C-3', 'V-200', 30000), ('C-4', 'V-300', 64000);
`;

/** What the spec reads from the environment. */
export async function prepare({ api, client, database, connection }) {
  await client.query(SQL);
  const ids = {};
  for (const [key, name] of [
    ['shared', 'Purchasing data'],
    ['private', 'Payroll data'],
  ]) {
    const { data } = await api('POST', '/connections', {
      name,
      dbType: 'postgresql',
      host: connection.host,
      port: connection.port,
      databaseName: database,
      username: connection.user,
      password: connection.password,
    });
    const test = await api('POST', `/connections/${data.id}/test`);
    if (test.data?.success === false) throw new Error(`the connection ${name} failed its test`);
    ids[key] = data.id;
  }
  return { E2E_AC_CONNECTIONS: JSON.stringify(ids) };
}
