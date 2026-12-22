/**
 * SMQ.20 (#483): a concept's domain (`knecta:domain`) is display and grouping
 * only. It never reaches the Data Agent's context pack, the "Business terms"
 * prompt block or the Standard-mode grounding. (Deep research's concept tools
 * show a domain label to the scope stage: that is separate and pre-dates #483.)
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildBusinessTermsPack, matchBusinessTerms, type BusinessTermsCatalog } from './business-terms';
import { semanticContextFromPack } from '../../data-agent/agent/utils/semantic-context-from-pack';

const DOMAIN = 'ZZ-SECRET-DOMAIN';

describe('a concept domain stays out of the context pack (SMQ.20)', () => {
  const catalog = {
    concepts: [
      {
        name: 'Customer',
        type: 'entity',
        displayName: 'Customer',
        description: 'A buyer.',
        synonyms: ['client'],
        status: 'mapped',
        mapsTo: ['customers'],
        // Even if a row carried them, none of these may be copied into the pack
        domain: DOMAIN,
        annotations: { 'knecta:domain': DOMAIN },
      },
    ],
    relationships: [],
  } as unknown as BusinessTermsCatalog;

  it('buildBusinessTermsPack copies no domain', () => {
    const pack = buildBusinessTermsPack(matchBusinessTerms('client', catalog), catalog, 10000);
    expect(pack.concepts).toHaveLength(1);
    expect(JSON.stringify(pack)).not.toContain(DOMAIN);
    expect(Object.keys(pack.concepts[0]).sort()).toEqual(['description', 'displayName', 'mapsTo', 'matchedBy', 'name', 'status', 'synonyms']);
  });

  it('the semantic context built from the pack carries no domain', () => {
    const pack = buildBusinessTermsPack(matchBusinessTerms('client', catalog), catalog, 10000);
    const ctx = semanticContextFromPack({ concepts: pack.concepts, conceptRelationships: pack.conceptRelationships, valueMatches: [], metrics: [], model: null } as any);
    expect(JSON.stringify(ctx)).not.toContain(DOMAIN);
  });

  it.each([
    'src/ontologies/grounding/business-terms.ts',
    'src/ontologies/grounding/business-terms.reader.ts',
    'src/ontologies/grounding/grounding.service.ts',
    'src/ontologies/grounding/grounding.types.ts',
    'src/data-agent/agent/prompts/metrics.prompt.ts',
    'src/data-agent/agent/utils/semantic-context-from-pack.ts',
  ])('%s never reads or names a domain', (file) => {
    const text = readFileSync(join(__dirname, '../../..', file), 'utf8');
    expect(text).not.toMatch(/knecta:domain|\.domain\b|\bdomain:|\bdomains?\b/i);
  });
});
