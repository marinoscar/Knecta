/**
 * SMS.1 (#460): the run instructions built from the generation context, and
 * the prompts that read them. Without a context every prompt is byte-identical
 * to a run without the feature.
 */
import { effectiveRunInstructions, normalizeGenerationContext } from '../generation-context';
import { createRegenerationRunSchema } from '../../dto/create-regeneration-run.dto';
import { updateGenerationContextSchema } from '../../dto/generation-context.dto';
import { batchColumns, buildDescribeDatasetPrompt } from '../../agent/prompts/describe-dataset-prompt';
import { buildGenerateRelationshipsPrompt } from '../../agent/prompts/generate-relationships-prompt';
import { buildProposeMetricsPrompt } from '../../agent/prompts/propose-metrics-prompt';
import { buildVerifierPrompt } from '../../agent/prompts/verify-prompt';
import type { TableProfile } from '../../agent/profile/table-profile';

const profile: TableProfile = {
  table: 'public.orders',
  schema: 'public',
  name: 'orders',
  status: 'profiled',
  comment: null,
  rowCountEstimate: 10,
  sampledRows: 10,
  sampleRowsLimit: 1000,
  columns: [
    {
      name: 'id', dataType: 'integer', kind: 'numeric', isPrimaryKey: true, isNullable: false, comment: null,
      status: 'profiled', distinctCount: 10, emptyCount: 0, emptyShare: 0, isUnique: true, allEmpty: false,
      min: '1', max: '10', dateFormat: null, sampleValues: [],
    } as any,
  ],
  foreignKeys: [],
  declaredUniqueKeys: [],
  uniqueKeyCandidates: [],
  warehouseQueries: 1,
};

/** The four prompts that read the run instructions, built with `instructions`. */
function prompts(instructions: string | undefined): string[] {
  const withInstructions = instructions === undefined ? {} : { instructions };
  return [
    buildDescribeDatasetPrompt({ profile, databaseName: 'shop', modelName: 'Shop', batch: batchColumns(profile.columns, 40)[0], ...withInstructions }),
    buildGenerateRelationshipsPrompt({
      modelName: 'Shop', databaseName: 'shop',
      datasetSummaries: [{ name: 'orders', source: 'shop.public.orders', primaryKey: ['id'], columns: ['id'] } as any],
      candidates: [], ...withInstructions,
    }),
    buildProposeMetricsPrompt({ modelName: 'Shop', datasets: [{ name: 'orders', fields: [{ name: 'id', flags: [] }] }], relationships: [], maxMetrics: 5, ...withInstructions }),
    buildVerifierPrompt({ modelName: 'Shop', view: { datasets: [] }, knownIssues: [], ...withInstructions }),
  ];
}

describe('normalizeGenerationContext', () => {
  it('keeps the text as written and turns blank text into null', () => {
    expect(normalizeGenerationContext('  Fiscal year starts in July.  ')).toBe('  Fiscal year starts in July.  ');
    expect(normalizeGenerationContext('')).toBeNull();
    expect(normalizeGenerationContext('   \n ')).toBeNull();
    expect(normalizeGenerationContext(null)).toBeNull();
    expect(normalizeGenerationContext(undefined)).toBeNull();
  });
});

describe('effectiveRunInstructions', () => {
  it('returns the one-off instructions unchanged without a context', () => {
    expect(effectiveRunInstructions(null, undefined)).toBeUndefined();
    expect(effectiveRunInstructions('', undefined)).toBeUndefined();
    expect(effectiveRunInstructions('  ', ' Keep labels short ')).toBe(' Keep labels short ');
    expect(effectiveRunInstructions(null, null)).toBeUndefined();
  });

  it('puts the context first, then the instructions, separated by a blank line', () => {
    expect(effectiveRunInstructions('Fiscal year starts in July.', 'Keep labels short')).toBe('Fiscal year starts in July.\n\nKeep labels short');
    // The context is never trimmed; the one-off instructions are
    expect(effectiveRunInstructions(' Fiscal year starts in July. ', undefined)).toBe(' Fiscal year starts in July. ');
    expect(effectiveRunInstructions('Fiscal year starts in July.', '   ')).toBe('Fiscal year starts in July.');
    expect(effectiveRunInstructions('Fiscal year starts in July.', '  Keep labels short ')).toBe('Fiscal year starts in July.\n\nKeep labels short');
  });
});

describe('prompts with the generation context', () => {
  it('are byte-identical to a run without the feature when the context is empty', () => {
    const before = prompts(undefined);
    expect(prompts(effectiveRunInstructions(null, undefined))).toEqual(before);
    expect(prompts(effectiveRunInstructions('', undefined))).toEqual(before);
    expect(prompts(effectiveRunInstructions('', 'Keep labels short'))).toEqual(prompts('Keep labels short'));
  });

  it('carry the context and the instructions in the block the instructions use', () => {
    const combined = effectiveRunInstructions('Fiscal year starts in July.', 'Keep labels short')!;
    for (const prompt of prompts(combined)) {
      expect(prompt).toContain('Fiscal year starts in July.\n\nKeep labels short');
    }
    expect(prompts(combined)).toEqual(prompts('Fiscal year starts in July.\n\nKeep labels short'));
  });
});

describe('request schemas', () => {
  it('PUT context: no length limit, empty allowed, nothing else', () => {
    expect(updateGenerationContextSchema.safeParse({ context: 'x'.repeat(500_000) }).success).toBe(true);
    expect(updateGenerationContextSchema.safeParse({ context: '' }).success).toBe(true);
    expect(updateGenerationContextSchema.safeParse({}).success).toBe(false);
    expect(updateGenerationContextSchema.safeParse({ context: 'a', extra: 1 }).success).toBe(false);
  });

  it('regeneration: contextMode defaults to model; override needs context; saveContext only with override', () => {
    const base = { scope: 'failed_tables' };
    const parsed = createRegenerationRunSchema.parse(base);
    expect(parsed).toMatchObject({ contextMode: 'model', saveContext: false });
    expect(parsed.context).toBeUndefined();
    expect(createRegenerationRunSchema.safeParse({ ...base, contextMode: 'override' }).success).toBe(false);
    expect(createRegenerationRunSchema.safeParse({ ...base, contextMode: 'override', context: '' }).success).toBe(true);
    expect(createRegenerationRunSchema.safeParse({ ...base, contextMode: 'override', context: 'x', saveContext: true }).success).toBe(true);
    expect(createRegenerationRunSchema.safeParse({ ...base, context: 'x' }).success).toBe(false);
    expect(createRegenerationRunSchema.safeParse({ ...base, saveContext: true }).success).toBe(false);
    expect(createRegenerationRunSchema.safeParse({ ...base, contextMode: 'override', context: 'x'.repeat(500_000) }).success).toBe(true);
    expect(createRegenerationRunSchema.safeParse({ ...base, instructions: 'x'.repeat(500_000) }).success).toBe(true);
  });
});
