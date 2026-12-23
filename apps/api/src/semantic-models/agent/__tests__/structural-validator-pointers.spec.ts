import { validateAndFixModel } from '../validation/structural-validator';
import { expr, shopModel } from '../../elements/__tests__/fixtures';

/** #620: every fatal issue has a JSON pointer, for an editor that marks its place. */
describe('validateAndFixModel: fatalProblems', () => {
  const at = '/semantic_model/0';
  const problems = (change: (def: any) => void) => {
    const model = shopModel();
    change(model.semantic_model[0]);
    const result = validateAndFixModel(model);
    expect(result.fatalProblems).toHaveLength(result.fatalIssues.length);
    result.fatalProblems.forEach((p, i) => expect(result.fatalIssues[i].endsWith(p.message.replace(/^"\w+" of "\w+": /, ''))).toBe(true));
    return result.fatalProblems.map((p) => p.pointer);
  };

  it('a valid model has none', () => {
    expect(problems(() => undefined)).toEqual([]);
  });

  it('points at the root', () => {
    expect(validateAndFixModel({}).fatalProblems.map((p) => p.pointer)).toEqual(['/semantic_model']);
  });

  it.each([
    ['model name', (d: any) => delete d.name, `${at}/name`],
    ['no datasets', (d: any) => (d.datasets = []), `${at}/datasets`],
    ['dataset name', (d: any) => (d.datasets[2].name = ''), `${at}/datasets/2/name`],
    ['duplicate dataset', (d: any) => (d.datasets[2].name = 'orders'), `${at}/datasets/2/name`],
    ['dataset source', (d: any) => delete d.datasets[2].source, `${at}/datasets/2/source`],
    ['no fields', (d: any) => (d.datasets[2].fields = []), `${at}/datasets/2/fields`],
    ['field not an object', (d: any) => d.datasets[2].fields.push(null), `${at}/datasets/2/fields/2`],
    ['field name', (d: any) => delete d.datasets[2].fields[1].name, `${at}/datasets/2/fields/1/name`],
    ['duplicate field', (d: any) => (d.datasets[2].fields[1].name = 'note_id'), `${at}/datasets/2/fields/1/name`],
    ['dialect entry', (d: any) => (d.datasets[2].fields[0].expression.dialects[0] = null), `${at}/datasets/2/fields/0/expression/dialects/0`],
    ['dialect expression', (d: any) => (d.datasets[2].fields[0].expression.dialects[0].expression = ''), `${at}/datasets/2/fields/0/expression/dialects/0/expression`],
    ['primary key list', (d: any) => (d.datasets[0].primary_key = 'x'), `${at}/datasets/0/primary_key`],
    ['primary key column', (d: any) => (d.datasets[0].primary_key = ['customer_id', 'nope']), `${at}/datasets/0/primary_key/1`],
    ['relationship name', (d: any) => delete d.relationships[0].name, `${at}/relationships/0/name`],
    ['relationship from', (d: any) => (d.relationships[0].from = 'nope'), `${at}/relationships/0/from`],
    ['relationship to', (d: any) => delete d.relationships[0].to, `${at}/relationships/0/to`],
    ['from column', (d: any) => (d.relationships[0].from_columns = ['nope']), `${at}/relationships/0/from_columns/0`],
    ['to column', (d: any) => (d.relationships[0].to_columns = [5]), `${at}/relationships/0/to_columns/0`],
    ['metric name', (d: any) => (d.metrics[1].name = 'total_revenue'), `${at}/metrics/1/name`],
    ['metric expression', (d: any) => delete d.metrics[1].expression, `${at}/metrics/1/expression`],
    ['metric dialects', (d: any) => (d.metrics[1].expression = { dialects: [] }), `${at}/metrics/1/expression/dialects`],
  ])('%s', (_name, change, pointer) => {
    expect(problems(change as (d: any) => void)).toContain(pointer);
  });

  it('keeps the words of fatalIssues', () => {
    const model = shopModel();
    model.semantic_model[0].metrics.push({ name: 'total_revenue', expression: expr('1') });
    expect(validateAndFixModel(model).fatalIssues).toEqual(['Metric[3] "total_revenue": duplicate metric name "total_revenue"']);
  });
});
