import * as yaml from 'js-yaml';
import { planSources } from '../../../semantic-models/interchange/file-sources';
import { missingQuestions, modelDocument, SAMPLE, SAMPLE_DATABASE, sampleQuestions, SOURCE_KEY } from '../kit';
import { MAX_FILE_BYTES, TABLES } from '../tables';

describe('the Adventure Works sample', () => {
  it('has the facts it states', () => {
    const [model] = (yaml.load(modelDocument()) as any).semantic_model;
    expect(SAMPLE).toMatchObject({ tables: 13, datasets: model.datasets.length, questions: sampleQuestions().length, downloadHost: 'raw.githubusercontent.com' });
    expect(model.relationships).toHaveLength(12);
    expect(model.metrics).toHaveLength(12);
    expect(SAMPLE.downloadBytes).toBeLessThan(TABLES.length * MAX_FILE_BYTES);
  });

  it('names our database everywhere, and every source has a connection', () => {
    const text = modelDocument();
    expect(text).not.toMatch(/(?<!knecta_sample_)adventureworks\./);
    const source = { connectionId: 'c1', database: SAMPLE_DATABASE };
    const plan = planSources(yaml.load(text) as Record<string, unknown>, { sourceMap: { [SAMPLE_DATABASE]: source, [SOURCE_KEY]: source } } as any);
    expect(plan.unmapped).toEqual([]);
    expect(plan.severalDatabases).toEqual([]);
    expect(new Set(plan.targets.map((t) => t.connectionId))).toEqual(new Set(['c1']));
  });

  it('finds the questions that are missing, whatever their case', () => {
    const all = sampleQuestions();
    expect(new Set(all.map((q) => q.question.toLowerCase())).size).toBe(40);
    expect(missingQuestions([])).toHaveLength(40);
    expect(missingQuestions([{ question: ` ${all[0].question.toUpperCase()} ` }, { question: 'Another?' }])).toEqual(all.slice(1));
  });
});
