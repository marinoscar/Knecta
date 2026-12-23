/** OD.12 (#580, epic #565): the server copy of the sentences of the diagnosis page. */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { FINDING_CATALOGUE, emptyAffects, type DoctorFindingCode } from '../doctor.types';
import { FINDING_TEXT, findingText, parseLayerNote, treatmentText, verdictText, type FindingTextInput } from '../finding-text';
import { emptyCounts } from '../verdict';

const CODES = Object.keys(FINDING_CATALOGUE).sort() as DoctorFindingCode[];

/** The web's copy (OD.8, #576); absent until that issue is merged. */
const WEB_FILE = join(__dirname, '../../../../../web/src/components/ontologies/doctor/findingText.ts');

const bare = (code: DoctorFindingCode): FindingTextInput => ({
  code,
  severity: FINDING_CATALOGUE[code].defaultSeverity,
  subject: { kind: 'ontology', key: 'ontology' },
  evidence: {},
  concepts: [],
  affects: emptyAffects(),
});

describe('server finding text', () => {
  it('has a sentence for exactly the finding codes', () => {
    expect(Object.keys(FINDING_TEXT).sort()).toEqual(CODES);
  });

  it.each(CODES)('says something about %s without any evidence', (code) => {
    const { title, sentence } = findingText(bare(code));
    for (const text of [title, sentence]) {
      expect(text.trim()).not.toBe('');
      expect(text).not.toMatch(/undefined|null|NaN|\[object/);
    }
  });

  // As the web says it (`needsFullExamination`): a quick check-up only repeats the last result
  it.each(['metric_dry_run_inconclusive', 'relationship_proof_inconclusive', 'verified_query_dry_run_inconclusive', 'examination_incomplete'] as const)(
    'asks for a full examination again for %s',
    (code) => {
      expect(treatmentText({ action: 'rerun_checkup', params: {} }, bare(code))).toBe('Run the full examination again.');
    },
  );

  it('reads no layer note from the prototype', () => {
    expect(parseLayerNote('constructor')).toBeNull();
    expect(parseLayerNote('toString:1')).toBeNull();
  });

  // Runs once the web list is in this tree
  (existsSync(WEB_FILE) ? it : it.skip)('says of acknowledged problems what the web says', () => {
    const source = readFileSync(WEB_FILE, 'utf8');
    const layers = [{ layer: 'warehouse' as const, status: 'issues' as const, checked: 1, openFindings: emptyCounts() }];
    const healthy = verdictText({ verdict: 'healthy', counts: emptyCounts(), affectedConcepts: 0, layers });
    const attention = verdictText({ verdict: 'needs_attention', counts: emptyCounts(), affectedConcepts: 0, layers });

    expect(healthy.title).toBe('No open problems');
    for (const said of [healthy.title, healthy.sentence, attention.title, ...attention.sentence.split(/(?<=there\.) /)]) expect(source).toContain(said);
  });

  // Runs once the web list is in this tree
  (existsSync(WEB_FILE) ? it : it.skip)('has the same codes as the web list', () => {
    const source = readFileSync(WEB_FILE, 'utf8');
    const start = source.search(/const (?:TEXT|FINDING_TEXT)\b/);
    const body = source.slice(start, source.indexOf('\n};', start));
    const webCodes = [...body.matchAll(/^ {2}([a-z][a-z0-9_]*):/gm)].map((m) => m[1]).sort();
    expect(webCodes).toEqual(CODES);
  });
});
