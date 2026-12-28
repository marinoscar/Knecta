import { ConflictException } from '@nestjs/common';
import { WorkbookError } from '../../common/excel/workbook.types';
import { ExcelJobError, excelJobCodeOf, excelJobSteps } from '../excel-job';

describe('Excel job steps and codes', () => {
  it.each([
    ['export', false, ['read_content', 'write_workbook', 'store_file']],
    ['export', true, ['read_content', 'write_workbook', 'store_file']],
    ['check', false, ['read_file', 'check_rows', 'check_document', 'look_up_tables', 'compare']],
    ['check', true, ['read_file', 'check_rows', 'check_document', 'compare']],
    ['import', false, ['read_file', 'check_document', 'look_up_tables', 'save']],
    ['import', true, ['read_file', 'check_document', 'save', 'update_graph']],
  ] as const)('%s (ontology: %s)', (kind, ontology, keys) => {
    expect(excelJobSteps(kind, ontology).initial().map(({ key }) => key)).toEqual(keys);
  });

  it('takes the percentage from the weights', () => {
    const definition = excelJobSteps('export', false);
    const steps = definition.initial().map((step) => (step.key === 'read_content' ? { ...step, state: 'done' as const } : step));
    expect(definition.percent('running', steps)).toBe(25);
    const writing = steps.map((step) => (step.key === 'write_workbook' ? { ...step, state: 'running' as const, done: 1, total: 2 } : step));
    expect(definition.percent('running', writing)).toBe(57);
  });

  it('tells the code of what the work threw', () => {
    const conflict = (code: string) => new ConflictException({ code, message: 'x' });
    expect(excelJobCodeOf(new ExcelJobError('import_refused'))).toBe('import_refused');
    expect(excelJobCodeOf(new WorkbookError('workbook_too_large'))).toBe('workbook_too_large');
    expect(excelJobCodeOf(conflict('SEMANTIC_MODEL_DELETING'))).toBe('subject_deleting');
    expect(excelJobCodeOf(conflict('ONTOLOGY_DELETING'))).toBe('subject_deleting');
    expect(excelJobCodeOf(conflict('MODEL_VERSION_STALE'))).toBe('version_stale');
    expect(excelJobCodeOf(conflict('LAYER_VERSION_STALE'))).toBe('version_stale');
    expect(excelJobCodeOf(conflict('constructor'))).toBe('internal');
    expect(excelJobCodeOf(new Error('secret'))).toBe('internal');
  });
});
