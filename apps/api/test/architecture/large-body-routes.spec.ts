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
  large: boolean;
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
        const large = Reflect.getMetadataKeys(handler).some((key) => Reflect.getMetadata(key, handler)?.largeBody === true);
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

  it('are the same seven in nginx and in the API', () => {
    const listed = new RegExp(location![1]);
    const writes = all.filter((r) => WRITES.includes(r.method));
    const name = (r: Route) => `${RequestMethod[r.method]} ${r.path}`;
    expect(writes.filter((r) => r.large).map(name).sort()).toEqual(writes.filter((r) => listed.test(r.path)).map(name).sort());
    expect(writes.filter((r) => r.large)).toHaveLength(7);
    expect(all.filter((r) => r.large && !WRITES.includes(r.method))).toEqual([]);
  });
});
