// The data of the "start an ontology from the business" journey (#1296, epic
// #1288), for `long-running.mjs --suite ontology-start`: none. Every path of
// the spec starts an ontology of its own without a semantic model, so no sample
// data is installed, no outside host is reached and no model is called.

/**
 * The stack of this suite is served through nginx (the repository's
 * configuration), which the upload routes must pass. `E2E_NO_NGINX=1` runs it
 * without, on a machine that has no nginx; CI never sets it.
 */
export const nginx = process.env.E2E_NO_NGINX !== '1';

export async function prepare() {
  return {};
}
