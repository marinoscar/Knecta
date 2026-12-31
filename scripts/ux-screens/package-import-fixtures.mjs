// #1514: "Import a complete package" (mocks 16 and 21 to 24 of from-connection-to-answer). Made-up names only.

export function packageImportShots({ ago, openNewOntology, businessFirst }) {
  const connection = (id, name) => ({ id, name, description: null, dbType: 'postgresql', databaseName: 'purchasing', capabilities: { discovery: true }, access: { level: 'use', owner: null } });
  const CONNECTIONS = [connection('pk-c1', 'Purchasing warehouse'), connection('pk-c2', 'Finance reporting')];
  const SOURCES = [
    { name: 'purchasing', databases: ['purchasing'], tables: 7, connectionName: 'Purchasing warehouse', dbType: 'postgresql' },
    { name: 'finance', databases: ['purchasing'], tables: 4, connectionName: 'Finance reporting', dbType: 'postgresql' },
  ];
  const sourceMap = { purchasing: { connectionId: 'pk-c1', database: 'purchasing' }, finance: { connectionId: 'pk-c2', database: 'purchasing' } };
  const manifest = {
    exportedAt: '2026-12-30T18:20:00Z',
    ontology: { name: 'Supplier management', layerVersion: 3, concepts: 4 },
    semanticModel: { name: 'Procurement', tables: 11, sources: SOURCES.map((s) => ({ key: s.name, connectionName: s.connectionName, dbType: s.dbType, databaseName: 'purchasing', tables: s.tables })) },
    notIncluded: [],
  };
  const progress = (phase, status, steps, extra) => ({
    kind: `ontology_package_${phase}`, status, percent: status === 'completed' ? 100 : 38, stepCount: steps.length,
    stepIndex: Math.max(1, steps.findIndex((s) => s[1] === 'running' || s[1] === 'failed') + 1),
    steps: steps.map(([key, state, done = null, total = null]) => ({ key, state, done, total, errorCode: null })),
    startedAt: ago(0.25), finishedAt: status === 'running' ? null : ago(0.02), updatedAt: ago(0.02), startedBy: null, errorCode: null,
    canCancel: status === 'running', canRetry: false, ...extra,
  });
  const pkg = (over) => ({
    packageId: 'pk-1', fileName: 'supplier-management.knecta.zip', hasFile: true, phase: 'read', status: 'completed', errorCode: null,
    progress: progress('read', 'completed', [['open_package', 'done'], ['check_files', 'done'], ['check_content', 'done']]),
    manifest, problems: [], sourceNames: SOURCES, links: { total: 4, fit: 4, notFitting: [] }, choices: null, check: null,
    linksLeftOut: [], semanticModelId: null, ontologyId: null, canContinue: false, createdAt: ago(3), updatedAt: ago(0.02), ...over,
  });
  const choices = { ontologyName: 'Supplier management', modelName: 'Procurement', sourceMap };
  const result = (id, name, key, tables) => ({ sourceKey: key, connectionId: id, connectionName: name, status: 'checked', code: null, tables, found: tables, missing: [], unchecked: [] });
  const passed = { passed: true, checkedAt: ago(1), sources: [result('pk-c1', 'Purchasing warehouse', 'purchasing', 7), result('pk-c2', 'Finance reporting', 'finance', 4)], problems: [], warnings: [], links: { total: 4, fit: 4, notFitting: [] } };
  const checked = (over) => pkg({ phase: 'check', progress: progress('check', 'completed', [['look_up_tables', 'done'], ['check_model', 'done'], ['check_links', 'done']]), choices, check: passed, ...over });
  const IMPORT = (states) => ['create_model', 'create_ontology', 'import_concepts', 'connect_data', 'link_concepts'].map((k, i) => [k, states[i], k === 'create_model' ? 11 : k === 'import_concepts' ? 4 : null, null]);

  const shot = (name, data, extra = {}) => ({
    name: `package-${name}`, path: '/ontologies/import/pk-1', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 2000,
    mock: (method, path) => {
      const json = (body, status = 200) => ({ status, json: { data: body } });
      if (/\/ontologies\/packages\/pk-1$/.test(path)) return data === null ? { status: 404, json: { code: 'PACKAGE_NOT_FOUND', message: 'No package found' } } : json(data);
      if (/\/catalog\/connections$/.test(path)) return json(CONNECTIONS);
      if (/\/catalog\/connections\/[^/]+\/tree$/.test(path)) return json({ items: [{ name: 'purchasing', default: true }], total: 1, page: 1, pageSize: 100, totalPages: 1, listing: { status: 'complete' } });
      return undefined;
    },
    ...extra,
  });

  return [
    shot('choose', pkg({})),
    shot('checked', checked({})),
    shot('checking', checked({ status: 'running', check: null, progress: progress('check', 'running', [['look_up_tables', 'running', 7, 11], ['check_model', 'waiting'], ['check_links', 'waiting']]) })),
    shot('importing', checked({ phase: 'import', status: 'running', progress: progress('import', 'running', IMPORT(['done', 'done', 'done', 'running', 'waiting']), { percent: 58, startedAt: ago(1.2) }) })),
    shot('stopped', checked({ phase: 'import', status: 'stopped', errorCode: 'PACKAGE_BUILD_FAILED', canContinue: true, ontologyId: 'o-supply', semanticModelId: 'm-1', progress: progress('import', 'stopped', IMPORT(['done', 'done', 'done', 'failed', 'waiting']), { percent: 58 }) })),
    shot('done', checked({ phase: 'import', status: 'completed', hasFile: false, ontologyId: 'o-supply', semanticModelId: 'm-1', progress: progress('import', 'completed', IMPORT(['done', 'done', 'done', 'done', 'done']), { startedAt: ago(1.82), finishedAt: ago(0.02) }) })),
    shot('not-read', pkg({ status: 'failed', errorCode: 'PACKAGE_INVALID', hasFile: false, problems: [{ document: 'ontology', severity: 'error', code: 'shape', message: 'The concept “Supplier” has no name.', path: '/concepts/0' }] })),
    {
      name: 'ontology-new-package', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['dark'], respond: businessFirst.respond,
      action: async (p) => {
        await openNewOntology(p);
        await p.getByRole('radio', { name: /From a file/ }).click();
        await p.getByRole('button', { name: 'Knecta package' }).click();
        await p.locator('input[type="file"]').setInputFiles({ name: 'supplier-management.knecta.zip', mimeType: 'application/zip', buffer: Buffer.alloc(48 * 1024) });
        await p.waitForTimeout(400);
      },
    },
  ];
}
