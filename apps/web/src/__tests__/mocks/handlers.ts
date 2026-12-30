import { SONNET } from '../helpers/models';
import { http, HttpResponse } from 'msw';

// Use wildcard pattern to match relative URLs
const API_BASE = '*/api';

// Mock data
const mockUser = {
  id: 'test-user-id',
  email: 'test@example.com',
  displayName: 'Test User',
  profileImageUrl: null,
  roles: [{ name: 'viewer' }],
  permissions: ['user_settings:read', 'user_settings:write'],
  isActive: true,
  createdAt: new Date().toISOString(),
};

const mockUserSettings = {
  theme: 'system',
  profile: {
    displayName: null,
    useProviderImage: true,
    customImageUrl: null,
  },
  updatedAt: new Date().toISOString(),
  version: 1,
};

const mockSystemSettings = {
  ui: {
    allowUserThemeOverride: true,
  },
  features: {},
  updatedAt: new Date().toISOString(),
  updatedBy: null,
  version: 1,
};

const mockProviders = [
  { name: 'google', authUrl: '/api/auth/google' },
];

export const handlers = [
  // Auth endpoints
  http.get(`${API_BASE}/auth/providers`, () => {
    // Real API returns { data: { providers, password } }; api.ts unwraps data
    return HttpResponse.json({ providers: mockProviders, password: { enabled: false } });
  }),

  http.get(`${API_BASE}/auth/me`, () => {
    return HttpResponse.json({ data: mockUser });
  }),

  http.post(`${API_BASE}/auth/logout`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(`${API_BASE}/auth/refresh`, () => {
    return HttpResponse.json({
      accessToken: 'new-mock-token',
      expiresIn: 900,
    });
  }),

  // User settings endpoints
  // One model: nothing to choose (#1394)
  http.get(`${API_BASE}/llm/models`, () => HttpResponse.json({ data: { models: [SONNET], available: true } })),

  http.get(`${API_BASE}/user-settings`, () => {
    return HttpResponse.json({ data: mockUserSettings });
  }),

  http.put(`${API_BASE}/user-settings`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      data: {
        ...mockUserSettings,
        ...body,
        version: mockUserSettings.version + 1,
        updatedAt: new Date().toISOString(),
      },
    });
  }),

  http.patch(`${API_BASE}/user-settings`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      data: {
        ...mockUserSettings,
        ...body,
        version: mockUserSettings.version + 1,
        updatedAt: new Date().toISOString(),
      },
    });
  }),

  // System settings endpoints
  http.get(`${API_BASE}/system-settings`, () => {
    return HttpResponse.json({ data: mockSystemSettings });
  }),

  http.patch(`${API_BASE}/system-settings`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      data: {
        ...mockSystemSettings,
        ...body,
        version: mockSystemSettings.version + 1,
        updatedAt: new Date().toISOString(),
      },
    });
  }),

  http.put(`${API_BASE}/system-settings`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      data: {
        ...body,
        updatedAt: new Date().toISOString(),
        updatedBy: null,
        version: 1,
      },
    });
  }),

  // Users endpoints
  http.get(`${API_BASE}/users`, () => {
    return HttpResponse.json({
      items: [
        {
          id: mockUser.id,
          email: mockUser.email,
          displayName: mockUser.displayName,
          providerDisplayName: 'Test User (Provider)',
          profileImageUrl: mockUser.profileImageUrl,
          providerProfileImageUrl: null,
          isActive: mockUser.isActive,
          roles: mockUser.roles.map((r) => r.name),
          createdAt: mockUser.createdAt,
          updatedAt: mockUser.createdAt,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 10,
      totalPages: 1,
    });
  }),

  http.get(`${API_BASE}/users/:id`, ({ params }) => {
    if (params.id === mockUser.id) {
      return HttpResponse.json({ data: mockUser });
    }
    return new HttpResponse(null, { status: 404 });
  }),

  http.patch(`${API_BASE}/users/:id`, async ({ params, request }) => {
    if (params.id === mockUser.id) {
      const body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        id: mockUser.id,
        email: mockUser.email,
        displayName: (body.displayName as string | null) ?? mockUser.displayName,
        providerDisplayName: 'Test User (Provider)',
        profileImageUrl: mockUser.profileImageUrl,
        providerProfileImageUrl: null,
        isActive: body.isActive !== undefined ? (body.isActive as boolean) : mockUser.isActive,
        roles: mockUser.roles.map((r) => r.name),
        createdAt: mockUser.createdAt,
        updatedAt: new Date().toISOString(),
      });
    }
    return HttpResponse.json({ message: 'Not found' }, { status: 404 });
  }),

  // As the API answers it: `{ roleNames }` in, a user detail (not a list row) out
  http.put(`${API_BASE}/users/:id/roles`, async ({ params, request }) => {
    const { roleNames } = (await request.json()) as { roleNames?: unknown };
    if (!Array.isArray(roleNames) || roleNames.length === 0) {
      return HttpResponse.json({ message: 'At least one role is required' }, { status: 400 });
    }
    if (params.id === mockUser.id) {
      return HttpResponse.json({
        data: {
          id: mockUser.id,
          email: mockUser.email,
          displayName: mockUser.displayName,
          providerDisplayName: 'Test User (Provider)',
          profileImageUrl: mockUser.profileImageUrl,
          providerProfileImageUrl: null,
          isActive: mockUser.isActive,
          dailyTokenCap: null,
          roles: roleNames,
          identities: [],
          createdAt: mockUser.createdAt,
          updatedAt: new Date().toISOString(),
        },
      });
    }
    return HttpResponse.json({ message: 'Not found' }, { status: 404 });
  }),

  // Health endpoints
  http.get(`${API_BASE}/health/live`, () => {
    return HttpResponse.json({
      data: {
        status: 'ok',
        timestamp: new Date().toISOString(),
      },
    });
  }),

  http.get(`${API_BASE}/health/ready`, () => {
    return HttpResponse.json({
      data: {
        status: 'ok',
        timestamp: new Date().toISOString(),
        checks: {
          database: 'ok',
        },
      },
    });
  }),

  // Device Authorization endpoints
  http.get(`${API_BASE}/auth/device/activate`, ({ request }) => {
    const url = new URL(request.url);
    const code = url.searchParams.get('code');

    // Default success response
    return HttpResponse.json({
      data: {
        userCode: code || 'ABCD-1234',
        clientInfo: {
          deviceName: 'My Smart TV',
          userAgent: 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36',
          ipAddress: '192.168.1.100',
        },
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      },
    });
  }),

  http.post(`${API_BASE}/auth/device/authorize`, async ({ request }) => {
    const body = (await request.json()) as { userCode: string; approve: boolean };

    return HttpResponse.json({
      data: {
        success: body.approve,
        message: body.approve
          ? 'Device authorized successfully!'
          : 'Device access denied.',
      },
    });
  }),

  // Database Connections endpoints
  http.get(`${API_BASE}/connections`, () => {
    return HttpResponse.json({
      data: {
        canCreate: true,
        items: [
          {
            id: 'conn-1',
            name: 'Test PostgreSQL',
            description: 'Test database',
            dbType: 'postgresql',
            host: 'localhost',
            port: 5432,
            databaseName: 'testdb',
            username: 'testuser',
            hasCredential: true,
            useSsl: false,
            options: null,
            lastTestedAt: null,
            lastTestResult: null,
            lastTestMessage: null,
            capabilities: { discovery: true },
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      },
    });
  }),

  http.post(`${API_BASE}/connections`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        data: {
          id: 'conn-new',
          ...body,
          hasCredential: !!body.password,
          lastTestedAt: null,
          lastTestResult: null,
          lastTestMessage: null,
          capabilities: { discovery: true },
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
        },
      },
      { status: 201 },
    );
  }),

  http.patch(`${API_BASE}/connections/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      data: {
        id: params.id,
        name: 'Updated Connection',
        description: 'Updated description',
        dbType: 'postgresql',
        host: 'localhost',
        port: 5432,
        databaseName: 'testdb',
        username: 'testuser',
        hasCredential: true,
        useSsl: false,
        options: null,
        lastTestedAt: null,
        lastTestResult: null,
        lastTestMessage: null,
        capabilities: { discovery: true },
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: new Date().toISOString(),
        ...body,
      },
    });
  }),

  http.delete(`${API_BASE}/connections/:id`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(`${API_BASE}/connections/test`, () => {
    return HttpResponse.json({
      data: {
        success: true,
        message: 'Connection successful',
        latencyMs: 42,
      },
    });
  }),

  http.post(`${API_BASE}/connections/:id/test`, () => {
    return HttpResponse.json({
      data: {
        success: true,
        message: 'Connection successful',
        latencyMs: 42,
      },
    });
  }),

  // Semantic Models endpoints
  http.get(`${API_BASE}/semantic-models`, () => {
    return HttpResponse.json({
      data: {
        items: [
          {
            id: 'model-1',
            name: 'Test Semantic Model',
            description: 'Test semantic model description',
            connectionId: 'conn-1',
            databaseName: 'testdb',
            status: 'ready',
            model: { tables: [], metrics: [] },
            modelVersion: 1,
            tableCount: 5,
            fieldCount: 20,
            relationshipCount: 3,
            metricCount: 10,
            createdByUserId: 'test-user-id',
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-15T10:30:00.000Z',
            connection: { name: 'Test Connection', dbType: 'postgresql' },
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      },
    });
  }),

  http.get(`${API_BASE}/semantic-models/:id`, ({ params }) => {
    return HttpResponse.json({
      data: {
        id: params.id,
        name: 'Test Semantic Model',
        description: 'Test semantic model description',
        connectionId: 'conn-1',
        databaseName: 'testdb',
        status: 'ready',
        model: { tables: [], metrics: [] },
        modelVersion: 1,
        tableCount: 5,
        fieldCount: 20,
        relationshipCount: 3,
        metricCount: 10,
        createdByUserId: 'test-user-id',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-15T10:30:00.000Z',
        connection: { name: 'Test Connection', dbType: 'postgresql' },
      },
    });
  }),

  // #827: nobody asked for bulk synonyms
  http.get(`${API_BASE}/semantic-models/:id/suggestions/synonyms/latest`, () =>
    HttpResponse.json({ code: 'SUGGESTIONS_NOT_FOUND', message: 'No synonym suggestions found' }, { status: 404 }),
  ),

  // SMQ.5 element review: an empty model by default
  http.get(`${API_BASE}/semantic-models/:id/elements/summary`, () => {
    const empty = () => ({ total: 0, needs_review: 0, accepted: 0, rejected: 0, checks: { passed: 0, failed: 0, inconclusive: 0, not_checked: 0 } });
    return HttpResponse.json({
      data: { modelVersion: 1, ...empty(), byKind: { dataset: empty(), field: empty(), relationship: empty(), metric: empty() } },
    });
  }),

  // #643 size of a context: a small one that fits
  http.post(`${API_BASE}/semantic-models/context/measure`, () => {
    return HttpResponse.json({
      data: { characters: 10, tokensEstimate: 3, estimateMethod: 'characters_per_4', modelWindowTokens: 200000, share: 0.000015, fitsOneCall: true, perRunCalls: null, perRunTokensEstimate: null },
    });
  }),

  // SMS.1 generation context: none saved by default
  http.get(`${API_BASE}/semantic-models/:id/context`, ({ params }) => {
    return HttpResponse.json({
      data: { semanticModelId: params.id, context: null, length: 0, createdBy: null, updatedBy: null, updatedAt: null, modelVersion: 1 },
    });
  }),

  http.get(`${API_BASE}/semantic-models/:id/elements`, () => {
    return HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 50, totalPages: 0, modelVersion: 1 } });
  }),

  http.delete(`${API_BASE}/semantic-models/:id`, ({ params }) => {
    return HttpResponse.json({ data: { id: params.id, name: 'Test Semantic Model', status: 'deleting', deletion: null } }, { status: 202 });
  }),

  http.get(`${API_BASE}/semantic-models/:id/yaml`, () => {
    const mockYaml = `version: 1
name: Test Semantic Model
tables:
  - name: users
    fields:
      - name: id
        type: integer
metrics:
  - name: total_users
    type: count
`;
    return HttpResponse.json({ data: mockYaml });
  }),

  // Ontologies endpoints
  http.get(`${API_BASE}/ontologies`, () => {
    return HttpResponse.json({
      data: {
        items: [
          {
            id: 'onto-1',
            name: 'Test Ontology',
            description: 'Test description',
            semanticModelId: 'sm-1',
            semanticModel: { name: 'Sales Model', status: 'ready' },
            status: 'ready',
            nodeCount: 25,
            relationshipCount: 30,
            errorMessage: null,
            createdByUserId: 'user-1',
            createdAt: '2026-02-09T00:00:00Z',
            updatedAt: '2026-02-09T00:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      },
    });
  }),

  http.get(`${API_BASE}/ontologies/:id`, ({ params }) => {
    return HttpResponse.json({
      data: {
        id: params.id,
        name: 'Test Ontology',
        description: 'Test description',
        semanticModelId: 'sm-1',
        semanticModel: { name: 'Sales Model', status: 'ready' },
        status: 'ready',
        nodeCount: 25,
        relationshipCount: 30,
        errorMessage: null,
        createdByUserId: 'user-1',
        createdAt: '2026-02-09T00:00:00Z',
        updatedAt: '2026-02-09T00:00:00Z',
      },
    });
  }),

  http.post(`${API_BASE}/ontologies`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        data: {
          id: 'onto-new',
          name: body.name,
          description: body.description || null,
          semanticModelId: body.semanticModelId,
          status: 'creating',
          nodeCount: 0,
          relationshipCount: 0,
          errorMessage: null,
          createdByUserId: 'user-1',
          createdAt: '2026-02-09T00:00:00Z',
          updatedAt: '2026-02-09T00:00:00Z',
        },
      },
      { status: 201 },
    );
  }),

  http.delete(`${API_BASE}/ontologies/:id`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // Value index status (DA2.14): counts only, never values
  http.get(`${API_BASE}/ontologies/:id/values`, ({ params }) => {
    return HttpResponse.json({
      data: {
        ontologyId: params.id,
        enabled: true,
        state: 'idle',
        progress: null,
        lastRefreshedAt: '2026-02-10T00:00:00Z',
        fieldsIndexed: 4,
        fieldsSkipped: 6,
        valuesStored: 120,
        fields: [],
      },
    });
  }),

  http.get(`${API_BASE}/ontologies/:id/graph/overview`, ({ params }) => {
    return HttpResponse.json({
      data: {
        ontologyId: params.id,
        datasets: [
          { name: 'orders', label: null, fieldCount: 1 },
          { name: 'customers', label: null, fieldCount: 0 },
        ],
        relationships: [{ name: 'orders_to_customers', from: 0, to: 1 }],
        metrics: [],
        totals: { datasets: 2, fields: 1, relationships: 1, metrics: 0 },
        truncated: false,
      },
    });
  }),

  http.get(`${API_BASE}/ontologies/:id/graph`, () => {
    return HttpResponse.json({
      data: {
        nodes: [
          {
            id: '1',
            label: 'Dataset',
            name: 'orders',
            properties: { source: 'db.public.orders', description: 'Orders table' },
          },
          {
            id: '2',
            label: 'Dataset',
            name: 'customers',
            properties: { source: 'db.public.customers', description: 'Customers table' },
          },
          {
            id: '3',
            label: 'Field',
            name: 'id',
            properties: { datasetName: 'orders', expression: 'id', dataType: 'integer' },
          },
        ],
        edges: [
          {
            id: 'e1',
            source: '1',
            target: '3',
            type: 'HAS_FIELD',
            properties: {},
          },
          {
            id: 'e2',
            source: '1',
            target: '2',
            type: 'RELATES_TO',
            properties: { name: 'orders_to_customers' },
          },
        ],
      },
    });
  }),

  // The API reference (#808)
  http.get(`${API_BASE}/api-docs/status`, () => HttpResponse.json({ data: { enabled: true } })),

  // The header's "Work in progress" (#830): nothing runs
  http.get(`${API_BASE}/jobs/mine`, () => HttpResponse.json({ data: { items: [], unavailable: [] } })),

  // The person's daily AI budget (#998): no cap
  http.get(`${API_BASE}/ai-usage/me/budget`, () =>
    HttpResponse.json({
      data: { limit: null, source: 'none', used: 0, remaining: null, resetsAt: new Date(new Date().setUTCHours(24, 0, 0, 0)).toISOString(), warnAtPercent: 80, state: 'none' },
    }),
  ),
];
