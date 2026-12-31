import { OntologyPackageImportService } from '../ontology-package-import.service';

describe('OntologyPackageImportService.view', () => {
  it('counts the file only after the row was read', async () => {
    const calls: string[] = [];
    const prisma = {
      ontologyPackageImport: {
        findFirst: async () => {
          await new Promise((resolve) => setImmediate(resolve));
          calls.push('row read');
          return { id: 'p', phase: 'check', status: 'failed', steps: [], createdAt: new Date(), checkedAt: null, startedAt: new Date(), finishedAt: new Date(), updatedAt: new Date(), cancelRequestedAt: null, user: null };
        },
        count: async () => {
          calls.push('file counted');
          return 0;
        },
      },
    };
    const service = Object.assign(Object.create(OntologyPackageImportService.prototype), { prisma }) as OntologyPackageImportService;

    await expect(service.view('p', 'u')).resolves.toMatchObject({ status: 'failed', hasFile: false });

    expect(calls).toEqual(['row read', 'file counted']);
  });
});
