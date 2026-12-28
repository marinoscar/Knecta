/** A safe file name stem: letters, digits, dot, dash and underscore. */
function exportFileStem(name: string): string {
  const stem = name.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|_+$/g, '');
  return stem.length > 0 ? stem.slice(0, 120) : 'semantic_model';
}

/**
 * The file name of a semantic model's export: `<name>.yaml` for the stored
 * 0.1.1 shape, `<name>.ossie-0.3.yaml` for 0.3, `<name>.xlsx` for the
 * workbook. `modelName` is the name of
 * the model's row. The download and the `semantic_model_ref` of an exported
 * ontology mapping both use it.
 */
export function semanticModelExportFileName(modelName: string, spec: '0.1.1' | '0.3', format: 'yaml' | 'json' | 'xlsx'): string {
  return `${exportFileStem(modelName)}${spec === '0.3' ? '.ossie-0.3' : ''}.${format}`;
}
