import { SemanticModelsService } from '../../semantic-models.service';

/** The text `GET /:id/export` sends for a stored model, the database faked. */
export async function exportBody(model: unknown, format: 'yaml' | 'json', spec: '0.1.1' | '0.3' = '0.1.1'): Promise<string> {
  const row = {
    id: 'm1',
    name: 'Shop',
    model,
    connectionId: 'c1',
    databaseName: 'db',
    connection: { name: 'c', dbType: 'postgresql' },
    sources: [{ key: 'c-db', connectionId: 'c1', databaseName: 'db', connection: { name: 'c', dbType: 'postgresql' } }],
  };
  const prisma = {
    semanticModel: { findUnique: async () => row },
    semanticModelRun: { findFirst: async () => null, findMany: async () => [] },
  };
  return (await new SemanticModelsService(prisma as never).exportDocument('m1', { format, spec })).body;
}
