// Preloaded into the API process of scripts/e2e/long-running.mjs (#944):
// `node --require <this file> dist/main.js`. A stored provider is called at its
// own address whatever the environment says (#879), so the suite redirects that
// address here, in the process, and refuses every other one that is not this
// machine. The API under test can then never reach a real provider.
//
// One other address is answered here, with a 404, and is not a failure: before
// semantic model generation the API reads the OSI specification from GitHub
// (osi-spec.service.ts) and uses its bundled copy when it cannot.
//
//   E2E_STAND_IN_URL     where requests for https://api.openai.com/v1 go
//   E2E_ALLOWED_HOSTS    further hosts of the stack (PostgreSQL, Neo4j), comma separated
//   E2E_REFUSED_FILE     one refused host name per line; the run fails on any
//   E2E_CONTACTED_FILE   optional: one `host:port` per line of every connection
//                        this process opens, for a suite that checks them
//
// Two levels: global `fetch` (the OpenAI client) and `net.Socket#connect`, which
// everything else of Node goes through (http, https, tls, the drivers). Only a
// host name is ever written down: never a path, a header or a body.
const fs = require('node:fs');
const net = require('node:net');

const PROVIDER = 'https://api.openai.com';
/** Answered "not found" without leaving this machine: the API has a bundled copy. */
const BUNDLED_IN_THE_API = 'https://raw.githubusercontent.com/apache/ossie/refs/tags/';
const standIn = process.env.E2E_STAND_IN_URL;
const refusedFile = process.env.E2E_REFUSED_FILE;
if (!standIn || !refusedFile) throw new Error('api-outbound-guard: E2E_STAND_IN_URL and E2E_REFUSED_FILE are required');

const allowed = new Set(['localhost', '::1', '0.0.0.0', '::', ...(process.env.E2E_ALLOWED_HOSTS ?? '').split(',')].filter(Boolean).map((h) => h.toLowerCase()));

function isHere(host) {
  const name = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return allowed.has(name) || (net.isIPv4(name) && name.startsWith('127.')) || name.startsWith('::ffff:127.');
}

function refuse(host) {
  fs.appendFileSync(refusedFile, `${host}\n`);
  return new Error(`api-outbound-guard: the browser proof suite refuses a request to the outside host ${host}`);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async function guardedFetch(input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return realFetch(input, init);
  if (url.origin === PROVIDER && url.pathname.startsWith('/v1/')) {
    const target = standIn + url.pathname.slice('/v1'.length) + url.search;
    return realFetch(input instanceof Request ? new Request(target, input) : target, init);
  }
  if (url.href.startsWith(BUNDLED_IN_THE_API)) return new Response('not found', { status: 404 });
  if (!isHere(url.hostname)) throw refuse(url.hostname);
  return realFetch(input, init);
};

const contactedFile = process.env.E2E_CONTACTED_FILE;
const contacted = new Set();

function note(host, args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const port = typeof first === 'object' && first !== null ? first.port : first;
  const address = `${host}:${port ?? second}`;
  if (contacted.has(address)) return;
  contacted.add(address);
  fs.appendFileSync(contactedFile, `${address}\n`);
}

/** The host of any form of `socket.connect`; null for a local socket path. */
function hostOf(args) {
  // `net.connect` hands over its arguments already normalised, as one array
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === 'object' && first !== null) return first.path ? null : (first.host ?? 'localhost');
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null;
  return typeof second === 'string' ? second : 'localhost';
}

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const host = hostOf(args);
  if (host !== null && !isHere(host)) {
    const error = refuse(host);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  if (host !== null && contactedFile) note(host, args);
  return realConnect.apply(this, args);
};
