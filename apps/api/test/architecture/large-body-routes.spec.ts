/**
 * SMC.7 (#642): nginx and the API must name the same routes as taking a large
 * body. A route marked `@AcceptsLargeBody()` that nginx does not list would be
 * cut off at its default limit; one that nginx lists and the API does not mark
 * would be refused by the API.
 */
import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

const SRC = resolve(__dirname, '../../src');
const NGINX = resolve(__dirname, '../../../../infra/nginx/nginx.conf');
const WRITES = [RequestMethod.POST, RequestMethod.PUT, RequestMethod.PATCH];

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllerFiles(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

interface Route {
  method: RequestMethod;
  path: string;
  /** `largeBody` of the route: true for the 20 MB limit, a number for one of its own. */
  large: true | number | undefined;
}

function routes(): Route[] {
  const found: Route[] = [];
  for (const file of controllerFiles(SRC)) {
    for (const exported of Object.values(require(file))) {
      if (typeof exported !== 'function' || !Reflect.hasMetadata(PATH_METADATA, exported)) continue;
      const base = Reflect.getMetadata(PATH_METADATA, exported) as string;
      for (const name of Object.getOwnPropertyNames(exported.prototype)) {
        const handler = Object.getOwnPropertyDescriptor(exported.prototype, name)?.value;
        if (typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) continue;
        const path = `/api/${base}/${Reflect.getMetadata(PATH_METADATA, handler)}`.replace(/\/+/g, '/').replace(/\/$/, '');
        const large = Reflect.getMetadataKeys(handler)
          .map((key) => Reflect.getMetadata(key, handler)?.largeBody)
          .find((value) => value !== undefined);
        found.push({ method: Reflect.getMetadata(METHOD_METADATA, handler), path: path.replace(/:\w+/g, 'some-id'), large });
      }
    }
  }
  return found;
}

describe('routes that take a large body', () => {
  const nginx = readFileSync(NGINX, 'utf8');
  const location = nginx.match(/location ~ (\S+) \{\s*client_max_body_size 20m;/);
  const all = routes();

  it('nginx has one 20 MB location', () => {
    expect(location).not.toBeNull();
    expect(nginx.match(/client_max_body_size 20m;/g)).toHaveLength(1);
  });

  const writes = all.filter((r) => WRITES.includes(r.method));
  const name = (r: Route) => `${RequestMethod[r.method]} ${r.path}`;

  it('are the same seventeen in nginx and in the API', () => {
    const listed = new RegExp(location![1]);
    const marked = writes.filter((r) => r.large === true);
    expect(marked.map(name).sort()).toEqual(writes.filter((r) => listed.test(r.path)).map(name).sort());
    expect(marked).toHaveLength(17);
    expect(all.filter((r) => r.large && !WRITES.includes(r.method))).toEqual([]);
  });

  it('the context file upload has a location of its own with the size the API takes (#1337)', () => {
    const own = [...nginx.matchAll(/location ~ (\S+) \{\s*client_max_body_size (\d+)m;/g)].filter((m) => m[2] !== '20');
    expect(own.map((m) => m[2])).toEqual(['52']);
    const listed = new RegExp(own[0][1]);
    const sized = writes.filter((r) => typeof r.large === 'number');

    // Of a model and of a draft (#1340)
    expect(sized.map(name).sort()).toEqual(['POST /api/semantic-models/drafts/some-id/context/files', 'POST /api/semantic-models/some-id/context/files']);
    expect(writes.filter((r) => listed.test(r.path)).map(name).sort()).toEqual(sized.map(name).sort());
    for (const route of sized) {
      expect(route.large).toBe(Number(own[0][2]) * 1024 * 1024);
      // Not also in the 20 MB location, of which nginx would take only one
      expect(new RegExp(location![1]).test(route.path)).toBe(false);
    }
  });
});
