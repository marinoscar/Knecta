/**
 * Single-source models as they were stored before #639. The expected 0.1.1
 * exports and model hashes beside this file were produced by the code of the
 * commit before #639, from exactly these inputs.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { buildOsiModel } from '../../../benchmarks/packs/knecta-fixture/osi-model';
import { shopModel, field } from '../../elements/__tests__/fixtures';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { validateAndFixModel } from '../../agent/validation/structural-validator';

const api = join(__dirname, '../../../..');
const yamlFile = (path: string): any => load(readFileSync(join(api, path), 'utf8'));

/** `source` forms that are not a plain `database.schema.table`. */
function oddSources(): any {
  const ds = (name: string, source: string) => ({ name, source, fields: [field(`${name}_id`)] });
  return {
    semantic_model: [
      {
        name: 'odd',
        datasets: [
          ds('two', 'public.orders'),
          ds('one', 'orders'),
          ds('quoted', '"My DB"."Sales"."Order Lines"'),
          ds('brackets', '[db].[dbo].[t]'),
          ds('query', 'SELECT a.b FROM x.y.z'),
          ds('dotted', 'db.public.order.items'),
          ds('spaces', 'db.public.Order Lines'),
        ],
      },
    ],
  };
}

export function singleSourceModels(): Record<string, unknown> {
  const prepared = (raw: any) => {
    validateAndFixModel(raw);
    return checkOssieDocument(raw).document;
  };
  return {
    shop: shopModel(),
    'shop-stored': prepared(shopModel()),
    'knecta-fixture': prepared(buildOsiModel()),
    'odd-sources': oddSources(),
    'tpcds-0.1.1': yamlFile('src/semantic-models/agent/osi/__tests__/fixtures/ossie-0.1.1-tpcds-example.yaml'),
  };
}
