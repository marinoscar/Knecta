// The data of the Excel workbooks journey (#1268, epic #1257), for
// `long-running.mjs --suite excel-workbooks`: the sample data an administrator
// installs (Adventure Works: its database, connection, semantic model and
// ontology), through the product's own routes. Embeddings come from the
// stand-in of the stack; no chat model is called.

/** The stack of this suite is served through nginx (the repository's configuration). */
export const nginx = true;

/**
 * The install downloads the sample's files from their publisher, each checked
 * against its SHA-256: the one outside host this API may reach.
 */
export const outboundHosts = ['raw.githubusercontent.com'];

export async function prepare({ api, until }) {
  await api('POST', '/sample-data/install');
  const sample = await until('the sample data', async () => {
    const { data } = await api('GET', '/sample-data');
    if (data.state === 'failed') throw new Error(`the sample data failed: ${data.errorCode}`);
    return data.state === 'ready' ? data : null;
  });
  if (!sample.complete) throw new Error('the sample data is ready but not complete');
  return {
    E2E_SEMANTIC_MODEL_ID: sample.semanticModel.id,
    E2E_SEMANTIC_MODEL_NAME: sample.semanticModel.name,
    E2E_ONTOLOGY_ID: sample.ontology.id,
    E2E_ONTOLOGY_NAME: sample.ontology.name,
  };
}

/** The sample has a database of its own on the server, which only its removal drops. */
export async function cleanup({ api, until }) {
  const { data } = await api('GET', '/sample-data');
  if (data.state === 'not_installed') return;
  await api('DELETE', '/sample-data');
  await until('the sample data to be removed', async () => (await api('GET', '/sample-data')).data.state !== 'removing', 60_000);
}
