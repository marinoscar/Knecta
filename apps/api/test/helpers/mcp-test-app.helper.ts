import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AccessService } from '../../src/access/access.service';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { NeoGraphService } from '../../src/neo-graph/neo-graph.service';
import { NeoVectorService } from '../../src/neo-graph/neo-vector.service';
import { NeoOntologyService } from '../../src/ontologies/neo-ontology.service';
import { McpAuthGuard } from '../../src/mcp/mcp-auth.guard';
import { McpAuthContext } from '../../src/mcp/mcp-auth.types';
import { McpClock } from '../../src/mcp/mcp-clock';
import { prismaMock } from '../mocks/prisma.mock';
import { openAccess } from './open-access';
import { fakeGraphFence } from './graph-fence';
import { SharedLimitStore } from '../../src/common/shared-limits/shared-limit-store';
import { MemorySharedLimitStore } from './memory-limit-store';

/** Bearer token → MCP auth context, read by the fake guard */
export const mcpTokens = new Map<string, McpAuthContext>();

/**
 * Stands in for track A's McpAuthGuard: maps a bearer token to an
 * McpAuthContext the test registered in `mcpTokens`.
 */
@Injectable()
export class FakeMcpAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const header: string | undefined = request.headers?.authorization;
    const auth = header?.startsWith('Bearer ')
      ? mcpTokens.get(header.slice(7))
      : undefined;
    if (!auth) throw new UnauthorizedException('Authentication required');
    request.mcpAuth = auth;
    request.mcpUser = auth.user;
    return true;
  }
}

export interface McpTestApp {
  app: NestFastifyApplication;
  module: TestingModule;
  neoOntologyMock: Record<string, jest.Mock>;
  /** Base URL of the MCP endpoint on the listening test server */
  mcpUrl: URL;
}

/**
 * A full AppModule with mocked Prisma and Neo4j, the fake MCP guard and an
 * optional clock, listening on a random local port (the SDK client needs a
 * real URL).
 */
export async function createMcpTestApp(
  options: { clock?: { now(): Date } } = {},
): Promise<McpTestApp> {
  if (!process.env.ENCRYPTION_KEY) {
    process.env.ENCRYPTION_KEY = 'test-encryption-key-32bytes!!!!!';
  }

  const mockSession = {
    run: jest.fn(),
    close: jest.fn(),
    executeRead: jest.fn(),
    executeWrite: jest.fn(),
  };
  const neoGraphMock = {
    onModuleInit: jest.fn().mockResolvedValue(undefined),
    onModuleDestroy: jest.fn().mockResolvedValue(undefined),
    getSession: jest.fn().mockReturnValue(mockSession),
    readTransaction: jest.fn(),
    writeTransaction: jest.fn(),
    verifyConnectivity: jest.fn().mockResolvedValue(undefined),
    getDriver: jest.fn().mockReturnValue({
      session: jest.fn().mockReturnValue(mockSession),
      close: jest.fn(),
    }),
  };
  const neoVectorMock = {
    ensureVectorIndex: jest.fn().mockResolvedValue(undefined),
    updateNodeEmbeddings: jest.fn().mockResolvedValue(undefined),
    searchSimilar: jest.fn().mockResolvedValue([]),
  };
  const neoOntologyMock = {
    createGraph: jest.fn(),
    loadGraph: jest.fn(),
    embedGraph: jest.fn(),
    getGraph: jest.fn().mockResolvedValue({ nodes: [], edges: [] }),
    fence: fakeGraphFence(),
    deleteGraph: jest.fn(),
    listDatasets: jest.fn().mockResolvedValue([]),
    getDatasetsByNames: jest.fn().mockResolvedValue([]),
    getDatasetRelationships: jest.fn().mockResolvedValue([]),
    getAllRelationships: jest.fn().mockResolvedValue([]),
    findJoinPaths: jest.fn().mockResolvedValue([]),
    listMetrics: jest.fn().mockResolvedValue([]),
    getMetricsByNames: jest.fn().mockResolvedValue([]),
    getModelContext: jest.fn().mockResolvedValue(null),
    backfillEmbeddings: jest.fn(),
  };

  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue(prismaMock)
    .overrideProvider(AccessService)
    .useValue(openAccess(prismaMock))
    .overrideProvider(SharedLimitStore)
    .useClass(MemorySharedLimitStore)
    .overrideProvider(NeoGraphService)
    .useValue(neoGraphMock)
    .overrideProvider(NeoVectorService)
    .useValue(neoVectorMock)
    .overrideProvider(NeoOntologyService)
    .useValue(neoOntologyMock)
    .overrideGuard(McpAuthGuard)
    .useClass(FakeMcpAuthGuard);
  if (options.clock) {
    builder = builder.overrideProvider(McpClock).useValue(options.clock);
  }
  const module = await builder.compile();

  const app = module.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
  );
  app.setGlobalPrefix('api');
  await app.init();
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    app,
    module,
    neoOntologyMock,
    mcpUrl: new URL(`http://127.0.0.1:${port}/api/data-agent/mcp`),
  };
}
