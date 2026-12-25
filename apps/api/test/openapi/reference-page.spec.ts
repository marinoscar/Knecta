import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import request from 'supertest';
import { PAT_SCHEME } from '../../src/openapi/api-credentials';
import { ApiDocsService } from '../../src/openapi/api-docs.service';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { REFERENCE_ASSETS } from '../../src/openapi/reference-page';
import { setupApiDocs } from '../../src/openapi/setup-api-docs';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';

const VENDOR_DIR = join(__dirname, '../../vendor/scalar-api-reference');
const VENDOR = JSON.parse(readFileSync(join(VENDOR_DIR, 'vendor.json'), 'utf8'));

describe('API reference page (#809)', () => {
  let context: TestContext;
  let html: request.Response;
  let init: request.Response;
  let styles: request.Response;

  beforeAll(async () => {
    context = await createTestApp({
      configure: (app) => {
        jest.spyOn(app.get(ApiDocsService, { strict: false }), 'isEnabled').mockResolvedValue(true);
        setupApiDocs(app);
      },
    });
    const get = (path: string) => request(context.app.getHttpServer()).get(path).expect(200);
    html = await get('/api/docs');
    init = await get(REFERENCE_ASSETS.init);
    styles = await get(REFERENCE_ASSETS.styles);
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  /** The arguments the init script calls the browser file with. */
  function createCall() {
    const createApiReference = jest.fn();
    runInNewContext(init.text, {
      Scalar: { createApiReference },
      window: { location: { origin: 'https://knecta.example.com' } },
    });
    expect(createApiReference).toHaveBeenCalledTimes(1);
    const [target, config] = createApiReference.mock.calls[0];
    return { target, config: JSON.parse(JSON.stringify(config)) };
  }

  it('allows its own origin only', () => {
    const policy = Object.fromEntries(
      html.headers['content-security-policy'].split('; ').map((directive: string) => {
        const [name, ...sources] = directive.split(' ');
        return [name, sources.join(' ')];
      }),
    );
    expect(policy).toEqual({
      'default-src': "'none'",
      'script-src': "'self'",
      'style-src': "'self' 'unsafe-inline'",
      'img-src': "'self' data:",
      'connect-src': "'self'",
      'font-src': "'self'",
      'object-src': "'none'",
      'base-uri': "'none'",
      'form-action': "'none'",
      'frame-ancestors': "'none'",
    });
    expect(html.headers['x-content-type-options']).toBe('nosniff');
    expect(html.headers['referrer-policy']).toBe('no-referrer');
  });

  it('the page is always checked again, its files are kept for good', () => {
    expect(html.headers['cache-control']).toBe('no-cache');
    for (const asset of [init, styles]) {
      expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    }
    expect(REFERENCE_ASSETS.bundle).toContain(VENDOR.version);
  });

  it('loads files of this API only, and runs no inline script', () => {
    const loaded = [...html.text.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    expect(loaded).toEqual(expect.arrayContaining(Object.values(REFERENCE_ASSETS)));
    for (const address of loaded) expect(address).toMatch(/^\/(?!\/)/);
    expect(html.text).not.toMatch(/<script(?![^>]*\ssrc=)|\son\w+=/);
    for (const { text } of [html, init]) expect(text).not.toMatch(/https?:|\/\/\w/);
    expect(styles.text).not.toMatch(/url\(|@import|@font-face/);
  });

  it('starts one reference, in an element the browser file does not start by itself', () => {
    const { target } = createCall();
    expect(html.text).toContain(`<div id="${target.slice(1)}">`);
    expect(html.text).not.toMatch(/id="api-reference"|data-url|data-configuration/);
  });

  it('keeps the token in memory and uses no service of the vendor', () => {
    const { config } = createCall();
    expect(config).toEqual(
      expect.objectContaining({
        url: '/api/openapi.json',
        servers: [{ url: 'https://knecta.example.com' }],
        authentication: { preferredSecurityScheme: PAT_SCHEME },
        persistAuth: false,
        proxyUrl: '',
        telemetry: false,
        agent: { disabled: true },
        mcp: { disabled: true },
        hideOpenInAiLinks: true,
        hideClientButton: true,
        showDeveloperTools: 'never',
        defaultHttpClient: { targetKey: 'shell', clientKey: 'curl' },
      }),
    );
    expect(Object.values(config.externalUrls)).toEqual(['', '', '', '']);
  });

  it('preselects a scheme the document has', () => {
    const { config } = createCall();
    const schemes = buildOpenApiDocument(context.app).components?.securitySchemes;
    expect(schemes).toHaveProperty(config.authentication.preferredSecurityScheme);
  });

  it('uses the colours of the web app', () => {
    const brand = readFileSync(join(__dirname, '../../../web/src/theme/brand.ts'), 'utf8');
    const colours = new Set(styles.text.match(/#[0-9a-f]{6}\b/g));
    expect(colours.size).toBeGreaterThan(20);
    for (const colour of colours) expect(brand).toContain(colour);
  });

  it('serves the vendored file as published, with its licence beside it', async () => {
    const bundle = await request(context.app.getHttpServer()).get(REFERENCE_ASSETS.bundle).buffer(true).expect(200);
    const sha256 = (content: Buffer | string) => createHash('sha256').update(content).digest('hex');
    expect(sha256(bundle.text)).toBe(VENDOR.sha256['standalone.js']);
    for (const [name, expected] of Object.entries(VENDOR.sha256)) {
      expect([name, sha256(readFileSync(join(VENDOR_DIR, name)))]).toEqual([name, expected]);
    }
    expect(bundle.text).toContain(`@scalar/api-reference ${VENDOR.version}`);
    expect(readFileSync(join(VENDOR_DIR, 'LICENSE'), 'utf8')).toContain('MIT License');
  });
});
