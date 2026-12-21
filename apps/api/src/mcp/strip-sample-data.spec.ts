import * as yaml from 'js-yaml';
import { stripSampleData } from './mcp-server.service';
import { readKnectaExtension } from '../semantic-models/agent/osi/knecta-extensions';

describe('stripSampleData', () => {
  it('removes sample values from ai_context and from the Knecta extension (SMQ.4)', () => {
    const dataset = {
      name: 'orders',
      fields: [
        { name: 'status', ai_context: { synonyms: [], sample_data: ['open'] } },
        {
          name: 'region',
          custom_extensions: [
            { vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: 'text', sample_data: ['West'] } }) },
            { vendor_name: 'DBT', data: '{"sample_data":"kept"}' },
          ],
        },
      ],
    };
    const out = yaml.load(stripSampleData(yaml.dump(dataset))) as any;
    expect(out.fields[0].ai_context).toEqual({ synonyms: [] });
    expect(readKnectaExtension(out.fields[1])).toEqual({ data_type: 'text' });
    expect(out.fields[1].custom_extensions[1]).toEqual({ vendor_name: 'DBT', data: '{"sample_data":"kept"}' });
    expect(JSON.stringify(out)).not.toContain('West');
  });
});
