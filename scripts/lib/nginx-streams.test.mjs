// The development proxy (infra/nginx/nginx.conf) and the deployed one
// (infra/deploy/knecta.conf) must treat every event stream the same: unbuffered,
// with the same timeouts. A stream missing from one is cut off only there (#818).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** The regex location that serves a path, with the directives that matter to a stream. */
function streamSettings(conf, path) {
  const locations = [...conf.matchAll(/^[ \t]*location ~ (\S+) \{([^{}]*)\}/gm)];
  const [, , body] = locations.find(([, pattern]) => new RegExp(pattern).test(path)) ?? [];
  if (body === undefined) return null;
  return Object.fromEntries(
    ['proxy_buffering', 'proxy_cache', 'proxy_connect_timeout', 'proxy_send_timeout', 'proxy_read_timeout', 'proxy_http_version'].map(
      (name) => [name, body.match(new RegExp(`^\\s*${name}\\s+([^;]+);`, 'm'))?.[1]],
    ),
  );
}

const STREAMS = [
  '/api/data-imports/runs/0b6f/stream',
  '/api/semantic-models/runs/0b6f/stream',
  '/api/data-agent/chats/0b6f/messages/9c1d/stream',
];

describe('event stream locations of the two nginx files', () => {
  const development = read('infra/nginx/nginx.conf');
  const deployed = read('infra/deploy/knecta.conf');

  for (const path of STREAMS) {
    it(`serve ${path} unbuffered, with the same timeouts`, () => {
      const settings = streamSettings(development, path);
      assert.equal(settings?.proxy_buffering, 'off');
      assert.equal(settings?.proxy_read_timeout, '300s');
      assert.deepEqual(streamSettings(deployed, path), settings);
    });
  }
});
