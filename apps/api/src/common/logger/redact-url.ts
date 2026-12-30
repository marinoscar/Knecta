/**
 * Query parameters that carry text a person typed (BO.8 and HOME.8: search text
 * is never logged) or a sign-in secret, and must never reach a log or a trace.
 * Keyed by a path pattern.
 */
const SENSITIVE_QUERY_PARAMS: ReadonlyArray<{ path: RegExp; params: readonly string[] }> = [
  { path: /\/ontologies\/[^/]+\/business\/search\/?$/, params: ['q'] },
  // OB.13 (#733): the filter text of the concept list (not a concept's own routes) and of the ontology list.
  { path: /\/ontologies\/[^/]+\/business\/concepts\/?$/, params: ['q'] },
  { path: /\/api\/ontologies\/?$/, params: ['search'] },
  // OB.8 (#698): the search of the data graph.
  { path: /\/ontologies\/[^/]+\/graph\/search\/?$/, params: ['q'] },
  // CH.5 (#1166): the text typed to find a version of a semantic model or a business layer.
  { path: /\/semantic-models\/[^/]+\/history\/?$/, params: ['q'] },
  { path: /\/ontologies\/[^/]+\/business\/history\/?$/, params: ['q'] },
  // HOME.8 (#405): the chat list search text is never logged.
  { path: /\/data-agent\/chats\/?$/, params: ['search'] },
  // #640: the text typed to find a connection or a table.
  { path: /\/catalog\/(?:connections|tables)\/?$/, params: ['q'] },
  // ACC.2 (#1376): the text typed to find a group, or a person or group to share with.
  { path: /\/api\/groups\/?$/, params: ['q'] },
  { path: /\/access\/subjects\/?$/, params: ['q'] },
  // #1393: the model filter of the answers and their export takes a display name, which can be any text.
  { path: /\/answers(?:\/export)?\/?$/, params: ['model'] },
  // ACC.10 (#1384): the text typed to find an item in the access review.
  { path: /\/access\/review(?:\/export)?\/?$/, params: ['q'] },
  // #1342: the text typed to find a database or a schema.
  { path: /\/catalog\/connections\/[^/]+\/tree\/?$/, params: ['q'] },
  // #877: what Google or Microsoft sends back: the authorization code, the state and its error text.
  {
    path: /\/auth\/(?:google|microsoft)\/callback\/?$/,
    params: ['code', 'state', 'session_state', 'id_token', 'error', 'error_description', 'error_uri'],
  },
];

export const REDACTED = '[redacted]';

/**
 * The URL (path and query) with sensitive query parameter values replaced by
 * `[redacted]`. Other URLs are returned unchanged. Used by every place that
 * logs or traces a request URL: the Fastify request logger, the HTTP logging
 * interceptor, the exception filter and the OpenTelemetry HTTP hook.
 */
export function redactUrl(url: string | undefined | null): string {
  if (!url) return url ?? '';
  const q = url.indexOf('?');
  if (q < 0) return url;
  const path = url.slice(0, q);
  const rule = SENSITIVE_QUERY_PARAMS.find((r) => r.path.test(path));
  if (!rule) return url;
  const hashAt = url.indexOf('#', q);
  const query = url.slice(q + 1, hashAt < 0 ? undefined : hashAt);
  const redacted = query
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      const rawName = eq < 0 ? pair : pair.slice(0, eq);
      let name = rawName;
      try {
        name = decodeURIComponent(rawName.replace(/\+/g, ' '));
      } catch {
        // keep the raw name
      }
      return rule.params.includes(name) ? `${rawName}=${REDACTED}` : pair;
    })
    .join('&');
  return `${path}?${redacted}`;
}

/**
 * Fastify request logger options: the default request serializer with the
 * URL redacted (`incoming request` lines carry `req.url`).
 */
export const FASTIFY_LOGGER_OPTIONS = {
  serializers: {
    req(req: {
      method?: string;
      url?: string;
      host?: string;
      hostname?: string;
      socket?: { remoteAddress?: string; remotePort?: number };
    }) {
      return {
        method: req.method,
        url: redactUrl(req.url),
        host: req.host ?? req.hostname,
        remoteAddress: req.socket?.remoteAddress,
        remotePort: req.socket?.remotePort,
      };
    },
  },
};
