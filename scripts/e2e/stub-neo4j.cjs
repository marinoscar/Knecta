// Preloaded with `node -r` by scripts/e2e-password.mjs.
//
// The API checks its Neo4j connection at start. Signing in, the user pages and
// the password flows never read the graph, so the end-to-end stack runs without
// a graph server: the driver's connectivity check is answered and nothing else
// is reached. Every other module is loaded untouched.
const Module = require('module');
const originalLoad = Module._load;

// `RETURN 1 AS num`, the start-up check, is the only query the stack makes.
const one = { get: () => ({ toNumber: () => 1 }) };
const fakeSession = () => ({
  run: async () => ({ records: [one], summary: {} }),
  close: async () => undefined,
  executeRead: async () => undefined,
  executeWrite: async () => undefined,
});
const fakeDriver = () => ({
  verifyConnectivity: async () => ({}),
  session: fakeSession,
  close: async () => undefined,
});

Module._load = function load(request, ...rest) {
  const loaded = originalLoad.call(this, request, ...rest);
  if (request === 'neo4j-driver' && loaded && !loaded.__knectaE2eStub) {
    const patch = (target) => {
      if (target && typeof target === 'object') target.driver = fakeDriver;
    };
    patch(loaded);
    patch(loaded.default);
    Object.defineProperty(loaded, '__knectaE2eStub', { value: true });
  }
  return loaded;
};
