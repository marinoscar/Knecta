# Testing Framework

This document describes the testing strategy, frameworks, and conventions used in this project. It serves as a guide for developers writing new tests and for AI agents that need to understand the testing approach.

## Table of Contents

1. [Testing Framework Overview](#testing-framework-overview)
2. [Test Structure](#test-structure)
3. [Running Tests](#running-tests)
4. [Test Patterns & Conventions](#test-patterns--conventions)
5. [Mocking Strategies](#mocking-strategies)
6. [Writing New Tests](#writing-new-tests)
7. [Continuous Integration](#continuous-integration)
8. [Documentation Links](#documentation-links)
9. [Official Ossie Validator](#official-ossie-validator)
10. [Benchmarks](#benchmarks)
11. [Data Agent Field Test](#data-agent-field-test-861)
12. [Structured-Output Schema Tests](#structured-output-schema-tests-946)
13. [Password Sign-In Tests](#password-sign-in-tests-epic-381)
14. [Ontology Deletion Tests](#ontology-deletion-tests-epic-744)
15. [Business Ontology Tests](#business-ontology-tests-epic-202)
16. [Ontology Build Scale Check](#ontology-build-scale-check-epic-690)
17. [Ontology Doctor Tests](#ontology-doctor-tests-epic-565)
18. [Semantic Model Authoring Tests](#semantic-model-authoring-tests-epic-618)
19. [Long-running Work](#long-running-work)
20. [Semantic Context Checks](#semantic-context-checks-epic-1334)
21. [Business-First Safety Net](#business-first-safety-net-epic-1226)
22. [Test Configuration](#test-configuration)
23. [Best Practices](#best-practices)

## Testing Framework Overview

### Backend (API)

**Framework:** Jest + Supertest + @nestjs/testing

**Why These Frameworks:**
- **Jest**: Industry-standard JavaScript testing framework with excellent TypeScript support, built-in mocking, and parallel test execution
- **Supertest**: HTTP assertion library that works seamlessly with NestJS applications, allowing end-to-end API testing without spinning up a real server
- **@nestjs/testing**: Official NestJS testing utilities that provide dependency injection and module compilation for isolated testing

**Key Features:**
- Unit tests run in isolation with mocked dependencies
- Most API route specs (`*.integration.spec.ts`) start the app with a mocked Prisma client, so `npm test` needs no database
- Specs on a real PostgreSQL (and, for some, Neo4j) are opt-in through environment variables; CI runs many of them (see [Continuous Integration](#continuous-integration))
- OAuth strategies are mocked to avoid external dependencies

### Frontend (Web)

**Framework:** Vitest + React Testing Library + MSW (Mock Service Worker)

**Why These Frameworks:**
- **Vitest**: Fast, modern test runner built for Vite projects with Jest-compatible API, native ESM support, and excellent performance
- **React Testing Library**: Encourages testing components from the user's perspective rather than implementation details, promoting maintainable tests
- **MSW (Mock Service Worker)**: Intercepts network requests at the network level, providing realistic API mocking without changing application code
- **@testing-library/user-event**: Simulates real user interactions more accurately than fireEvent

**Wait limit:** `findBy…` and `waitFor` give up after 5 s, not Testing Library's 1 s, so a heavy dialog on a loaded machine is not reported as missing. It is set once, as `asyncUtilTimeout` in `apps/web/src/__tests__/setup.ts`, and stays below the test time limit (`testTimeout`, 10 s, in `apps/web/vitest.config.ts`). Do not set it again in a test file.

**Key Features:**
- Component tests render UI in jsdom environment
- API calls are mocked with MSW handlers
- User interactions tested with user-event library
- Context providers (Auth, Theme) tested in isolation

## Test Structure

### Backend Test Organization

```
apps/api/
├── src/
│   └── **/*.spec.ts          # Unit tests (co-located with source)
├── test/
│   ├── jest.config.js         # Jest configuration
│   ├── setup.ts               # Global test setup
│   ├── teardown.ts            # Global test cleanup
│   ├── helpers/               # Test utilities
│   │   ├── test-app.helper.ts    # App creation/teardown
│   │   └── auth-mock.helper.ts   # Mock users & JWT helpers
│   ├── mocks/                 # Mock implementations
│   │   ├── prisma.mock.ts        # Prisma client mocks
│   │   └── google-oauth.mock.ts  # OAuth strategy mocks
│   ├── architecture/          # Specs that enforce import and safety rules
│   ├── **/*.integration.spec.ts  # Route tests (mocked Prisma; *.pg.* use a real database)
│   └── **/*.e2e.spec.ts       # E2E integration tests
└── .env.test                  # Test environment variables
```

**Test Types:**
- **Unit tests** (`*.spec.ts`): Located alongside source files, test individual services/controllers/guards in isolation
- **Integration specs** (`*.integration.spec.ts`): Located in `test/`, call routes over HTTP with Supertest; those named `*.pg.integration.spec.ts` use a real PostgreSQL and are opt-in
- **E2E tests** (`*.e2e.spec.ts`): Located in `test/` directory, test full request-response cycles with real database (`npm test` skips any path containing `e2e`; run them with `npm run test:e2e`)

### Frontend Test Organization

```
apps/web/
├── src/
│   ├── __tests__/
│   │   ├── setup.ts              # Test setup (MSW, mocks)
│   │   ├── utils/
│   │   │   └── test-utils.tsx    # Custom render utilities
│   │   ├── mocks/
│   │   │   ├── server.ts         # MSW server setup
│   │   │   └── handlers.ts       # API mock handlers
│   │   ├── components/
│   │   │   └── **/*.test.tsx     # Component tests
│   │   ├── contexts/
│   │   │   └── **/*.test.tsx     # Context/hook tests
│   │   └── pages/
│   │       └── **/*.test.tsx     # Page tests
└── vitest.config.ts          # Vitest configuration
```

**Test Types:**
- **Component tests**: Test individual React components in isolation
- **Page tests**: Test entire pages with routing and context
- **Context tests**: Test React contexts and custom hooks
- **Integration tests**: Test multiple components working together

## Running Tests

### Backend Tests

```bash
# Navigate to API directory
cd apps/api

# Run all tests
npm test

# Run tests in watch mode
npm run test:watch

# Run with coverage
npm run test:cov

# Run only unit tests (exclude e2e)
npm run test:unit

# Run only e2e tests
npm run test:e2e

# Debug tests
npm run test:debug

# CI mode (coverage + junit reporter)
npm run test:ci
```

### Frontend Tests

```bash
# Navigate to web directory
cd apps/web

# Run all tests
npm test

# Run tests in watch mode (interactive)
npm run test:watch

# Run tests once (CI mode)
npm run test:run

# Run with coverage
npm run test:coverage

# Open Vitest UI
npm run test:ui

# CI mode (coverage + junit reporter)
npm run test:ci
```

### Environment Variables

`apps/api/test/setup.ts` loads the checked-in `apps/api/.env.test`, which already sets the test values: `POSTGRES_*` pointing at `localhost:5433`, database `enterprise_app_test` (the server that `infra/compose/test.compose.yml` starts), a test `JWT_SECRET` and `ENCRYPTION_KEY`. Variables already set in your shell win over the file. `npm test` itself needs no database.

```bash
# Only for specs that read POSTGRES_* from .env.test
docker compose -f infra/compose/test.compose.yml up -d
```

**Important:** Never point tests at your development database.

## Test Patterns & Conventions

### Naming Conventions

**Backend:**
- Unit tests: `*.spec.ts` (e.g., `auth.service.spec.ts`)
- E2E tests: `*.e2e.spec.ts` (e.g., `auth.e2e.spec.ts`)

**Frontend:**
- All tests: `*.test.tsx` or `*.test.ts`
- Test files mirror source structure (e.g., `LoginPage.tsx` → `LoginPage.test.tsx`)

### Test Structure Pattern

Use nested `describe` blocks to organize tests logically:

```typescript
describe('ComponentName or ServiceName', () => {
  // Setup
  beforeEach(() => {
    // Reset state before each test
  });

  describe('Feature Group 1', () => {
    it('should do something specific', () => {
      // Arrange
      // Act
      // Assert
    });

    it('should handle error case', () => {
      // Test error handling
    });
  });

  describe('Feature Group 2', () => {
    it('should behave differently', () => {
      // Another test
    });
  });
});
```

**Best Practices:**
- Group related tests in `describe` blocks
- Use descriptive test names starting with "should"
- Follow Arrange-Act-Assert pattern
- One logical assertion per test (exceptions for related assertions)
- Test both success and error cases

### Backend Test Pattern (Unit Test)

```typescript
import { Test, TestingModule } from '@nestjs/testing';
import { ServiceName } from './service-name.service';
import { PrismaService } from '../prisma/prisma.service';
import { createMockPrismaService } from '../../test/mocks/prisma.mock';

describe('ServiceName', () => {
  let service: ServiceName;
  let mockPrisma: MockPrismaService;

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ServiceName,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<ServiceName>(ServiceName);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('methodName', () => {
    it('should return expected result', async () => {
      // Arrange
      mockPrisma.model.findUnique.mockResolvedValue({ id: '1' });

      // Act
      const result = await service.methodName('1');

      // Assert
      expect(result).toEqual({ id: '1' });
      expect(mockPrisma.model.findUnique).toHaveBeenCalledWith({
        where: { id: '1' },
      });
    });
  });
});
```

### Backend Test Pattern (Route Test)

```typescript
// apps/api/test/<feature>.integration.spec.ts
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { createMockTestUser, authHeader } from './helpers/auth-mock.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';

describe('Controller (integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestApp(); // mocked Prisma and Neo4j
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
  });

  describe('GET /api/endpoint', () => {
    it('should return data for authenticated user', async () => {
      const user = await createMockTestUser(context, { roleName: 'viewer' });

      const response = await request(context.app.getHttpServer())
        .get('/api/endpoint')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toBeDefined();
    });

    it('should return 401 without token', async () => {
      await request(context.app.getHttpServer())
        .get('/api/endpoint')
        .expect(401);
    });
  });
});
```

### Frontend Test Pattern (Component Test)

```typescript
import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../utils/test-utils';
import { ComponentName } from '../../components/ComponentName';

describe('ComponentName', () => {
  beforeEach(() => {
    // Reset any state
  });

  describe('Rendering', () => {
    it('should render component with props', () => {
      render(<ComponentName title="Test" />);

      expect(screen.getByText('Test')).toBeInTheDocument();
    });
  });

  describe('User Interaction', () => {
    it('should handle button click', async () => {
      const user = userEvent.setup();
      const onClickMock = vi.fn();

      render(<ComponentName onClick={onClickMock} />);

      await user.click(screen.getByRole('button'));

      expect(onClickMock).toHaveBeenCalledTimes(1);
    });
  });
});
```

### Frontend Test Pattern (Hook Test)

```typescript
import { renderHook, act, waitFor } from '@testing-library/react';
import { useCustomHook } from '../../hooks/useCustomHook';

describe('useCustomHook', () => {
  it('should return initial state', () => {
    const { result } = renderHook(() => useCustomHook());

    expect(result.current.value).toBe(null);
    expect(result.current.isLoading).toBe(false);
  });

  it('should update state on action', async () => {
    const { result } = renderHook(() => useCustomHook());

    act(() => {
      result.current.updateValue('new');
    });

    await waitFor(() => {
      expect(result.current.value).toBe('new');
    });
  });
});
```

## Mocking Strategies

### Backend Mocking

#### 1. Prisma Client Mocking (Unit Tests)

Use the provided mock factory for consistent Prisma mocking:

```typescript
import { createMockPrismaService, MockPrismaService } from '../../test/mocks/prisma.mock';

let mockPrisma: MockPrismaService;

beforeEach(() => {
  mockPrisma = createMockPrismaService();

  // Configure specific mocks
  mockPrisma.user.findUnique.mockResolvedValue({ id: '1', email: 'test@example.com' });
});
```

The mock factory provides Jest mock functions for all Prisma operations (findUnique, findMany, create, update, delete, etc.).

#### Access to items in mocked apps

The test apps with a mocked database (`test/helpers/test-app.helper.ts`, `mcp-test-app.helper.ts`) replace `AccessService` with `OpenAccessService` (`test/helpers/open-access.ts`): every person owns every id, unknown ones too. So **such a spec never proves a refusal**. A spec that wants to see the answer to one sets `levelFor`; who has which level is decided in SQL and is tested on a real database (below).

#### 2. OAuth Strategy Mocking

Google OAuth is mocked using a custom Passport strategy:

```typescript
import { MockGoogleStrategy, createMockGoogleProfile } from '../../test/mocks/google-oauth.mock';

// Set mock profile for next auth
MockGoogleStrategy.setMockProfile({
  email: 'custom@example.com',
  displayName: 'Custom User',
});

// Reset to defaults
MockGoogleStrategy.resetMockProfile();
```

This allows E2E tests to simulate OAuth flows without calling Google's servers.

#### 3. JWT Service Mocking (Unit Tests)

```typescript
const mockJwtService = {
  sign: jest.fn().mockReturnValue('mock-jwt-token'),
  verify: jest.fn().mockReturnValue({ sub: '1', email: 'test@example.com' }),
} as any;
```

#### 4. Config Service Mocking

```typescript
const mockConfigService = {
  get: jest.fn((key: string) => {
    const config: Record<string, any> = {
      'jwt.secret': 'test-secret',
      'jwt.accessTtlMinutes': 15,
    };
    return config[key];
  }),
} as any;
```

### Frontend Mocking

#### 1. API Mocking with MSW

MSW intercepts HTTP requests at the network level. Handlers are defined in `apps/web/src/__tests__/mocks/handlers.ts`:

```typescript
import { http, HttpResponse } from 'msw';

export const handlers = [
  http.get('/api/auth/me', () => {
    return HttpResponse.json({
      data: {
        id: 'user-1',
        email: 'test@example.com',
        roles: ['viewer'],
      },
    });
  }),

  http.post('/api/auth/logout', () => {
    return new HttpResponse(null, { status: 204 });
  }),
];
```

**Override handlers in specific tests:**

```typescript
import { server } from '../mocks/server';
import { http, HttpResponse } from 'msw';

it('should handle error', async () => {
  server.use(
    http.get('/api/auth/me', () => {
      return new HttpResponse(null, { status: 500 });
    }),
  );

  // Test error handling
});
```

#### 2. Browser API Mocking

Common browser APIs are mocked in `setup.ts`:

```typescript
// Mock window.matchMedia (for MUI responsive components)
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
});

// Mock ResizeObserver
global.ResizeObserver = vi.fn().mockImplementation(() => ({
  observe: vi.fn(),
  unobserve: vi.fn(),
  disconnect: vi.fn(),
}));
```

#### 3. Context Mocking

Use custom render utilities to wrap components with necessary providers:

```typescript
import { render } from '../utils/test-utils';

// Render with authenticated context
render(<Component />, {
  wrapperOptions: { authenticated: true },
});

// Render with unauthenticated context
render(<Component />, {
  wrapperOptions: { authenticated: false },
});
```

#### 4. Router Mocking

```typescript
import { MemoryRouter } from 'react-router-dom';

render(
  <MemoryRouter initialEntries={['/login']}>
    <LoginPage />
  </MemoryRouter>
);
```

## Writing New Tests

### Adding a Backend Unit Test

1. **Create test file** next to source file: `feature.service.spec.ts`
2. **Import testing utilities:**
   ```typescript
   import { Test, TestingModule } from '@nestjs/testing';
   ```
3. **Mock dependencies** using provided mock factories
4. **Test each method** with success and error cases
5. **Verify calls** to mocked dependencies

### Adding a Backend Route Test

1. **Create test file** in `apps/api/test/` directory: `feature.integration.spec.ts`
2. **Use test helpers:**
   ```typescript
   import { createTestApp, closeTestApp } from './helpers/test-app.helper';
   import { createMockTestUser, authHeader } from './helpers/auth-mock.helper';
   import { resetPrismaMock } from './mocks/prisma.mock';
   ```
3. **Set up test context** in `beforeAll`
4. **Reset the Prisma mock** in `beforeEach` for test isolation
5. **Test HTTP endpoints** with Supertest
6. **Test RBAC** by creating users with different roles

### Adding a Frontend Component Test

1. **Create test file** in `apps/web/src/__tests__/components/`: `Component.test.tsx`
2. **Import testing utilities:**
   ```typescript
   import { render } from '../utils/test-utils';
   import { screen, waitFor } from '@testing-library/react';
   import userEvent from '@testing-library/user-event';
   ```
3. **Test rendering** with different props
4. **Test user interactions** with `userEvent`
5. **Test async behavior** with `waitFor`
6. **Mock API calls** with MSW if needed

### Adding a Frontend Context/Hook Test

1. **Create test file** in `apps/web/src/__tests__/contexts/`: `Context.test.tsx`
2. **Use `renderHook`** from React Testing Library
3. **Create wrapper** with necessary providers
4. **Test state changes** with `act` and `waitFor`
5. **Test error handling** by mocking failing API calls

## Continuous Integration

`.github/workflows/ci.yml` is the only check workflow. It runs on every pull request (any base branch) and on pushes to `main`. A job "Detect Changes" decides which jobs run. All jobs then start in parallel.

Jobs marked `*` are the database and browser end-to-end jobs: on a pull request they also need the `full` output of "Detect Changes" (see below).

| Job | Runs when these change | What it runs |
|-----|------------------------|--------------|
| Script, CLI and Ossie Checks | Any path of its three filters, each of which also gates its own steps. `scripts`: `AGENTS.md`, `CLAUDE.md`, `scripts/**`, `examples/**`, `infra/nginx/nginx.conf`, `infra/deploy/knecta.conf`. `cli`: `tools/app/**`, `apps/api/src/ontologies/doctor/finding-text.ts`, `apps/api/src/ontologies/doctor/doctor.types.ts` and the same root files. `ossie`: `apps/api/src/semantic-models/**`, `apps/api/src/ontologies/business/**`, `apps/api/src/benchmarks/packs/**`, `apps/api/test/conformance/**`, the Ossie script and its library and the same root files | On one runner. `scripts`: `node scripts/check-agent-sync.mjs`, `node scripts/check-doc-links.mjs`, `npm run test:scripts`. `cli`: the CLI (`tools/app`) typecheck and Jest tests. `ossie`: Prisma generate and `node scripts/ossie-conformance.mjs` (see "Official Ossie Validator"). Dependencies are installed only when the `cli` or `ossie` steps run |
| Typecheck | `apps/api/**`, `apps/web/**`, `package.json`, `package-lock.json`, `tsconfig.base.json` | Prisma generate and the API typecheck when the API paths changed; the web typecheck when the web paths changed. No test shard runs a typecheck |
| API Tests (1/2 and 2/2) | `apps/api/**` and the same root files | Prisma generate, API Jest tests in 2 shards |
| Benchmarks End to End (fake model) `*` | `apps/api/**` and the same root files | The benchmarks end-to-end test on PostgreSQL 16 and Neo4j 5 service containers (see "End-to-end test (fake model)") |
| Long-running Work on PostgreSQL `*` | `apps/api/**` and the same root files | Every long-running process over real API processes, on PostgreSQL 16 and Neo4j 5 service containers (see "Long-running Work") |
| Dataset Query Integration `*` | `apps/api/**` and the same root files | Opt-in PostgreSQL specs: datasets from a query, the datasets-only rule, relationship proofs, profile values, driver name quoting, the S3 and Azure credential specs and the semantic context component checks |
| Ontology Doctor End to End (1/3 to 3/3) `*` | On a pull request, the paths of the `doctor` filter; on a push to `main`, `apps/api/**` and the same root files | The Doctor specs on PostgreSQL and Neo4j, in 3 shards |
| Semantic Model and Ontology Integration (1/3 to 3/3) `*` | `apps/api/**` and the same root files | The other opt-in specs on PostgreSQL and Neo4j, in 3 parts: part 1 runs data import runs, semantic model authoring, business reads and ontology builds, value index refreshes, change history, interrupted work, synonym jobs, element review, regeneration and run traces; part 2 runs deletions, the data link of ontologies and semantic models, the ontology package import, context files and Excel import; part 3 runs access control, answer usage, Answers, work in progress, and Excel jobs and export |
| Password Sign-in End to End `*` | `apps/api/**`, `apps/web/**` and the same root files | The password API lifecycle and trace retention tests on PostgreSQL, then the browser end-to-end test, headful under a virtual display |
| Long-running Work in the Browser (1/2 and 2/2) `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | A dropped network and a reload in the middle of five processes, headful under a virtual display, in 2 parts; part 1 also runs the question usage test, and part 2 the change history test and the semantic context journey (see "Long-running Work") |
| Time Zones in the Browser `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | The time zone journey in a headful browser set to `America/Bogota`, under a virtual display, on PostgreSQL (see "Time zones") |
| Business-first Ontology in the Browser `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | The business-first journey, from a described business to answers with data, and then the access control flow, headful under a virtual display, on PostgreSQL and Neo4j (see "In the browser: business-first journey" and "In the browser: access control flow") |
| Connection to Answer in the Browser `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | From a connection to an answer, and the workbook, package and YAML round trips, headful under a virtual display, through nginx, on PostgreSQL and Neo4j (see "In the browser: from a connection to an answer") |
| Ontology Start in the Browser `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | New ontologies from a file and domains, headful under a virtual display, through nginx, on PostgreSQL and Neo4j (see "In the browser: ontology start and domains") |
| Excel Workbooks in the Browser `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | The Excel workbook journey through nginx, headful under a virtual display, on PostgreSQL and Neo4j (see "In the browser: Excel workbooks") |
| Query Connection in the Browser `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | A dataset from a query on a connection the model does not read, headful under a virtual display, through nginx, on PostgreSQL and Neo4j (see "In the browser: a dataset from a query on another connection") |
| Model Selection in the Browser `*` | `apps/api/**`, `apps/web/**`, `scripts/e2e/**`, `tests/e2e/**` and the same root files | A server of one's own added with two models, one shared with a group, chosen, asked and taken away, with two stand-in model servers, headful under a virtual display, on PostgreSQL (see "In the browser: model selection") |
| Web Tests (1/4 to 4/4) | `apps/web/**` and the same root files | Vitest in 4 shards |
| Docker Build (API) | `apps/api/**` | Builds the API image (`nest build`) |
| Docker Build (Web) | `apps/web/**` | Builds the web image (`tsc && vite build`) |
| CI Result | Always | Fails if any job failed or was cancelled |

- A change to `.github/workflows/ci.yml` or `.github/actions/**` runs every job. A docs-only change runs only "Detect Changes" and "CI Result".
- The `*` jobs need `full`. It is true on a push to `main`, on a pull request that targets `main`, on a pull request that changes the CI files, and on a pull request with the label `full-ci`. The path filters still apply: `full` alone does not start a job whose paths did not change.
- So a child pull request into an epic branch (`epic/**`) runs the other jobs and skips the thirteen `*` jobs. The epic's pull request to `main` runs them.
- Labels are read when a run starts, so adding `full-ci` takes effect at the next push.
- Why: 64 of the last 99 merged pull requests targeted an epic branch, and the `*` jobs are about half the runner time of a run. The accepted cost: a break only they catch is found at the epic's pull request to `main`.
- There is no separate lint or build job. The Docker image builds are the build check.
- `node_modules` is cached on the hash of `package-lock.json`. On a miss, npm's download cache (`~/.npm`) is restored and `npm ci --prefer-offline` runs.
- The Docker layer cache has one scope per image (`api`, `web`). Only pushes to `main` write it; pull requests read it. `deploy.yml` uses the same scopes.
- A pull-request run is cancelled by a newer push. A run on `main` is never cancelled.
- The number of web shards is set only by the `shard` list of the `web` job's matrix; the job name and the command read the count from it.
- The `doctor` filter lists the folders the Doctor specs import directly, the database schema and the specs themselves. Almost every API source file is reachable from those specs through imports, so the filter is a choice, not a proof: a pull request that breaks the Doctor from a folder outside it passes its own run and fails on `main`.
- The number of Doctor shards is set only by the `shard` list of the `ontology-doctor-e2e` job's matrix; the job name and the command read the count from it.
- The three parts of the `model-integration` job each have their own PostgreSQL and Neo4j containers. A new spec step in that job must carry `if: matrix.part == <n>`: a step without it runs in all three parts. It also needs a database of its own, so that a step can move between parts.
- Jobs check out everything except `docs/ux/` (screenshots and mocks, over 90% of the tree) through the workflow variable `CODE_ONLY`. The exception is "Script, CLI and Ossie Checks", which checks out the whole tree when its `scripts` filter matches, because the link check looks for every image. So a test that CI runs must not read a file under `docs/ux/`.
- "CI Result" is the single check to require in branch protection. A skipped job (path filter or `full`) counts as passed.

Run one shard locally:

```bash
npm run test:run --workspace=web -- --shard=1/4
npm test --workspace=api -- --shard=1/2
```

The CLI tests read two files of the API, so the CLI steps of "Script, CLI and Ossie Checks" also run when one of them changes. If a CLI test reads another file outside `tools/app`, add that file to the `cli` path filter. Run those steps locally:

```bash
npm run typecheck --workspace=@enterprise/app-cli
npm test --workspace=@enterprise/app-cli
```

To add a job:

1. Add a filter for its paths in "Detect Changes" and an output for it.
2. Add the job with `needs: changes` and `if: needs.changes.outputs.<name> == 'true'`. For a database or browser end-to-end job, add `needs.changes.outputs.full == 'true' &&` in front and mark it `*` in the table. Its checkout takes the same `sparse-checkout` lines as the others.
3. Add the job to the `needs` list of "CI Result".

## Documentation Links

```bash
node scripts/check-doc-links.mjs
```

Reads every Markdown file of the repository. Each embedded image (Markdown or `<img>`) must exist, and each relative link must resolve, anchors included (GitHub's heading slugs, with `-1`, `-2` for repeated headings). A `raw.githubusercontent.com` address of this repository's `main` branch counts as a path. Other web addresses are not checked: the script makes no network call. It prints `file:line: message` for each miss and exits 1. Its tests are in `scripts/lib/doc-links.test.mjs` (`npm run test:scripts`).

## Official Ossie Validator

```bash
node scripts/ossie-conformance.mjs [--keep]
```

Runs the upstream `validation/validate.py`, at the pinned commit, on every 0.3 document Knecta writes: the semantic model export of `knecta-fixture`, `knecta-scale` and the replayed generated model, and the ontology and mapping seeded from each. The spec `apps/api/test/conformance/ossie-documents.spec.ts` writes them as the downloads do (on its own, in `npm test`, it checks the schema, the seed's validity and that each mapping `iri` names a written file). A document fails when the validator refuses it, when its cross-document checks are skipped, or, for the two gold models, when a field or metric has no portable SQL.

It needs the installed dependencies, a generated Prisma client, `git` and [`uv`](https://docs.astral.sh/uv/); no model, database or warehouse. It fetches the pinned commit into a temporary folder, or uses the checkout in `OSSIE_REPO_DIR`, which must be at that commit. The validator's Python dependencies are resolved as of the commit's date. `--keep` leaves the documents and prints their folder. Exit code 0: all pass; 1: a document failed; 2: the check did not run (the spec that writes the documents failing included). The script's deciding parts are tested in `scripts/lib/ossie-conformance.test.mjs` (`npm run test:scripts`).

**Moving the pin** (one PR): one upstream commit covers the core schema, the ontology and mapping schemas, the examples and the validator. Copy the files; update `OSSIE_03_SCHEMA_SOURCE` (`ossie-03/schema-validator.ts`, where the script reads the commit), both schema READMEs, `apps/api/test/fixtures/ossie/README.md`, the commit in `business.types.ts` and the example checksums in the conformance spec; then fix the adapters until the specs and the script pass.

## Benchmarks

Benchmarks measure whether the Data Agent answers correctly, what the ontology adds, and whether a change made things better or worse. They are a product feature in **Administration > Benchmarks** (`/admin/settings/benchmarks`), with the same operations in the CLI (`app benchmarks`) and the API (`/api/benchmarks`, [API.md](API.md), "Benchmarks"). Specification: [specs/BENCHMARKS.md](specs/BENCHMARKS.md) (epic [#237](https://github.com/marinoscar/Knecta/issues/237)). Rules for changing them: `AGENTS.md`, "Benchmarks rules".

![The Benchmarks list in Administration, with each run's suite, status, headline and spend](ux/screenshots/web-benchmarks-list-desktop-dark.png)

*Administration > Benchmarks: the list of benchmark runs (sample data).*

There are three levels, from free to paid:

| Level | What it measures | Cost | Where |
|---|---|---|---|
| Offline specs | Pack validity, reference SQL, grading, scorecard, compare, trial executor, guards | None | `npm test` (CI) |
| Component checks | Context-pack recall, join paths, value index matches, generated semantic model against gold | No chat-model call (embeddings only) | Administration > Benchmarks, `app benchmarks checks`, `POST /api/benchmarks/checks` |
| Answer benchmark | Accuracy (Wilson 95% interval), all-trials-pass, reliability, cost, latency, model calls per arm and category; ontology lift against a schema-only control arm | Spends LLM tokens under a budget | Administration > Benchmarks, `app benchmarks run`, `POST /api/benchmarks`; the developer runner |

The suite `knecta-two-sources` (7 tables, 18 questions) keeps its data in two databases, `<BENCHMARK_DB_NAME>_two_sources` and `<BENCHMARK_DB_NAME>_two_sources_support`, and measures answers across connections ([specs/BENCHMARKS.md](specs/BENCHMARKS.md#47-the-two-source-suite-649)). It takes only `ontology` arms with gold semantics. Its offline spec, `src/benchmarks/packs/knecta-two-sources/__tests__/two-sources-pack.spec.ts`, loads each schema into its own in-memory DuckDB session, runs every reference statement across them and checks the figures against totals computed from the seed rows. No server or key is needed. The paid answer benchmark of the suite has not been run.

To try a benchmark on your own ontology, the [Adventure Works example](../examples/adventure-works/README.md) gives sample data, a reviewed semantic model and 40 verified questions.

A benchmark never runs in the default CI job and is never a merge gate. A change to prompts, routing, grounding or verification states the component-check result in its PR, and either the answer-benchmark result or that it was **not run** and why (`AGENTS.md`, "Data Agent rules").

### The product feature

Everything runs against the API; reading needs `benchmarks:read`, operations need `benchmarks:run` (Admin by default), and install, reload and restore also `ontologies:write`.

1. **Install a suite.** The built-in suite `knecta-fixture` (13 tables, 121 questions in 14 categories, including 18 `research` questions; pack version 5) ships in the API image. Install creates its database (`BENCHMARK_DB_NAME`, default `knecta_benchmark`), a read-only login, a connection, the gold semantic model, an ontology (switched off in the Data Agent) with the pack's curated business layer (imported through the business import, in place of the seed), the value index and the verified examples. A missing PostgreSQL privilege ends the install as `failed` with the SQL an administrator runs before retrying.
2. **Run the component checks.** No chat model; seconds. A check that cannot run is `inconclusive` with a reason, never passed.
3. **Estimate, then start an answer benchmark.** Choose arms (provider, model, mode `ontology` or `schema_only`, semantics `gold` or `generated`), categories or questions, trials per question and a budget. The estimate gives trials, a spend range and time before anything is spent; the budget is checked before every trial.
4. **Read the scorecard.** Live while running, cached when it ends. When more than `benchmarks.healthMaxErrorRate` (5%) of trials are `error`, the headline is withheld: every surface shows "Headline withheld" instead of an accuracy figure.
5. **Compare with a baseline** of the same suite key and version: deltas with "within noise", fixed and broken questions, commit and settings differences. Export the scorecard as JSON or CSV.
6. **Edit and restore.** Edit the suite's semantic model or verified examples to see what improves the score; **Restore factory settings** puts it back exactly as shipped.

From the command line (log in first with `app auth login`; the CLI prints the API's objects and computes nothing):

```bash
app benchmarks suites                                   # suites and their state
app benchmarks install --wait                           # install knecta-fixture (or: install <key>)
app benchmarks restore --wait [--remove-generated]      # factory settings
app benchmarks uninstall <key> --wait                   # database, connection, model, ontology; results stay
app benchmarks checks --wait                            # component checks; --latest shows the last run
app benchmarks run --arm openai --control --estimate    # trials, spend, time; starts nothing
app benchmarks run --arm openai:gpt-5.5 --control --category join_2 --trials 1 --budget 5 --wait
app benchmarks list                                     # newest first, with the headline
app benchmarks show <id>                                # status, progress, spend, scorecard
app benchmarks compare <id> [--baseline <id>]           # default: the stored baseline
app benchmarks export <id> --format csv [-o file|-]     # the API's file, unchanged
app benchmarks cancel <id>
```

- `--arm` is `provider[:model]` (an ontology arm) or `key=value` pairs: `provider`, `providerId`, `model`, `mode` (`ontology`, `schema_only`), `semantics` (`gold`, `generated`), `label`, `ref`. Repeat it for more arms. `--control` adds a `schema_only` twin for each ontology arm, so the scorecard shows the ontology lift.
- `--agent-mode <standard|deep_research>` sets the Data Agent mode of every ontology arm, also with `--estimate` (DRD.2, #448). Control arms stay schema-only: `deep_research` never goes on them, and `--agent-mode deep_research` with only control arms is refused. A research arm's trial timeout is `max(--timeout, research.maxDurationSeconds + 60)`, recorded on the arm.
- `run --wait` polls (`--interval`, default 5 seconds) and exits **1** when the benchmark ends `failed` or `cancelled`, 0 when it `completed`. `install`, `restore`, `uninstall` and `checks` with `--wait` exit 1 when the operation fails.
- Every command takes `--json` for the raw API object. Errors print the API's message and code (for example `[BENCHMARK_RUNNING]`) and exit 1.
- Code: `tools/app/src/commands/benchmarks.ts`; tests against a fake API: `tools/app/test/commands/benchmarks.spec.ts` (`cd tools/app && npm test`).

### End-to-end test (fake model)

`apps/api/test/benchmarks-e2e.pg.integration.spec.ts` runs the whole feature through the HTTP API on a real PostgreSQL and Neo4j with a fake chat model and fake embeddings (install, component checks, a two-arm benchmark, scorecard, compare, edit and restore). It spends nothing and needs no key. Opt-in:

```bash
cd apps/api
BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_e2e BENCHMARK_DB_NAME=knecta_benchmark_e2e \
  NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... npx jest --config ./test/jest.config.js benchmarks-e2e.pg -w 1
```

CI runs it as the job "Benchmarks End to End (fake model)" (PostgreSQL 16 and Neo4j 5 service containers). Live run: not run, no provider key was provided by the owner.

`apps/api/test/two-sources-benchmarks-e2e.pg.integration.spec.ts` (#649) does the same for the two-source suite, with the same gate and job: install (two databases), component checks, questions in Standard mode, Deep research and MCP `ask_question`, a benchmark with both arms, uninstall. Only the models are stubbed (a fake chat model that answers from SQL written in the spec, fake embeddings); databases, proofs, SQL, the DuckDB combine and grading are real. For a local run without Neo4j only, `E2E_MEMORY_GRAPH=1` holds the graph in memory. Run it with `two-sources-benchmarks-e2e.pg` in place of `benchmarks-e2e.pg` in the command above.

`apps/api/test/research-e2e.pg.integration.spec.ts` (DRD.4, #450) proves a Deep research answer the same way, with the same gate and the same job: a streamed run on the fixture warehouse (report, findings, evidence, executed queries with rows, budget, caveats), `GET /chats/:id`, the `data_agent.answer_completed` audit with the mode, "Answer now" (202, report still written), MCP `ask_question` with `mode: deep_research`, and no question or SQL text in any log line. Run it with `research-e2e.pg` in place of `benchmarks-e2e.pg` in the command above.

`apps/api/test/benchmark-generated-semantics.pg.integration.spec.ts` (BM.19, [#709](https://github.com/marinoscar/Knecta/issues/709)) runs in the same job: it installs the fixture suite, generates its semantic model with the semantic-model agent (only the chat model and embeddings are fake), scores it against gold and checks reuse, staleness, restore and uninstall. Its gate is `BENCHMARK_SUITE_IT=1`, not `BENCHMARK_E2E_IT`; `E2E_MEMORY_GRAPH=1` works as above for a local run.

`apps/api/test/benchmark-suite-jobs.pg.integration.spec.ts` ([#829](https://github.com/marinoscar/Knecta/issues/829)) runs in the same job, with the gate `BENCHMARK_E2E_IT=1`: the background operations of suites, generated variants, public packs and component checks across API processes. The sweep of any process ends an operation whose process died and leaves a live one alone. It needs a migrated PostgreSQL database that nothing else uses meanwhile, and no Neo4j or model:

```bash
cd apps/api
BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=appdb_e2e \
  npx jest --config ./test/jest.config.js 'benchmark-suite-jobs\.pg' -w 1
```

### Generation replay (semantic model quality)

The generation replay (SMQ.10, [#318](https://github.com/marinoscar/Knecta/issues/318)) runs the whole semantic model generation graph on the built-in `knecta-fixture` suite with recorded model answers, then scores the result with the `semantic_model_vs_gold` code ([specs/BENCHMARKS.md](specs/BENCHMARKS.md), section 7). It makes no model call and needs no key. It measures the deterministic pipeline (profiling, relationship proof, metric checks, validators, merge rules), not model quality. Files: `apps/api/test/benchmark/generation-replay/`, spec `apps/api/test/benchmark/__tests__/generation-replay.spec.ts`.

```bash
cd apps/api

# DuckDB (default): in memory, no server needed
npx jest --config ./test/jest.config.js test/benchmark/__tests__/generation-replay.spec.ts

# PostgreSQL: loads the fixture into its own database (GENERATION_REPLAY_PG_DB, default knecta_generation_replay)
GENERATION_REPLAY_PG=1 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres \
  npx jest --config ./test/jest.config.js test/benchmark/__tests__/generation-replay.spec.ts
```

Set `POSTGRES_PORT=5432` explicitly for the PostgreSQL run: a `.env` written for the Docker stack may point at another port.

The checked-in answers (`generation-replay/answers/knecta-fixture.json`) are labelled `hand_recorded_stub`: written by hand to exercise the pipeline, not recorded from a model. To re-record them from a real model (spends tokens, needs `OPENAI_API_KEY` and `OPENAI_MODEL`, or `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`):

```bash
cd apps/api
OPENAI_API_KEY=... OPENAI_MODEL=<model> \
  npx ts-node --transpile-only --project tsconfig.json test/benchmark/generation-replay/record.ts
```

This writes the file with `source: "model"`; review the diff and the spec's figures before committing it. Re-recording has not been run: no LLM key was provided by the owner. The measured figures are in [research/semantic-model-quality.md](research/semantic-model-quality.md), section 8.

### The developer runner

`npm run benchmark:data-agent` (`apps/api/test/benchmark/run.ts`) runs the same pack through `DataAgentAgentService.executeAgent` without a running API, for a developer measuring an agent change locally. It needs PostgreSQL, Neo4j and a real LLM key, and spends tokens. It shares the pack (`src/benchmarks/packs/`), the grading code (`src/benchmarks/grading/`) and the scorecard code (`src/benchmarks/scorecard/`) with the product. It runs one configuration (one arm, ontology mode) and stops with a list of what is missing if the environment is incomplete.

```bash
cd apps/api

# 1. Environment (same variables as the API; see infra/compose/.env.example)
#    POSTGRES_HOST/PORT/USER/PASSWORD, NEO4J_HOST/PORT/USER/PASSWORD,
#    ENCRYPTION_KEY, JWT_SECRET, OPENAI_API_KEY (also used for embeddings)
#    Provider and model: BENCHMARK_LLM_PROVIDER (default LLM_DEFAULT_PROVIDER),
#    BENCHMARK_LLM_MODEL (default: the provider's), BENCHMARK_LLM_TEMPERATURE (default 0)
#    Fixture database: BENCHMARK_DB_NAME (default knecta_benchmark, created if missing)

# 2. Apply migrations once
npm run prisma:migrate

# 3. Load the fixture warehouse (the runner also does this unless --skip-fixture)
npm run benchmark:fixture

# 4. Run (default: all questions, 3 runs each)
npm run benchmark:data-agent
npm run benchmark:data-agent -- --runs 1 --category join_2
npm run benchmark:data-agent -- --id st_customer_count,fu_corporate_share
npm run benchmark:data-agent -- --compare path/to/earlier/benchmark-report.json
npm run benchmark:data-agent -- --verified-queries   # load the pack's verified-queries.yaml first (DA2.15)

# Compare two existing reports without running anything
npm run benchmark:data-agent -- --compare old.json --current new.json
```

The first run creates a benchmark user, a connection to the fixture database, a semantic model and an ontology (all named "Benchmark Retail Fixture"). Later runs reuse the ontology while the model file is unchanged.

`--verified-queries [FILE]` (DA2.15) makes the ontology's verified queries match the file (default `src/benchmarks/packs/knecta-fixture/verified-queries.yaml`) before running; without the flag the benchmark ontology's verified queries are removed, so a run with and a run without are comparable. The file holds paraphrases only: a unit test fails if a question equals a benchmark question or an SQL equals a reference SQL. The report records the number loaded.

Output goes to `benchmark-results/` (change with `--out`):

- `benchmark-report.json`: every run of every question, statistics per category and overall, and **`scorecard`**, the product's scorecard object (`format: "benchmark-scorecard"`, the same shape as `GET /api/benchmarks/:id/scorecard`) computed from the runs with `computeScorecard`: one arm `arm-1`, health with `benchmarks.healthMaxErrorRate` at its default 0.05. Each run is priced with the built-in price table (`src/llm/pricing.ts`, no `benchmarks.prices` overrides); a model without a price marks the cost "at least". Reports written before the scorecard have no `scorecard` key and still load for `--compare`.
- `benchmark-report.md`: the scorecard headline (accuracy with its 95% interval, or "Headline withheld"; all-runs-pass, reliability, cost, errors), then accuracy, median and 90th percentile of duration, time to first text and LLM calls per category and overall, tokens, mean revisions, fallback rate, verifier bypass rate, retrieval recall and median time per phase.

How the runner's grades map to the scorecard (`runVerdict` in `test/benchmark/lib/report.ts`): the runner grades with `gradeRun`, which has no `declared_joins` check and no timeout or provider error. A correct run is `pass`. A reference that failed to run, or a result that was not available, is `error` (`grader_error`). An agent error is `fail` (`agent_error`). A wrong outcome, or SQL on an information question, is `fail` (`wrong_outcome`). Any other failure is `fail` (`wrong_result`). The product's trial grading (`grading/trial-grade.ts`) is stricter, so the two accuracies can differ on the same answers.

#### The GitHub workflow

"Data Agent benchmark" (`.github/workflows/data-agent-benchmark.yml`) runs the developer runner on `workflow_dispatch` only: never on a push, a pull request or a schedule. Its first step checks for the provider key (`OPENAI_API_KEY`; for Anthropic also `ANTHROPIC_API_KEY`, with `OPENAI_API_KEY` for embeddings). Without it the job skips every other step and ends green with a **"Data Agent benchmark: not run"** job summary that names the missing secret: there is no result, neither a pass nor a fail. With it, the workflow starts PostgreSQL and Neo4j, runs the benchmark, writes the Markdown report to the job summary and uploads both reports as an artifact. The inputs (runs, category, provider, model, limit) reach the script through environment variables.

### The pack

The built-in suite is the pack `knecta-fixture` in `apps/api/src/benchmarks/packs/knecta-fixture/`, so the API image carries it. Two more built-in packs ship beside it: `knecta-scale`, generated in memory (spec §4.4), and `knecta-two-sources` (spec §4.7).

Pack, `apps/api/src/benchmarks/packs/knecta-fixture/`:

| Path | Purpose |
|---|---|
| `pack.ts` | Manifest: key `knecta-fixture`, `version`, title, description, counts, changelog and the stored content fingerprint |
| `schema.sql` | 13 tables: two fact tables sharing dimensions (`order_items`, `inventory`), a bridge table (`product_promotions`), two relationships between `orders` and `dim_date` (order date, ship date) and between `stores` and `employees` (works at, manages), state codes stored as `CA` |
| `data.ts` | Deterministic seed data (fixed-seed generator, about 3,700 rows, loads in seconds) |
| `osi-model.ts` | Hand-written OSI semantic model: synonyms, relationships (many side to one side), 7 metrics. It goes through the normal ontology creation path |
| `questions.yaml` | 121 questions in 14 categories, 107 of them with `referenceSql` (96 in the first 11 categories, at least 6 each; `empty_result` has 3, `information` has 4 and `research` has 18) |
| `verified-queries.yaml` | 8 verified examples, paraphrases of benchmark questions (DA2.15) |
| `value-phrases.yaml` | 16 labelled phrases (phrase in a question, field and stored value) for the value-index component check |

Shared code, `apps/api/src/benchmarks/`: `suites/` (question schema, categories and selection, verified examples, value phrases, `pack-fingerprint.ts`, `SuiteRegistry`, install), `grading/` (comparator, metrics, retrieval recall, `gradeRun` for the developer runner, `trial-grade.ts` for the product's named checks and `pass` / `fail` / `error` verdicts), `scorecard/` (pure scorecard functions), `compare/`, `checks/` (component checks), `control/` (schema-only arm), `trials/` (trial executor), `runner/` (order, budget, health, crash safety).

Developer runner, `apps/api/test/benchmark/`: `run.ts`; `lib/` (report and scorecard, comparison, CLI parsing, environment checks, fixture warehouse and ontology bootstrap); `fixture/` (in-memory DuckDB copy of the pack for the offline specs, `npm run benchmark:fixture`).

### How the developer runner grades a run

The product grades a trial with named checks (`outcome`, `rows`, `no_sql`, `declared_joins`) and `pass` / `fail` / `error` verdicts (`grading/trial-grade.ts`, spec §8.2); the result comparison below is the same code. The developer runner:

- Each question runs `--runs N` times (default 3). Accuracy is the share of correct runs. A question that follows another (`followUpOf`) runs in the same chat as its parent, for each run number.
- The runner calls `DataAgentAgentService.executeAgent`, takes the SQL behind the final answer from the event stream (the last full `query_database` call that succeeded; for multi-step plans, the last step), runs it on the fixture and compares it to `referenceSql`.
- Comparison ignores column names and column order (columns are matched by their values) and row order unless `orderMatters`. Numbers match within 1e-6 (relative above 1), or the question's `tolerance`. The agent may return extra columns. Empty results match only empty results.
- `expect: cannot_answer` and `expect: clarification` check the outcome type instead of rows.
- `expect: information` (category `information`) is graded on the outcome `information`: `routing.tier` or `plan.complexity` is `information`, there is no `cannotAnswer`, `finalSql` is null and there were 0 `query_database` calls.
- Warehouse time in a report includes the empty-result probe (`probeMs`). The runner does not record `metadata.requirements`.
- Timing: total duration, time to first `text` or `message_chunk` event, duration per phase (from `phase_start` and `phase_complete`). LLM calls and tokens come from `llm_traces` rows (events when no rows exist). A fallback is a phase that ends without its artifact or a failed LLM call. A verifier bypass is any verifier check named `*_bypass`.
- Retrieval recall (DA2.6): the share of the tables a question's reference SQL reads (FROM and JOIN targets, CTEs excluded; `src/benchmarks/grading/retrieval.ts`) that the grounding step put in the context pack (`packDatasets` of the `discovery_complete` event; `matchedDatasets` for older agents). Reported per category as the mean over runs with reference SQL. The benchmark ontology's marker includes the graph scheme (`GRAPH_SCHEME` in `lib/bootstrap.ts`), so an ontology built before field embeddings is rebuilt.

Categories added by epic #166:

| Category | Questions | What it checks |
|---|---|---|
| `empty_result` | 3: `er_promo_code_uppercase` (promotion code `HOLIDAY24`; `promotions.promo_code` is a unique key and not value-indexed), `er_postal_code_number` (postal code `2108`; `customers.postal_code` is zero-padded and skipped by the index as non-text), `er_genuinely_empty` (cancelled orders from Corporate customers in Florida; the count is 0) | The empty-result probe repairs a literal that matches nothing, and reports a genuinely empty result as such |
| `information` | 4: `info_net_revenue_meaning`, `info_customer_datasets`, `info_orders_stores_link`, `info_aov_definition` | The information route answers from the ontology with no query |

The minimum is 6 questions per category, except `information` (4) and `empty_result` (3).

### Component checks in detail

- **Context-pack recall**: `GroundingService.buildContextPack` against the tables of each reference SQL.
- **Join paths**: `JoinPathResolverService.resolve` against the joins of each multi-table reference SQL, with the fan-out direction of the gold relationships. Questions that join through a CTE or a subquery, or join a table twice in different roles, are `skipped` and counted in `notDerivable`.
- **Value index matches**: `ValueIndexService.matchQuestion` against `value-phrases.yaml`.
- **Semantic model against gold**: the suite's generated variant against the gold model (precision, recall, F1 for relationships, metrics and primary keys); `skipped` without a generated variant.

Run them after any change to grounding, retrieval, the join path resolver or the value index (`apps/api/src/ontologies/grounding/`, `join-paths/`, `value-index/`) and state the outcomes in the PR; after editing the suite's semantics; and before a paid benchmark, since a failing check usually explains the wrong answers that follow. On the 13-dataset fixture the default pack size (`dataAgent.grounding.maxDatasets` 12) holds nearly every dataset, so context-pack recall is close to 1 by construction; it is more telling on the scale pack or a lower `maxDatasets`.

Tests:

- Graders, with hand-computed expectations: `apps/api/src/benchmarks/checks/__tests__/` (CI).
- Routes with a mocked database (inconclusive when not installed or the ontology is not ready, 409, restart): `apps/api/test/benchmark-checks.integration.spec.ts` (CI).
- On a real install (PostgreSQL and Neo4j, fake embeddings, no LLM provider), opt-in:

```bash
cd apps/api
BENCHMARK_CHECKS_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=<throwaway migrated db> \
  BENCHMARK_DB_NAME=<db the test may create and drop> NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
  BENCHMARK_CHECKS_OUT=/tmp/check-run.json \
  npx jest --config ./test/jest.config.js benchmark-checks.pg -w 1
```

### Offline specs

The benchmark tests (`npm test -- benchmark`: `test/benchmark/` and `src/benchmarks/`) need no database, Neo4j or LLM key. `src/benchmarks/trials/__tests__/trial-executor.spec.ts` runs the trial executor against a fake `executeAgent` (events and trace rows a fake provider would produce) for every verdict: pass, wrong result, wrong outcome, agent error, no model output, provider error, timeout, warehouse unreachable; follow-ups reuse the parent chat. They include `test/benchmark/__tests__/ambiguous-date.spec.ts` (#147): an offline regression that feeds every benchmark question, with its reference SQL as the router's query, to the ambiguous-date check. Only the two `expect: clarification` questions may clarify; any other question that clarifies fails the spec.

`test/benchmark/__tests__/conversation-chains.spec.ts` (CTX.2, #1104) is the baseline of epic #1101. For each turn of each of the five follow-up chains it measures what the conversation context holds: estimated tokens, data turns and messages kept, what was dropped, whether the first question and its SQL are still there, and how many messages of the chat were not read. It makes no model call: each earlier answer is a turn summary built by the agent's code from the question's reference SQL. Today, at turn 6 of the six-question chain, the context no longer holds the first question or its SQL. An intended change to the conversation context (or to the chains) changes the spec's baseline table: update it in the same PR and say why.

`test/benchmark/__tests__/research.spec.ts` (DA4.17) checks the research questions and the curated business layer of the fixture pack: 16 answerable questions, four of each kind, plus one `expect: partial` and one `cannot_answer`; every research reference query runs on the DuckDB fixture and returns rows; both business documents validate against the gold model with no problem; every concept a question names exists in the layer; the unanswered concepts are the unmapped ones (`CustomerSatisfaction`); and every mapped entity concept derives the status `mapped`. Grading of research reports (primary finding, `findings`, `unanswered`, `partial`) is covered by `src/benchmarks/grading/__tests__/trial-grade.spec.ts`, the report reader by `src/benchmarks/trials/__tests__/trial-metrics.spec.ts`, and the scorecard's research block by `src/benchmarks/scorecard/__tests__/scorecard.spec.ts`. An arm in Standard mode is graded on `rows` against the same final table and the partial question fails `unanswered`; an arm with `agentMode: deep_research` is graded on the report ([specs/BENCHMARKS.md](specs/BENCHMARKS.md) §8.2).

#### Measuring Deep research

Deep research (epic #333) is measured in three steps, cheapest first. Only the third spends tokens.

1. **Offline specs, no spend, no running API.** From `apps/api`: `npx jest --config ./test/jest.config.js test/benchmark/__tests__ src/data-agent src/benchmarks --silent` covers the research questions and business layer of the pack, the research graph and each stage with a stub model, the budget and stopping rules, the research grading and the research block of the scorecard. A full run of the API suite (`--testPathIgnorePatterns='e2e'`) also runs the architecture specs (`test/architecture/research-concept-tools.spec.ts`, `mcp-no-benchmarks.spec.ts`) and the byte-identical snapshot of Standard mode.
2. **Component checks and estimate, no chat-model call, need a running API.** `app benchmarks checks --wait`, then `app benchmarks run --arm <provider> --category research --estimate` (and the same for `cannot_answer` and `ambiguous_join`, the weakest categories of the Data Agent v2 run). The estimate's pack defaults are the profile of the pre-v2 baseline run, so it overstates Standard trials; read it as an upper bound for Standard. Add `--agent-mode deep_research` to price research arms: with no completed research benchmark on the suite the estimate uses the research caps (`basis.research.source: research_caps`), a ceiling rather than a measurement.
3. **Answer benchmark, spends tokens, needs an LLM key and a budget.** Run two arms of the same provider and model, one Standard and one research:

Start the research arms with `app benchmarks run --arm <provider:model> --agent-mode deep_research` (one benchmark), and the Standard arms of the same provider and model with a second run, or start both kinds in one benchmark from `POST /api/benchmarks` (`arms[].agentMode: "deep_research"` beside a Standard arm; [specs/BENCHMARKS.md](specs/BENCHMARKS.md), "Deep research arms"). A research trial gets `max(trialTimeoutSeconds, research.maxDurationSeconds + 60)` seconds by itself; give the benchmark a `budgetUsd` that covers `research.budgetUsd` per research trial.

Report, per arm: accuracy by category (`research` and every other category), LLM calls and latency p50 and p90, and for the research arm the findings answered, sub-questions, queries, duration, cost and the share of runs stopped by a cap (`metadata.research.stoppedBy`). Compare with `reports/da2-13-fast-path-on/`; no category may fall below it without an explanation, and store the reports under `apps/api/test/benchmark/reports/da4-final/`. Also count how often a metric was "not applied as defined" (`metadata.guards.metricConformance.adapted`) to decide whether the query compiler (#339, #340) is worth building. As of #352 no step 2 or step 3 has been run.

To check the research reference SQL on PostgreSQL as well, load the fixture into a scratch database and run each query by hand:

```bash
cd apps/api
POSTGRES_HOST=localhost POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres BENCHMARK_DB_NAME=knecta_benchmark_check \
  npm run benchmark:fixture
```

`test/benchmark/__tests__/report.spec.ts` checks the developer runner's report, including its `scorecard` (valid against `scorecardSchema`, cost, headline withheld, the verdict mapping). The CLI's `app benchmarks` commands run against a fake API in `tools/app/test/commands/benchmarks.spec.ts` (`cd tools/app && npm test`).


Grounding against a live Neo4j (optional): `apps/api/test/integration/grounding-neo4j.spec.ts` checks ontology-scoped retrieval and the context pack on a real Neo4j 5.18+. It is skipped unless `GROUNDING_NEO4J_URL` is set (CI has no Neo4j). It creates two throwaway ontologies (`da26-test-<random>-a/-b`) with a deterministic fake embedding, and deletes only their nodes afterwards:

```bash
cd apps/api
GROUNDING_NEO4J_URL=bolt://localhost:7687 GROUNDING_NEO4J_USER=neo4j GROUNDING_NEO4J_PASSWORD=... \
  npx jest --config ./test/jest.config.js test/integration/grounding-neo4j
```

### Adding a question

1. Add an entry to `apps/api/src/benchmarks/packs/knecta-fixture/questions.yaml` (fields are documented at the top of the file). Use only invented data; reference SQL must run unchanged on PostgreSQL and DuckDB, with tables written as `knecta_bench.<table>`.
2. Avoid ties where a question asks for "top N" or "the highest", and say "rounded to 2 decimals" (or set `tolerance`) where rounding could differ.
3. For a follow-up, set `followUpOf` to an earlier question's id, with `category: follow_up` when that question is not a follow-up and `category: follow_up_chain` when it is (a chain holds at most 6 questions). For a `research` question, set `concepts` (business concepts of the pack's curated layer) and `expectFindings`; its `referenceSql` returns the final table (the result the primary finding must reach). A partial question also sets `expect: partial` and `unansweredConcepts`.
4. Raise the suite version (see "Suite version" below).
5. Run `npm test -- benchmark`. The unit tests check the file against its schema, run every `referenceSql` against an in-memory DuckDB copy of the fixture (so it must execute and return rows) and require at least 60 questions with at least 6 per category (4 for `information`, 3 for `empty_result`).

To change the fixture, edit the pack's `schema.sql`, `data.ts` and `osi-model.ts` together; a test checks the model against the schema columns and relationships. Changing the model changes its fingerprint, so the next run rebuilds the ontology.

#### Suite version

Any change to the pack that can change a result (a question, a reference SQL, the data, the DDL, the gold model, the verified examples, the value phrases, or the grading rule) raises `version` in `pack.ts` and adds a changelog line (newest first). `pack.ts` also stores the content fingerprint (`computePackFingerprint`: SHA-256 over the parsed questions, verified queries and value phrases, the DDL, the generated data, the gold model and, when the pack has one, the parsed business layer; YAML comments and key order do not count). `src/benchmarks/suites/pack-fingerprint.spec.ts` fails when the content no longer matches the stored fingerprint and prints the new value: raise the version, add the changelog line and store the printed fingerprint. A change to the grading code is not hashed; raise the version by hand. Keep `counts` in `pack.ts` in step; `suite-registry.spec.ts` and the dist check compare them with the content.

#### The pack in the production build

`nest-cli.json` copies `benchmarks/packs/**/*.{sql,yaml}` into `dist` beside the compiled pack (swc builder, `assets`), and the registry reads files relative to the pack's directory. `npm run build && npm run benchmark:verify-dist` (`scripts/verify-benchmark-packs.js`) loads every pack from `dist` and checks its counts and fingerprint; the API Dockerfile runs the same check in its build stage, so an image without the pack files fails to build.

### Unit specs for the answer-time guards (epic #166)

All run offline with `npm test` in `apps/api`; the `*.spec.ts` files sit beside the code under `apps/api/src/data-agent/`.

| Guard | Code under test |
|---|---|
| Concept coverage (DA3.1) | `utils/concept-coverage.ts`: coverage rules, ignored concepts, refusal text, routing edges |
| Empty-result probe (DA3.2) | filter extractor, evidence queries, repair acceptance, Executor and Verifier integration |
| Requirements check (DA3.3) | `utils/question-requirements.ts`: grounding and the SQL checks per kind |
| Answer numbers (DA3.4) | `utils/answer-numbers.ts`: cited and supported numbers, rewrite and fallback |
| Name suggestions (DA3.5) | `utils/name-suggestions.ts`: error parsing per dialect, ranking |
| Information route (DA3.6) | `utils/information.ts`: prompt, empty pack, routing off and on |
| Ambiguous date (#147, #853) | candidate dates, join alternatives, resolution order, round limit; the check on the Planner's plan |
| Competing measures (#853) | `utils/competing-measures.ts`: candidates, what chooses between them, the question, round limit; the graph with the switch on and off |

The benchmark itself (accuracy, calls, latency) has not been run for these guards yet; see [DATA_AGENT.md](specs/DATA_AGENT.md#14-benchmark).

## Data Agent Field Test (#861)

`scripts/field-test.mjs` asks a set of questions to a running Knecta through the web API and records how each answer was made. The set is `apps/api/test/field-tests/oil-and-gas-2026-12.yaml`: the 36 questions of [the field test of December 2026](research/data-agent-field-test-2026-12.md), with the B2 follow-ups, the reply to a clarification question and the pass criterion of each group. It needs an ontology over the same data.

**It spends the tokens of the deployment's model**: about 35,000 per Standard answer, more per Deep research answer. Without `--yes` it says what it would ask and runs nothing. It is not run in CI.

```bash
export KNECTA_URL=https://knecta.example.com
export KNECTA_PAT=pat_...            # data_agent:read and data_agent:write; data_agent:delete for --cleanup
node scripts/field-test.mjs --ontology <id>                                   # what would run; runs nothing
node scripts/field-test.mjs --ontology <id> --out field-test-results/first --yes
node scripts/field-test.mjs --ontology <id> --group F --question C3 --yes     # one group and one more question
node scripts/field-test.mjs --cleanup --out field-test-results/first          # deletes the chats of that run
```

- **One chat per question**, named `Field test <id>`, `--parallel` at a time (default 3). Follow-ups go to the same chat. A clarification question gets the reply of the file, at most three times. `--timeout` (default 1,200 s) limits one question with its follow-ups and replies; an answer that passes it goes on running on the server.
- **Behind an HTTPS proxy,** Node needs `NODE_USE_ENV_PROXY=1` to use `HTTPS_PROXY`.
- **The stored message is the result.** When the stream drops, the script polls the message until it ends. When the drop came before the run started, it opens the stream again.
- **Output:** `<out>/results.json`, written after every turn, and `<out>/results.md` with totals per group and one row per turn: status, seconds, model calls, the longest call and the largest reply (from the traces), tokens, queries, tier, signals, guard outcomes and the Deep research budget. A field the deployed version does not record yet is null. The default folder is `field-test-results/<time>`, which git ignores.
- **No question, answer, SQL, row or date of the data** is in these files. `--keep-answers` adds `<out>/answers.json` with the stored messages, which hold all of them, and is refused for a folder that git would track.
- **It grades nothing.** Read the chats, fill the Verdict column against the pass criterion of the group, then run `--cleanup`.
- **Exit codes:** 0 every question was answered (or `--cleanup` left no chat behind); 1 a question failed, timed out or still asked for clarification (or a chat could not be deleted); 2 nothing was run.
- The token is read from `KNECTA_PAT` only and is never printed.

`--file` takes another set, in YAML or JSON. The options, the requests, the summary and the table are tested against a fake server in `scripts/lib/field-test.test.mjs` (`npm run test:scripts`); `apps/api/test/field-tests/field-test-set.spec.ts` checks the question file.

**A run changes the account that runs it.** Replies to clarification questions can be saved as Data Agent preferences of that account. `--cleanup` deletes the chats of the run only. A later run with the same account applies those preferences instead of asking, so group D is not comparable until they are removed (a chat's menu, "Preferences", or `DELETE /api/data-agent/preferences/:id`). Before a run used as a baseline, use a dedicated account or remove those preferences ([third run](research/data-agent-field-test-2026-12.md#13-third-run-2026-12-25-after-960-961-and-962)).

## Structured-Output Schema Tests (#946)

`apps/api/test/architecture/structured-output-schemas.spec.ts` (offline) turns every schema given to `withStructuredOutput`, directly or through `invokeStructured` or `tracedStructuredCall`, into the OpenAI response format with the client's own conversion, and fails on an error or on a `not` or `default` keyword in the result. It also scans `apps/api/src` and fails for a schema at such a call that is not in its list. Add a new schema to the list; the rule for writing one is in [LLM-PROVIDERS.md](specs/LLM-PROVIDERS.md#openai-capability-table-model-families).

## Password Sign-In Tests (epic #381)

Email and password sign-in has three layers of tests. Design and rules: [SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md), "Password sign-in". Deployment: [guides/PASSWORD-SIGN-IN.md](guides/PASSWORD-SIGN-IN.md).

### Unit and architecture specs

They run with the rest of `npm test` in `apps/api` and need no database. They sit next to the code in `apps/api/src/auth/password/` (`password-hasher.spec.ts`, `password-policy.spec.ts`, `lockout.spec.ts`, `credential.service.spec.ts`, `initial-admin-bootstrap.service.spec.ts`, `password-generator.spec.ts`, `password-sign-in.service.spec.ts`), `apps/api/src/auth-status/password-sign-in-switch.service.spec.ts` (who may switch and the lock-out refusals), plus `apps/api/src/auth/sign-in-methods.spec.ts` and `apps/api/src/auth/guards/jwt-auth.guard.spec.ts`.

`apps/api/test/architecture/password-credentials.spec.ts` reads the source tree and fails when a file outside `src/auth/password/` mentions `user_credentials` or the Prisma delegate, when a file other than `credential.service.ts` calls the delegate, or when a DTO or controller mentions `passwordHash`.

### Mocked-Prisma integration specs

These start the Nest app with the Prisma client mocked (no PostgreSQL, no Google) and call the routes over HTTP with Supertest:

| Spec | Covers |
|---|---|
| `apps/api/test/auth/password-login.integration.spec.ts` | Sign-in success and cookie, `pcr`, rehash, one answer for every failure, lockout (also for unknown emails), the per-address rate limit, 404 while password sign-in is off |
| `apps/api/test/auth/password-change.integration.spec.ts` | Change and first password, current-password check and its lockout, session freshness (`REAUTH_REQUIRED`), other sessions revoked, forced change, PAT refusal, `logout-others` |
| `apps/api/test/users-admin.integration.spec.ts` | Add user, set password, generate, unlock, require change, sign out everywhere, invitations, the users list, who may call, and that no response, audit row or log line holds a password or hash |
| `apps/api/test/auth-status/auth-status.integration.spec.ts` | `GET /api/admin/auth-status` |

```bash
cd apps/api

# All password specs
npm test -- password-login.integration password-change.integration users-admin.integration auth-status.integration password-credentials

# One spec
npm test -- password-login.integration.spec.ts
```

### Password sign-in end to end

Two layers run the whole password feature (AUTH.11, #392, epic #381) against a real PostgreSQL server: four opt-in API specs, and a browser test that drives the real web app. CI runs both in the `password-e2e` job of `.github/workflows/ci.yml`, on the pushes and pull requests that get `full` (see [Continuous Integration](#continuous-integration)) and touch the API, the web app or these files.

#### API specs on PostgreSQL (opt-in)

Four specs in `apps/api/test/` run the real Nest app on a real PostgreSQL database. They are skipped unless `AUTH_E2E_IT=1`. Each creates its own database, migrates it and drops it afterwards (shared helper: `apps/api/test/helpers/auth-pg.helper.ts`).

| Spec | Covers |
|---|---|
| `auth-password-lifecycle.pg.integration.spec.ts` | The lifecycle and the security properties: byte-identical failures for known and unknown emails, Argon2id with a unique salt per user, and no password or hash in a response, a log line or `audit_events` |
| `auth-first-admin-sso.pg.integration.spec.ts` | The first administrator through single sign-on (`INITIAL_ADMIN_AUTH=sso`) with the mocked provider |
| `auth-mixed-mode.pg.integration.spec.ts` | Password and the mocked provider together: a password user signing in with the provider reaches the same account |
| `auth-upgrade.pg.integration.spec.ts` | A database from before the epic, started with no new variable and a single sign-on provider: sign-in page, users, sessions and allowlist kept, every password route answers 404 |

The connection comes from `AUTH_E2E_PG_HOST`, `AUTH_E2E_PG_PORT`, `AUTH_E2E_PG_USER` and `AUTH_E2E_PG_PASSWORD` (default `127.0.0.1:5432`, `postgres`/`postgres`), not from `POSTGRES_*`: `.env.test` points those at port 5433. The user must be able to create databases.

```bash
cd apps/api
AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js -w 2 \
  auth-password-lifecycle.pg auth-first-admin-sso.pg auth-mixed-mode.pg auth-upgrade.pg
```

When you filter specs with `--testPathIgnorePatterns`, do not use `e2e` in a worktree whose path contains "e2e" (for example `worktrees/392-password-sign-in-e2e`): it matches every file. Use `benchmarks-e2e` instead.

#### Excel export spec (opt-in)

`apps/api/test/semantic-model-excel.pg.integration.spec.ts` exports semantic models as workbooks through the real API (#1261). It runs when `EXCEL_EXPORT_IT_DATABASE` names a database it may create, migrate and drop, on the server of the `AUTH_E2E_PG_*` variables; CI runs it beside the Excel job specs. It prints the time for 5,000 fields; `EXCEL_EXPORT_IT_EVIDENCE=<file>` keeps the Adventure Works workbook.

`apps/api/test/ontology-package.pg.integration.spec.ts` exports ontology packages (#1513) with the same switch, on the database `<EXCEL_EXPORT_IT_DATABASE>_package`: the entries against the manifest, a marked secret searched in every entry, and access.

`apps/api/test/ontology-package-import.pg.integration.spec.ts` imports such a package (#1514) with PostgreSQL and Neo4j: the round trip, stop and continue in each step, two API processes, hostile files and access. It runs when `PACKAGE_IMPORT_IT_DATABASE` names a database it may create, migrate and drop (and `<name>_data`); CI runs it in part 2 of the same job.

`apps/api/test/ontology-excel.pg.integration.spec.ts` does the same for ontologies (#1264), with the graph stubbed (no Neo4j). It uses the database `<EXCEL_EXPORT_IT_DATABASE>_ontology`, prints the time for 3,000 concepts with 10,000 attributes and how `GET /api/health/live` answered meanwhile; `EXCEL_EXPORT_IT_ONTOLOGY_EVIDENCE=<file>` keeps the Adventure Works workbook.

```bash
cd apps/api
EXCEL_EXPORT_IT_DATABASE=excel_export npx jest --config ./test/jest.config.js -w 1 'semantic-model-excel\.pg' 'ontology-excel\.pg' 'ontology-package\.pg'
```

`apps/api/test/semantic-model-excel-import.pg.integration.spec.ts` edits exported workbooks and checks and imports them (#1262). It runs when `EXCEL_IMPORT_IT_DATABASE` names such a database; `EXCEL_IMPORT_IT_EVIDENCE=<file>` keeps the report of the Adventure Works check.

```bash
EXCEL_IMPORT_IT_DATABASE=excel_import npx jest --config ./test/jest.config.js 'semantic-model-excel-import\.pg'
```

`apps/api/test/semantic-model-document-jobs.pg.integration.spec.ts` checks and imports YAML and JSON semantic model documents as jobs (OSL.14), beside the routes that do it inside a request, with a 10 MB document while health calls are timed. It takes the same variable and makes `<name>_doc` and `<name>_doc_wh`; CI runs it with the Excel import specs.

```bash
EXCEL_IMPORT_IT_DATABASE=excel_import npx jest --config ./test/jest.config.js -w 1 'semantic-model-document-jobs\.pg'
```

#### Browser test (headful)

The browser test drives the real web app in a headful Chromium window against a throwaway stack: a password-only deployment (no provider, so password sign-in is on; `INITIAL_ADMIN_AUTH=password`), built API (`apps/api/dist`) and built web app (`apps/web/dist`) served with `/api` proxied, as nginx does. It needs a PostgreSQL server (same `AUTH_E2E_PG_*` variables) and runs under a virtual display, never headless (`AGENTS.md`, "Never a headless browser").

```bash
# One time: the Playwright runner and its Chromium
cd tests/e2e && npm install && npx playwright install chromium && cd ../..

xvfb-run -a node scripts/e2e-password.mjs            # builds what is missing, then runs
xvfb-run -a node scripts/e2e-password.mjs --build    # rebuild the API and the web app first
```

- **Files:** `scripts/e2e-password.mjs` (stack and run), `tests/e2e/playwright.password.config.ts`, `tests/e2e/specs/password-sign-in.spec.ts`. `scripts/e2e/stub-neo4j.cjs` is preloaded into the API and answers its start-up check, because Neo4j is not needed to sign in.
- **Settings:** `E2E_DB_NAME` (default `knecta_e2e_password`), `E2E_API_PORT` (3100), `E2E_WEB_PORT` (4330), `E2E_PLAYWRIGHT_BIN` (path of the Playwright runner; default: `tests/e2e/node_modules/.bin`, then the repository root, then the `PATH`), `E2E_NO_SANDBOX=1` (Chromium without its sandbox; set automatically when running as root).
- **Log scan:** when the run ends, the script searches the API's output for every password the test used and for any Argon2 hash; a hit fails the run.

It covers one password-only deployment: the sign-in page with no single sign-on, the first administrator signing in with the environment password and being forced to choose their own, an administrator adding a user with a generated "must change" password, the user choosing their own, wrong passwords to lockout, and an administrator setting a new password (unlock) so the user signs in and chooses again. Mixed mode and the upgrade case are covered by the API specs above.

## Ontology Deletion Tests (epic #744)

Unit and in-memory specs run in CI (`src/ontologies/deletion/__tests__/`, `test/ontology-deletion-guards.integration.spec.ts`, `test/ontology-deletion-preview.integration.spec.ts`, `test/architecture/ontology-deletion.spec.ts`). These specs need a real database and run only when `ONTOLOGY_DELETION_IT_DATABASE` names a throwaway PostgreSQL database with all migrations applied (`POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`; `NEO4J_HOST`, `NEO4J_PORT`, `NEO4J_USER`, `NEO4J_PASSWORD` where Neo4j is used). They delete what they create. CI runs them in part 2 of the job **Semantic Model and Ontology Integration**:

| Spec | Checks |
|---|---|
| `test/ontology-deletion.pg.integration.spec.ts` | A whole deletion; each of the five steps cut half-way and finished by another process; two processes; failures of either database; races with every other writer; an answer that is streaming. It resumes every abandoned deletion in the database it is given |
| `test/ontology-deletion-preview.pg.integration.spec.ts` | The preview's counts, and its answer with Neo4j down |
| `test/semantic-model-in-use.pg.integration.spec.ts` | A semantic model with ontologies is not deleted, also while an ontology is being created |
| `test/ontology-build-claims.pg.integration.spec.ts` | Build claims and abandoned builds (#772), and late Neo4j writes of a build that lost its claim |

```bash
cd apps/api
ONTOLOGY_DELETION_IT_DATABASE=<throwaway database> POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres \
  NEO4J_PASSWORD=<password> npx jest --config ./test/jest.config.js 'ontology-deletion.*\.pg|semantic-model-in-use\.pg|ontology-build-claims\.pg' -w 1
```

## Business Ontology Tests (epic #202)

The business layer (concepts, relationships, mappings; [`specs/ONTOLOGY.md`](specs/ONTOLOGY.md#business-layer)) is tested at four sizes. Only the last two need anything outside the repository.

### The fixtures

| Fixture | Where | Use |
|---|---|---|
| Ossie examples (`flights`, `people`, `sap_business_partner`) | `apps/api/test/fixtures/ossie/` | Validator, rows, projection plan, export and import round trips |
| Small business ontology | `apps/api/test/fixtures/small-business-ontology.ts` | Slices, search and the web graph: a three-role link, a loop, a flag, a concept with two parents, a concept with no link, a fan-out of 20, an inherited link |
| **Large business ontology** | `apps/api/test/fixtures/large-business-ontology.ts` (`buildLargeBusinessOntology(seed = 202)`, deterministic) | The scale target of epic 4.9: 3,000 concepts (2,900 entity, 100 value types), 3,000 relationships (2,000 links, 800 attributes, 200 flags), 12 domains, 40 entity concepts with no link, four-level "kind of" hierarchies (some concepts with two parents), a hub with a fan-out of 150, three-role links, loops, long descriptions and a mix of mapping statuses. `LARGE_FIXTURE` holds the counts |
| In-memory fakes | `apps/api/test/helpers/business-store.fake.ts`, `business-graph.fake.ts` | The store and the Neo4j graph behind the integration specs, so CI needs no database |

`business-slices.scale.spec.ts` (in CI, in-memory graph) and `business-search.service.spec.ts` assert every response is under 300 KB and 500 ms on the large fixture. The web graph tests use the small fixture; `scripts/ux-screens/scaleFixture.mjs` generates a separate 412-concept layer only for the screenshots.

### Live Neo4j projection tests (opt-in)

Two specs run against a real Neo4j and are skipped unless `BUSINESS_NEO4J_URL` is set (CI has no Neo4j). They write throwaway ontology ids and delete only their own nodes:

| Spec | Checks |
|---|---|
| `test/integration/business-projection-neo4j.spec.ts` | The projection of the large fixture equals the plan, node property by node property and edge by edge; a full refresh and a one-concept refresh meet the BO.18 times |
| `test/integration/business-slices-neo4j.spec.ts` | The real graph answers exactly what the in-memory fake answers (small and large fixtures), each response under 300 KB and 500 ms |

```bash
docker run -d --name neo4j-bo -p 7688:7687 -e NEO4J_AUTH=neo4j/changeme123 neo4j:5.26
cd apps/api
BUSINESS_NEO4J_URL=bolt://localhost:7688 BUSINESS_NEO4J_PASSWORD=changeme123 \
  npx jest --config ./test/jest.config.js test/integration/business-
docker rm -f neo4j-bo
```

`BUSINESS_NEO4J_USER` defaults to `neo4j`. The opt-in PostgreSQL specs (`test/business-layer-cascade.pg.integration.spec.ts`, `business-ontology.pg.integration.spec.ts`, `business-seed.pg.integration.spec.ts`, `business-reads.pg.integration.spec.ts`, `ontology-build.pg.integration.spec.ts`) need `BUSINESS_IT_DATABASE` and `POSTGRES_PORT`. CI runs `business-reads.pg` and `ontology-build.pg`.

### The scale script

`scripts/ontology-scale-check.mjs` measures the real endpoints on the large fixture and exits 1 on a miss. It calls `summary`, `overview`, `concepts` (a page and a filtered page), `neighbourhood` (depth 1, a group expanded to the 150-concept cap, depth 3) and `search`, over HTTP to a running API, and prints response size, the first (cold) time and the median of `--runs` repeats per call against the targets of epic 4.9: under 500 ms, under 300 KB per response, at most 150 concepts on the canvas, pages of 50. It does not call the `attributes` or `hierarchy` slices.

```bash
# a running API with Neo4j, and a personal access token (Settings -> Access tokens) of a user with ontologies:read/write
cd apps/api && npm run build && cd ../..
KNECTA_API_URL=http://localhost:8319/api KNECTA_PAT=pat_... KNECTA_ONTOLOGY_ID=<an ontology id> \
  node scripts/ontology-scale-check.mjs --seed
```

`--seed` replaces that ontology's business layer with the large fixture, in process: it reads the current layer version, stores the fixture over it with `BusinessOntologyService.seed`, then refreshes the Neo4j projection with `refreshProjection`, and ends with an error when that refresh fails (it needs `apps/api` built and the API's `POSTGRES_*` and `NEO4J_*` variables in the environment: `POST /import` cannot carry a 2 MB document, the body limit is 1 MiB). Use a throwaway ontology whose status is `ready`: while it is `creating`, its own seed can meet the replacement (409). You can run `--seed` again on the same ontology. Without `--seed` it measures whatever the ontology holds. Search needs an embedding provider for its meaning leg: without one the API answers `mode: "lexical"` and the script says the meaning leg was not measured. The pure parts (targets, verdicts, report, arguments, the steps of `--seed`) are unit-tested in `scripts/lib/ontology-scale.test.mjs`, run by `npm run test:scripts`.

### Large layers (#699)

`business-slices.service.spec.ts` (in CI) reaches the safety limit with the small fixture by lowering `BusinessSlicesService.limits`, and checks paging, the cache bounds and the response cuts.

The sizes were checked once, by hand, with a script that is not in the repository: generated layers (tables of 20 fields, one value concept per field) on a real Neo4j, a 1 GB Node heap, on a busy machine. Cold load is the first `summary` call; the longest block is the longest time the event loop did not run.

| Concepts / relationships | Cold load | Longest block | Index | Peak heap in load |
|---|---|---|---|---|
| 10,500 / 20,000 | 1.2-1.5 s | 97 ms | 22 MB | 62-72 MB |
| 21,000 / 40,000 | 2.4-2.6 s | 94 ms | 43 MB | 124-127 MB |
| 42,000 / 80,000 | 4.6-5.8 s | 110 ms | 86 MB | 234-240 MB |
| 105,000 / 250,000 (over the limit) | 11.7 s | 230 ms | 241 MB | 652 MB |

The largest response was 290.2 KB. These figures cover the slice endpoints only, not the code that reads the whole layer from PostgreSQL.

### Screenshots of the business screens

`scripts/ux-screens/web.mjs` renders every screen of the epic (Business, Mapping, Physical, Domains, overview (with its Show and Arrange states), Explore with results, Browse, Glossary, details, YAML, edit with a problem, the unconnected case) in a headful Chromium under `xvfb-run -a`, desktop and phone, light and dark, into `docs/ux/screenshots/web-ontology-<shot>-<desktop|phone>-<light|dark>.png`.

## Ontology Build Scale Check (epic #690)

`scripts/ontology-build-scale-check.mjs` builds an ontology of a given size and says whether the build stays inside the production limits. Run it after a change to the graph load, the business seed, the projection, the embeddings or the build progress.

It runs the API's own services from `apps/api/dist` in one process, through `OntologiesService`, against a real PostgreSQL and Neo4j. Embeddings are a stub, so it spends nothing. The value index and verified queries are not part of the run: both need a warehouse.

It needs:

- `apps/api` built (`cd apps/api && npm run build`).
- A **throwaway** PostgreSQL database with the migrations applied (`POSTGRES_HOST` and `POSTGRES_DB` must be set; there is no default).
- A Neo4j with a 512 MB heap, as in production (`NEO4J_HOST`, `NEO4J_PORT`, `NEO4J_USER`, `NEO4J_PASSWORD`). Use a throwaway one too.

```bash
export POSTGRES_HOST=127.0.0.1 POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres POSTGRES_DB=knecta_scale
export NEO4J_HOST=localhost NEO4J_PORT=7687 NEO4J_USER=neo4j NEO4J_PASSWORD=...
node scripts/ontology-build-scale-check.mjs --tables 65 --yes-throwaway-database
node scripts/ontology-build-scale-check.mjs --tables 2000 --extra-checks --yes-throwaway-database
```

| Option | Meaning |
|---|---|
| `--tables N` | Tables of the generated semantic model (required) |
| `--fields N` | Fields per table (default 20) |
| `--embedding-delay-ms N` | Wait of the stub embedding provider per call (default 0) |
| `--extra-checks` | Also read what the ontology page reads, rebuild and delete |
| `--chats <n>` | With `--extra-checks`, give the ontology `n` chats before the delete: 6 messages, 8 traces (20 KB prompt, 2 KB response) and 1 rating each, a shared link for every tenth |
| `--yes-throwaway-database` | Required. Without it the script does nothing |

The report has one line per build step: state, seconds, longest block of the main thread, peak heap and process memory, counts and error code. It also shows the stored build, the ontology status, `projection_stale` and the time of the seed transaction.

| Target | Limit |
|---|---|
| Every step | `done`, the stored build `completed`, the ontology `ready`, `projection_stale` false |
| Longest block of the main thread | under 1,000 ms |
| Peak process memory, with `NODE_OPTIONS=--max-old-space-size=1024` (set by the script) | under 1,300 MB (10^6 bytes) |
| Seed transaction | under 30 s, half of its 60 s limit |
| With `--extra-checks` | the same block and memory limits for the page reads, rebuild and delete; no business slice response of 300 KB or more; the deletion answers in under 2 s, ends all five steps and leaves no row or graph node; its preview has the right counts |

Exit codes: 0 every target met, 1 a target missed (also a crash of the build, such as out of memory), 2 not run or not cleaned up, 130 interrupted.

The script removes the rows and graph nodes it created, also after a failure or Ctrl-C (the Neo4j indexes stay). The build runs in a second process, so a crash of it does not stop the cleanup.

It is **not run in CI**: a large size takes many minutes and needs memory and a Neo4j that the CI jobs do not set up. The pure parts (options, generated model, targets, report) are in `scripts/lib/ontology-build-scale.mjs`, tested by `npm run test:scripts`, which CI runs.

### Last measured

Measured on 2026-12-24 on a machine with 4 cores and 16 GB:

- Options `--embedding-delay-ms 300 --extra-checks`, 20 fields per table.
- Real PostgreSQL and Neo4j (512 MB heap), stub embeddings, Node heap 1024 MB.

| Tables | Create | Rebuild | Delete | Longest block, whole run | Peak heap | Peak process memory | Seed transaction | Verdict |
|---|---|---|---|---|---|---|---|---|
| 65 | 7.6 s | 4.0 s | 0.8 s | 137 ms | 225 MB | 376 MB | 0.2 s | all targets met |
| 500 | 39.2 s | 16.3 s | 6.5 s | 204 ms | 277 MB | 570 MB | 1.2 s | all targets met |
| 1,000 | 84.8 s | 30.9 s | 13.9 s | 173 ms | 340 MB | 757 MB | 2.5 s | all targets met |
| 2,000 | 176.7 s | 67.0 s | 27.5 s | 232 ms | 504 MB | 1,062 MB | 5.3 s | all targets met |

**With change history (#1165)**, measured on 2026-12-26 with `--extra-checks` and no embedding delay, on the same 4 cores with other work running. The seed also stores version 1 of the layer:

| Tables | Seed transaction, before / after | Longest block of create, before / after | Peak process memory of create, before / after |
|---|---|---|---|
| 500 | not measured / 3.5 s | not measured / 184 ms | not measured / 556 MB |
| 2,000 | 6.6 s / 14.5 s | 357 / 353 ms | 939 / 996 MB |

The rebuild of 2,000 tables, which stores no version, blocked the main thread for 1,312 ms before the change (a miss) and 921 ms after it: under load that figure is close to its limit.

**Deletion in the background (epic #744)**, measured on 2026-12-24 with `--extra-checks --chats <n>` and no embedding delay. Other work ran on the same 4 cores, so the times are rough:

| Tables, chats | Answer (202) | Preview, first read | Graph | Glossary | Chats | Rest | Delete, total | Longest block | Peak process memory, delete / whole run | Rows and nodes left |
|---|---|---|---|---|---|---|---|---|---|---|
| 500, 0 | 18 ms | 0.2 s | 2.3 s | 8.0 s | 0.0 s | 0.4 s | 10.7 s | 9 ms | 536 / 557 MB | 0 |
| 1,000, 0 | 25 ms | 0.2 s | 4.8 s | 16.4 s | 0.0 s | 0.1 s | 21.4 s | 8 ms | 781 / 781 MB | 0 |
| 2,000, 0 | 27 ms | 0.2 s | 10.3 s | 33.6 s | 0.0 s | 0.3 s | 44.4 s | 78 ms | 920 / 1,047 MB | 0 |
| 2,000, 1,000 | 31 ms | 0.1 s | 8.4 s | 31.7 s | 3.2 s | 0.3 s | 43.7 s | 76 ms | 1,201 / 1,239 MB | 0 |

The answer and the preview are service calls, without HTTP. The memory peak is that of the rebuild before the deletion, close to the limit of 1,300 MB. The value index, verified queries and Doctor history had no rows, so a large value index is not measured.

These are one run per size. The speed of a real embedding provider changes the time of the embedding steps (`embed_graph`, `embed_concepts`), and so of create and rebuild.

## Ontology Doctor Tests (epic #565)

The unit specs (`apps/api/src/ontologies/doctor/__tests__/`), the architecture specs (`test/architecture/ontology-doctor*.spec.ts`) and the web specs need no database. The specs on a real database are opt-in and skipped unless `ONTOLOGY_DOCTOR_IT=1`.

**End-to-end scenario** (`apps/api/test/ontology-doctor.e2e.spec.ts`): the source of an ontology changes (a column renamed, a type changed, a table dropped, access revoked, a table added) and the check-up must say what broke, what it affects and how to treat it, while changing nothing. It needs PostgreSQL (application database and warehouse) and Neo4j, and no LLM key: the model and ontology come from a fixture.

```bash
docker run -d --name pg-doctor -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:16
docker run -d --name neo4j-doctor -p 7687:7687 -e NEO4J_AUTH=neo4j/knecta-neo4j neo4j:5
cd apps/api
npm run prisma:generate
ONTOLOGY_DOCTOR_IT=1 \
AUTH_E2E_PG_HOST=127.0.0.1 AUTH_E2E_PG_PORT=5432 AUTH_E2E_PG_USER=postgres AUTH_E2E_PG_PASSWORD=postgres \
NEO4J_HOST=127.0.0.1 NEO4J_PORT=7687 NEO4J_USER=neo4j NEO4J_PASSWORD=knecta-neo4j \
  npx jest --config ./test/jest.config.js -w 1 test/ontology-doctor.e2e.spec.ts
docker rm -f pg-doctor neo4j-doctor
```

The variables are those of the CI job **Ontology Doctor End to End** (`.github/workflows/ci.yml`). The PostgreSQL user needs to create databases and roles; each spec makes, migrates and drops a database of its own. Replace the two containers with your own servers if you have them.

A rebuild answers while the ontology is still building, so a spec that rebuilds waits for the `ontology.rebuilt` audit event and then reads `build.report.verifiedQueries` from the ontology.

The other real-database specs of the Doctor are `test/ontology-doctor-*.pg.integration.spec.ts` and run the same way, with `'ontology-doctor.*\.pg'` as the pattern.

`test/ontology-doctor-query-datasets.pg.integration.spec.ts` covers datasets from a query (#675): a dropped table, a dropped column, a repeated key and a function that writes, through the HTTP API, with one PostgreSQL as application database and warehouse. It needs only PostgreSQL (the graph check is replaced by a stand-in) and no LLM key:

```bash
cd apps/api
ONTOLOGY_DOCTOR_IT=1 npx jest --config ./test/jest.config.js -w 1 test/ontology-doctor-query-datasets.pg.integration.spec.ts
```

`test/ontology-doctor-query-datasets-adversarial.pg.integration.spec.ts` needs the same and runs the same way. It breaks the warehouse under a query dataset in many ways (tables, columns, failures that only rows show, access, a query that writes or hangs, an acknowledged finding) and checks that no check-up writes or repeats the query or a value.

**Scale.** To record how the Doctor behaves on a large ontology, seed the 3,000-concept ontology with [the scale script](#the-scale-script) (`--seed`). Create the ontology first and wait until its status is `ready` before you run `--seed`: the seed of a new ontology runs in the background and would otherwise meet the replacement. The targets and the last measured values are in [specs/ONTOLOGY-DOCTOR.md](specs/ONTOLOGY-DOCTOR.md#17-scale).

## Semantic Model Authoring Tests (epic #618)

**End-to-end story** (`apps/api/test/semantic-model-authoring.e2e.spec.ts`): through the HTTP API, a table becomes a dataset with its foreign key, a relationship and a metric are added by hand, each is checked and accepted, the dataset is renamed and the ontology is built. It needs PostgreSQL (application database, and a warehouse read by a login that only reads) and, for the ontology build, Neo4j. No LLM key. It runs only with `SEMANTIC_AUTHORING_IT=1`; the `AUTH_E2E_PG_*` variables are those of the Doctor specs above.

```bash
cd apps/api
SEMANTIC_AUTHORING_IT=1 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=knecta-neo4j \
  npx jest --config ./test/jest.config.js 'semantic-model-authoring\.e2e' -w 1
```

Without `NEO4J_HOST` the two ontology steps are reported as skipped and the rest runs. With `CI` set they are never skipped.

The epic's other real-database specs: `ELEMENT_AUTHORING_IT=1` for `semantic-model-element-authoring.pg`, and `SMA_TABLES_IT_DATABASE=<throwaway database>` with `POSTGRES_*` for `semantic-model-authoring-tables.pg`. CI runs all three in part 1 of the job **Semantic Model and Ontology Integration**.

**A connection for a dataset query (#1325).** `semantic-model-sources-query-connection.pg.integration.spec.ts` proves on real PostgreSQL what `from-query` stores when the connection is new to the model. It runs only with `ELEMENT_AUTHORING_IT=1`, against the server of the `AUTH_E2E_PG_*` variables, with a user that may create databases. CI runs it in part 1 of the same job (the pattern `semantic-model-sources.*\.pg`). `dataset-query-other-connection.integration.spec.ts` checks `datasetSource` on the four routes over HTTP, with a mocked database, and runs in the normal suite.

```bash
cd apps/api
ELEMENT_AUTHORING_IT=1 npx jest --config ./test/jest.config.js semantic-model-sources-query-connection.pg -w 1
```

## Query Dataset Readers Tests (#673)

`apps/api/test/dataset-query-readers.pg.integration.spec.ts` runs drift, the value index, import, export and the tables that are not in the model over datasets from a query, on a real PostgreSQL through the real driver. It checks the result columns after a table changes and that the read-only session stops a function that writes. No LLM key is needed. It runs only when `QUERY_READERS_IT_DATABASE` names a throwaway database; the login in `POSTGRES_*` must be allowed to create roles. The test creates and drops its own schema and role.

```bash
cd apps/api
QUERY_READERS_IT_DATABASE=qds673 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  npx jest --config ./test/jest.config.js dataset-query-readers.pg
```

## Query Over Several Connections Tests (#676)

`apps/api/test/dataset-query-cross-source.pg.integration.spec.ts` runs a dataset query over several connections on real PostgreSQL databases through the real driver, with DuckDB joining the rows. The data lake side is a stand-in DuckDB session, so no real file connection is exercised. No LLM key is needed. It runs only when `QUERY_CROSS_IT_DATABASE` names a throwaway database. The test also creates and drops `<name>_crm`, so the login in `POSTGRES_*` must be allowed to create databases.

```bash
cd apps/api
QUERY_CROSS_IT_DATABASE=qds676 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  npx jest --config ./test/jest.config.js dataset-query-cross-source.pg
```

`apps/api/test/ontology-doctor-query-cross-source.pg.integration.spec.ts` checks the Ontology Doctor on such a dataset. It boots the real application over HTTP, with a real application database and two PostgreSQL databases, each its own connection. It covers:

- the quick check-up and the full examination of a healthy model;
- a repeated key, a join that matches nothing, a removed table on either connection, one table name on both connections, and a connection that cannot be opened;
- the export and the Data Agent's guard;
- the semantic model routes that read a dataset (review, remap, drift, export and import, regeneration, recheck, tables from the catalog);
- starter questions, verified queries, a rebuild, the value index, the profile and the one row cap.

It needs no Neo4j (the graph is a stand-in) and no model call. Like the other Doctor PostgreSQL specs, it runs with `ONTOLOGY_DOCTOR_IT=1` and reads the server from `AUTH_E2E_PG_*`:

```bash
ONTOLOGY_DOCTOR_IT=1 npx jest --config ./test/jest.config.js -w 1 test/ontology-doctor-query-cross-source.pg.integration.spec.ts
```

### Adversarial and security specs of #676

Unit specs run with `npm test`: `src/connections/drivers/__tests__/read-only-sql.security.spec.ts` (validator), `datalake-catalog-only.spec.ts`, and under `src/semantic-models/`: `sources/__tests__/{cross-source-types,cross-source-relation,dataset-query-system-catalog,sensitive-columns,table-source-problem}.spec.ts`, `__tests__/patch-query-datasets.spec.ts`, `regeneration/__tests__/drift-rate-limit.spec.ts`.

Two opt-in specs need a throwaway PostgreSQL server on 127.0.0.1, given as `QUERY_CROSS_ADV_PG_PORT` (`QUERY_CROSS_ADV_PG_PASSWORD` is the password of `postgres`, default `postgres`). They create their own databases.

```bash
cd apps/api
QUERY_CROSS_ADV_PG_PORT=54704 npx jest --config ./test/jest.config.js dataset-query-cross-source-fidelity
# Must start in a zone ahead of UTC; in UTC the spec is skipped
TZ=Asia/Tokyo QUERY_CROSS_ADV_PG_PORT=54704 npx jest --config ./test/jest.config.js dataset-query-cross-source-timezone
ONTOLOGY_DOCTOR_IT=1 npx jest --config ./test/jest.config.js -w 1 test/ontology-doctor-query-cross-source.adversarial
```

Test titles that start with `DEFECT:` record the fault that was found. The fix commit (`c79fd5ce`) reported two failures that remained: one asserts a 40-digit numeric that DuckDB cannot hold, and one was [#740](https://github.com/marinoscar/knecta/issues/740), fixed since ([names in the SQL a driver builds](specs/DATABASE-CONNECTIONS.md#names-in-the-sql-a-driver-builds)).

## S3 Credentials in DuckDB

`apps/api/test/s3-duckdb-secret.integration.spec.ts` ([#741](https://github.com/marinoscar/knecta/issues/741)) uses the real `httpfs` extension against an S3-compatible store. It writes a Parquet file, reads the table through `S3Driver`, and checks in a raw session that `duckdb_settings()` holds no key and `duckdb_secrets()` is redacted. It runs only with `S3_IT_ENDPOINT`. It needs the `duckdb` native module and access to `extensions.duckdb.org` (or the extension already installed). CI runs it in the job **Dataset Query Integration** with moto as the store.

```bash
python3 -m venv /tmp/moto && /tmp/moto/bin/pip install 'moto[server]'
/tmp/moto/bin/moto_server -H 127.0.0.1 -p 5555 &
cd apps/api
S3_IT_ENDPOINT=http://127.0.0.1:5555 S3_IT_ACCESS_KEY_ID=knecta-it-id \
S3_IT_SECRET_ACCESS_KEY=knecta-it-planted-key S3_IT_BUCKET=knecta-it \
  npx jest --config ./test/jest.config.js s3-duckdb-secret -w 1
```

The bucket is created when it is missing. The spec writes under its own folder and deletes the file it wrote.

## Azure Credentials in DuckDB

`apps/api/test/azure-duckdb-secret.integration.spec.ts` ([#741](https://github.com/marinoscar/knecta/issues/741)) uses the real `azure` extension. The store is a small HTTP server inside the spec, not Azure. It reads a table through `AzureBlobDriver` with a SAS token and with an account key, and checks that errors, settings and secrets show neither, and that the extension copies no `AZURE_*` variable into its settings. It runs only with `AZURE_IT=1` and needs the `duckdb` native module and access to `extensions.duckdb.org` (or the extension already installed). CI runs it after the S3 spec.

```bash
cd apps/api
AZURE_IT=1 npx jest --config ./test/jest.config.js azure-duckdb-secret -w 1
```

## Trace Retention Tests

`trace-retention.pg.integration.spec.ts` (Data Agent answers, #519) and `semantic-model-trace-retention.pg.integration.spec.ts` (AI suggestions and drafts, #741) run the two daily jobs on a real PostgreSQL. Each creates, migrates and drops its own database, because the jobs delete across the whole table. They use the `AUTH_E2E_*` variables of [Password sign-in end to end](#password-sign-in-end-to-end); CI runs both in the job **Password Sign-in End to End**.

```bash
cd apps/api
AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js 'trace-retention\.pg' -w 1
```

`ai-usage-retention.pg.integration.spec.ts` (#994) does the same for the AI usage ledger:

```bash
AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js 'ai-usage-retention\.pg' -w 1
```

`ai-usage.pg.integration.spec.ts` (#1000) is the end-to-end proof of AI usage. Through the HTTP API of the real application it generates a semantic model, builds its ontology, asks the Data Agent and MCP, and runs a benchmark, then checks the daily caps, the statistics, the export, the retention job and that no usage row, audit row or log line holds a prompt or an answer. Only `fetch` to api.openai.com is faked (`test/helpers/fake-openai.ts`), so no key is used, and the expected figures are those the fake reported. It needs PostgreSQL and Neo4j, creates and drops its own two databases, and its steps build on each other, so run the whole file. CI runs it in part 1 of the job **Semantic Model and Ontology Integration**:

```bash
SEMANTIC_AUTHORING_IT=1 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=<password> npx jest --config ./test/jest.config.js 'ai-usage\.pg' -w 1
```

## Registered Models: Upgrade and Benchmarks (#1395)

Three specs on real PostgreSQL. The model providers are stubs in the test process, so no request leaves the machine and no key is needed:

| Spec in `apps/api/test/` | Proves |
|---|---|
| `llm-models-upgrade-requests.pg.integration.spec.ts` | A database of the version before registered models, with every provider type, Agent configuration for each step, chats and personal defaults, sends the same requests after the upgrade, but for provider type `openai`, which since #1562 calls the Responses API: its requests are a second table, and with `llm.openaiResponsesApi.enabled` off it sends the old ones. Provider type `azure_openai` sends the old requests with `llm.azureOpenaiResponsesApi.enabled` off, the default; with it on (#1563) it calls the Responses API at its v1 address, with requests of their own table. What the old version sent is a table in the file, written from its code |
| `benchmark-registered-models.pg.integration.spec.ts` | An arm on a registered model sends the same requests after the model is changed, switched off or deleted, on another API process too; a provider that is off, deleted or moved is refused |
| `benchmark-registered-models-run.pg.integration.spec.ts` | A whole benchmark through the HTTP API, with schema-only arms: estimate, trials, budget, unknown cost, scorecard and the names in AI usage |

```bash
cd apps/api
MIGRATION_IT=1 npx jest --config ./test/jest.config.js llm-models-upgrade-requests benchmark-registered-models -w 1
```

They create and drop their own databases (`knecta_1395_*`) on the server of the `AUTH_E2E_PG_*` variables (default `127.0.0.1:5432`, `postgres`/`postgres`). CI runs them in part 1 of the job **Semantic Model and Ontology Integration**.

A trial through the ontology with a registered model needs Neo4j and is not among them; the unit tests of the trial executor cover how such a trial gets its model.

## Datasets From a Query, End to End (#677)

`apps/api/test/dataset-query-e2e.pg.integration.spec.ts` follows a dataset from a query through the HTTP API: test, create and check, a relationship and a metric, the ontology build, a Data Agent answer, both Ontology Doctor check-ups, a dropped column and the source changes guard. It does this over one connection and over two. The warehouses, logins, checks, Neo4j graph and DuckDB are real. The Data Agent's chat model and the embeddings are stand-ins, so no key is used and no model's accuracy is measured. The semantic model starts as one table dataset that the spec writes.

It runs only with `BENCHMARK_E2E_IT=1`. CI runs it in the job **Benchmarks End to End (fake model)**. To run it locally you need PostgreSQL and Neo4j. `POSTGRES_DB` is a migrated, throwaway Knecta database whose user can create databases and roles:

```bash
cd apps/api
BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_677 \
  NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=knecta-neo4j \
  npx jest --config ./test/jest.config.js 'dataset-query-e2e\.pg' -w 1
```

Without Neo4j, a local run can add `E2E_MEMORY_GRAPH=1`, which holds the graph in memory. It is refused when `CI` is set. The spec switches `dataAgent.guards.sourceChanges` on and lowers `dataAgent.research.intermediateRowCap` for one step, and puts both back.

CI runs the other opt-in PostgreSQL specs of query datasets in the job **Dataset Query Integration** (`dataset-query-integration` in `.github/workflows/ci.yml`): `dataset-query-authoring.pg`, `dataset-query-test.pg`, `dataset-query-proofs.pg`, `dataset-query-readers.pg`, `dataset-query-data-agent.pg`, `datasets-only.pg` (#736: a decoy schema the login can read is refused in Standard, Deep research and verified query validation), `dataset-query-cross-source.pg` and `dataset-query-cross-source-fidelity.adversarial.pg`, with `dataset-query-cross-source-timezone.pg` as its own step under `TZ=Asia/Tokyo`. The job also runs `semantic-model-relationship-proof.pg`, the relationship proof over tables: the fixture's joins, and the counts of the proof statements (#759).

`apps/api/test/semantic-model-profile-values.pg.integration.spec.ts` checks the statement that reads the top values of up to 50 columns at once (#756): it gives what one statement per column gives, on text, enum and uuid columns with odd names; it falls back to one per column when PostgreSQL refuses it; and after a time limit no second statement is sent. It also checks unique keys (#775): a column that repeats or is empty only after the sample is no key, with one statement more, and none when the sample held the table. It runs only when `SMQ_VALUES_IT_DATABASE` names a throwaway database, also in the job above, and creates and drops its own schema. The DuckDB cases are in `datalake-addresses.spec.ts`, in the normal suite.

```bash
cd apps/api
SMQ_VALUES_IT_DATABASE=it756 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres \
  npx jest --config ./test/jest.config.js semantic-model-profile-values.pg
```

`apps/api/test/driver-names.pg.integration.spec.ts` checks that the PostgreSQL driver, and the discovery service over it (the distinct values of the value index), read the table they are asked for when names hold a hyphen, a space, a dot, a quote, mixed case or an accent (#740); every odd name has decoy tables beside it. It runs only when `DRIVER_NAMES_IT_DATABASE` names a throwaway database, creates and drops its own schemas, and has its own step in the same CI job:

```bash
cd apps/api
DRIVER_NAMES_IT_DATABASE=it740 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres \
  npx jest --config ./test/jest.config.js driver-names.pg
```

## Long-running Work

`apps/api/test/long-running/` proves that work that takes a while does not depend on the request or the browser that started it, and that a restart leaves nothing "running" for ever (#832, epic #812). One table of processes (`processes.ts`) and the same cases over every row (`long-running.pg.integration.spec.ts`).

The API processes are real (`src/main.ts`, over HTTP) on a real PostgreSQL and Neo4j. The chat model, the embeddings and the object storage are fakes (`api-process.ts`); the warehouse is a database the test creates on the same PostgreSQL. No provider is called and no token is spent. Each process has one place where the fake can hold the work in its middle. The scheduled Ontology Doctor check-ups are off in the test's system settings (`ontologyDoctor.schedule.enabled`, #1019), and each scheduler tick is written to the API process log with the number of check-ups it started.

| Case | What it does | What it proves |
|------|--------------|----------------|
| Dropped connection | Starts the work, destroys the client socket (and the progress stream, where there is one), lets the work go on | The work runs to its normal end, and polling `GET` reports it |
| Restart | Holds the work, sends `SIGKILL` (no shutdown code runs, no claim is released), moves the stored heartbeats 3 minutes back, starts a new process and runs its sweep | A deletion and a benchmark run are resumed and completed; all other work ends `interrupted` |
| Start again | Starts the same work after the restart | Nothing stale refuses it |
| Two processes | A second process starts on the same database and sweeps while the work is live | A live job is never ended by another process |

| Process | After a restart | Held at |
|---------|-----------------|---------|
| Ontology create, rebuild, build retry | interrupted | embeddings |
| Ontology deletion | resumed | graph deletion |
| Ontology Doctor check-up | interrupted | first stage |
| Value index refresh | interrupted | column statistics |
| Semantic model generation and regeneration | interrupted | model call |
| Bulk synonym suggestions | interrupted | model call |
| Semantic model deletion | resumed | last step |
| Data import | interrupted | upload of a table |
| Data Agent answer, Standard and Deep research | interrupted | model call |
| Benchmark run | resumed (the trial in flight is an error, `interrupted`) | model call |
| Benchmark suite install and uninstall | interrupted | loading or dropping the data |
| Benchmark generated semantics, component checks, public pack install | interrupted | model call, embeddings, gold SQL check |

Cases that do not apply are listed as skipped tests with their reason: a deletion is not started again (it finishes and its object is gone); the benchmark runner has no two-process case (it assumes one API process, see `docs/specs/BENCHMARKS.md`, "One at a time"; several replicas are #801); semantic model validate and import, schema drift, relationship and metric recheck and the dataset query test are one request that stores no running state.

```bash
# A database of its own: the test EMPTIES it. migrate deploy creates it.
cd apps/api
POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=long_running_it npm run prisma:migrate
LONG_RUNNING_IT_DATABASE=long_running_it POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  NEO4J_PASSWORD=... BENCHMARK_DB_NAME=knecta_benchmark_long_running \
  npx jest --config ./test/jest.config.js -w 1 'long-running\.pg'
```

The PostgreSQL user must be able to create databases and roles. It takes about 3 minutes. CI runs it in the job "Long-running Work on PostgreSQL". The output ends with one line per process and the result of each case. The logs of every API process are in `knecta-long-running-*` in the temporary directory.

A new long-running process gets a row in `processes.ts`: how it is started and read, the gate that holds it, and how it ends after a restart.

`long-running.pg.drain.integration.spec.ts` (#1405) uses the same processes with a stop signal: with `SHUTDOWN_DRAIN_SECONDS` an answer (Standard, Deep research, MCP `ask_question`) is finished before the process exits, one over the limit ends `interrupted`, background jobs are given back at the signal, without the variable the process exits within 3 s, the answer of a killed process is interrupted within 30 s, and a process whose event loop is blocked for 12 s loses none. The command above runs both files (about 3 more minutes).

### Two servers: the graph in memory (#1404)

`graph-version.pg.integration.spec.ts` uses the same harness with two API processes, A and B, on one PostgreSQL and one Neo4j. A rebuilds (also a failed build and a retry), connects a semantic model and deletes; B's next context pack and join path must be the new ones. It holds a load on B across a rebuild, and a write of the business projection on A across a newer one on B. It takes about 1 minute, and runs in the same CI job.

```bash
# A database of its own: the test EMPTIES it. migrate deploy creates it.
cd apps/api
POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=graph_version_it npm run prisma:migrate
GRAPH_VERSION_IT_DATABASE=graph_version_it POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  NEO4J_PASSWORD=... BENCHMARK_DB_NAME=knecta_benchmark_graph_version \
  npx jest --config ./test/jest.config.js -w 1 'graph-version\.pg'
```

### Two servers as one (#1407)

`multi-server.pg.integration.spec.ts` checks with two API processes, A and B, that what one did or counted holds on the other: after A rebuilds an ontology, the next Data Agent answer of B is written on the new graph; a stop request sent to the process that does not write an answer ends it `cancelled`; "Answer now" sent to the process that does not write a Deep research answer has its report written; a request limit is used up by both processes together (429 on both); and a `private_key_jwt` proof accepted by one is refused by the other. It takes less than a minute, and runs in the same CI job.

```bash
# A database of its own: the test EMPTIES it. migrate deploy creates it.
cd apps/api
POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=multi_server_it npm run prisma:migrate
MULTI_SERVER_IT_DATABASE=multi_server_it POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  NEO4J_PASSWORD=... BENCHMARK_DB_NAME=knecta_benchmark_multi_server \
  npx jest --config ./test/jest.config.js -w 1 'multi-server\.pg'
```

### In the browser: a dropped network and a reload (#832, epic #812)

A real browser drives the web app against a throwaway stack and, in the middle of a background process, loses the network or reloads the page. Five processes: semantic model generation, a data import, an ontology build, an Ontology Doctor check-up and a Deep research answer.

```bash
xvfb-run -a node scripts/e2e/long-running.mjs            # build what is missing, then run
xvfb-run -a node scripts/e2e/long-running.mjs --build    # rebuild the API and the web app first
xvfb-run -a node scripts/e2e/long-running.mjs -- -g "data import"   # arguments after -- go to Playwright
xvfb-run -a node scripts/e2e/long-running.mjs --serve    # no test: keep the stack up, until Ctrl+C
```

Headful only (`AGENTS.md`, "Never a headless browser"); no trace is recorded.

| Case | Asserted |
|---|---|
| Network away at least 20 s, the job ending meanwhile | The amber "Connection lost" notice appears, whole and in the viewport; no error element appears at any moment (the alert role, or MUI's error colour on an alert, field, chip, progress bar or badge; a red Delete or Stop button is not one); the result shows with no reload |
| Reload in the middle | The progress view comes back and the job reaches its end |

- **Timing.** The notice needs three failed polls (3, 6 and 12 seconds apart at the longest), so it can take about 23 s. A test stays offline until the notice shows, and never less than 20 s; the time is printed per test.
- **The cut.** The browser's offline mode refuses new requests only: an open event stream keeps delivering. The script's web server therefore also drops its open `/api` connections (`POST /__e2e/cut`), as a lost network does.
- **The middle.** `scripts/e2e/long-running-stubs.mjs` stands in for the model (chat and embeddings), the S3 bucket and, as a TCP proxy, the warehouse. A test holds one of them at a gate, so no test sleeps to reach the middle and no job ends early. No provider key is used.
- **Reaching the model.** A stored provider is called at its own address whatever the environment says, so the script preloads `scripts/e2e/api-outbound-guard.cjs` into the API: it sends requests for `https://api.openai.com/v1` to the stand-in and answers the OSI specification download on GitHub with a 404 (the API then uses its bundled copy). Any other host that is not this machine or the stack's PostgreSQL and Neo4j is refused, and the run fails and names it.
- **Data.** The built-in sample suite, installed through the API, and a three-row CSV.
- **Data import.** It is started from `/data-imports/new`, which a reload turns into the page of the import; a reload of the import's own page is tested too.
- **Known limit, asserted as it is.** A Deep research answer reloaded while it runs shows its activity line and "Answer now", not its brief and findings, which are stored only when it ends.

**Needs:** PostgreSQL that can create databases and roles (`E2E_PG_HOST`, `_PORT`, `_USER`, `_PASSWORD`; default `127.0.0.1:5432`, `postgres`/`postgres`), Neo4j (`NEO4J_HOST`, `_PORT`, `_PASSWORD`; default `127.0.0.1:7687`, `neo4j`/`knecta-neo4j`), and the Playwright runner with Chromium (one time: `cd tests/e2e && npm install && npx playwright install chromium`; a preinstalled `playwright` on the `PATH` works too). The script creates and drops `knecta_e2e_long` (`E2E_DB_NAME`) with its sample warehouse, and deletes the graphs it made. Ports: API 3183, web 4383, stand-ins 4384 to 4386 (`E2E_API_PORT`, `E2E_WEB_PORT`, `E2E_MODEL_PORT`, `E2E_S3_PORT`, `E2E_PROXY_PORT`). When a run fails, the API log is kept in the work directory (`E2E_WORK_DIR`).

**Files:** `scripts/e2e/long-running.mjs` (stack and run), `scripts/e2e/long-running-stubs.mjs`, `scripts/e2e/api-outbound-guard.cjs`, `tests/e2e/playwright.long-running.config.ts`, `tests/e2e/specs/long-running.spec.ts`.

**CI:** the `long-running-e2e` job of `.github/workflows/ci.yml`, on the pushes and pull requests that get `full` (see [Continuous Integration](#continuous-integration)) and touch the API, the web app or these files. It runs in two parts, "Long-running Work in the Browser (1/2)" and "(2/2)", each with its own service containers and its own throwaway stack: the tests cannot share a stack in parallel, because the network cut drops every open connection of the stack. Part 1 runs the semantic model generation and data import tests (`-g "semantic model generation|data import"`), then the question usage test. Part 2 runs every other test of the spec (`--grep-invert` on the same pattern), so a test added later runs there with no workflow change, then the change history test and the [semantic context journey](#in-the-browser-semantic-context-journey-1351). Each part builds both apps and takes less time than the whole.

### In the browser: question usage (#1060, epic #1051)

One headful test of the Questions tab, on the same throwaway stack, with the same needs, ports and `E2E_*` variables as above.

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite question-usage
```

`--suite` picks the spec: `tests/e2e/specs/question-usage.spec.ts`. The stand-in model answers the questions in `scripts/e2e/question-usage-questions.mjs`; no provider is called.

| Step | Asserted |
|---|---|
| Ask four questions in chats | Administration > Answers > Questions shows two groups |
| Review a suggestion and save it as a verified query | The suggestion is gone |
| Dismiss and restore the other | It leaves the list and comes back |
| Rebuild usage, then reload | 4 answers read, 0 records written |
| Switch recording off and ask | The routes answer 404 and the tab is hidden |
| Switch it on again | Still 4 records |

Only a word-for-word re-ask can match a verified query here, because the stand-in's embeddings are alike for identical text only.

**CI:** part 1 of the `long-running-e2e` job, step "Question usage in the browser (same stack, scripted stand-in model)".

### In the browser: change history (#1178)

`tests/e2e/specs/change-history.spec.ts` (#1178) uses the same stack and its sample semantic model and ontology, with the real routes and no model call:

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite change-history
```

It edits a metric and reads the new version on the History tab and on its page; restores the metric through the preview, sees the ontology out of date and rebuilds it; imports a document in replace mode and undoes it by restoring the whole model, comparing the document, element rows, context and domains; and checks that a person without `semantic_models:write` reads the history and is offered no restore. The tests of each part change their subject, in order, so they need a fresh stack.

For the business layer it edits a concept and reads who, when and what in the ontology's History tab and the version panel; deletes a mapped concept that other concepts name (through the API, since the web app has no delete: first the other concepts' relationships and their link mappings), restores it from the version that deleted it, and compares definition, mapping and relationships of all three concepts through the API (the other concepts' relationships and their links in the mappings come back with it; a relationship that the sample's import had replaced earlier does not); and checks that a person without `ontologies:write` is offered no restore. Times are compared by the `datetime` attribute, so neither the hour nor the time zone matters.

Retention followed by a restore is an API test, `apps/api/test/change-history-retention-restore.pg.integration.spec.ts` (`CHANGE_HISTORY_IT_DATABASE`; the retention job deletes across the whole tables, so give it a throwaway database). CI runs it with the other change history specs, and the browser test in part 2 of the `long-running-e2e` job.

### In the browser: Excel workbooks (#1268)

`tests/e2e/specs/excel-workbooks.spec.ts` is the journey of [EXCEL-WORKBOOKS.md](specs/EXCEL-WORKBOOKS.md), on the same kind of throwaway stack, with the same ports and `E2E_*` variables as "Long-running Work", served through a real nginx with `infra/nginx/nginx.conf` (only the upstreams, the listen port and its files are changed):

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite excel-workbooks
```

It needs `nginx` on the path (`E2E_NGINX_BIN` overrides) and reaches `raw.githubusercontent.com`: `scripts/e2e/excel-workbooks-setup.mjs` installs the sample data, whose files are checked against their SHA-256, and removes it at the end. Embeddings come from the stand-in; no chat model is called.

| Step | Asserted |
|---|---|
| The sample model is exported and changed with `exceljs` | A field renamed, a description edited, a metric added, one required cell emptied |
| The broken file, then the fixed one | The row is listed with its sheet and row and nothing is written; then one version with exactly the three changes |
| Reload while a check is held in the middle | The same job is still running, and ends with its report |
| The ontology workbook | A concept renamed, a concept added with a relationship; the open concept list shows both without a reload, and the business graph centred on the new concept draws it with its related one |
| A new ontology "From the business" (no semantic model) | The blank template, filled, makes its concepts |
| That ontology is exported, changed, checked and imported | A concept renamed, a description edited, an attribute added: the check writes nothing, the import makes one version, and the list and graph show it |
| The API is restarted while an export is held | The job ends `interrupted`, and "Try again" makes the workbook |

To hold a job, the stack locks `semantic_model_elements` (`POST /__e2e/lock`, `/__e2e/unlock`); `POST /__e2e/restart-api` stops the API with SIGTERM and starts it again. ExcelJS cannot read a table with a calculated column, so the spec takes that definition out of the exported file before it opens it.

**CI:** the `excel-workbooks-e2e` job, on the pushes and pull requests that get `full` and touch the API, the web app or these files.

### In the browser: ontology start and domains (#1296)

`tests/e2e/specs/ontology-start.spec.ts` covers a new ontology from a file (Excel, YAML, JSON), "Not now", a file with a problem, an upload that fails once, domains by hand and with the keyboard only, a reader (domains and descriptions, no button that writes), the Excel round trip, a domain renamed in a workbook, an ontology without `knecta:domains`, small windows and the phone, on the same kind of throwaway stack, ports and `E2E_*` variables as "Long-running Work", served through nginx:

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite ontology-start
```

It needs `nginx` on the path (`E2E_NGINX_BIN` overrides; `E2E_NO_NGINX=1` runs without it, which CI never does). It reaches no outside host and calls no model.

**CI:** the `ontology-start-e2e` job, under the same condition as `excel-workbooks-e2e`.

### In the browser: from a connection to an answer (#1515)

`tests/e2e/specs/connection-to-answer.spec.ts` covers the whole path of epic #1503: a new ontology from a workbook with data links (left out and listed), the choice of a semantic model, matching concepts to tables, a table added for a concept that has none, the flow on the ontology and semantic model pages, a question, the workbook round trip, a package prepared and followed through "Work in progress", imported under new names with a reload while it runs, stopped and continued, YAML files checked while the window is closed and opened again, a file that would take data away, the first steps on a phone and a person with `use` only. It runs on the same kind of throwaway stack, ports and `E2E_*` variables as "Long-running Work", served through nginx. Work is held in the middle by locking a table of Knecta or holding statements on the warehouse, never by waiting.

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite connection-to-answer
```

The data is the small invented purchasing schema of `scripts/e2e/connection-to-answer-setup.mjs`, and the stand-in model gives the question the reply of `connection-to-answer-questions.mjs`. No provider is called.

**CI:** the `connection-to-answer-e2e` job, under the same condition as `ontology-start-e2e`.

### In the browser: a dataset from a query on another connection (#1324)

`tests/e2e/specs/query-connection.spec.ts` covers "From a query" on a connection the model does not read ([SEMANTIC-MODELS.md](specs/SEMANTIC-MODELS.md), "A query on another connection"): the connection is asked first, the test returns that database's rows and Cancel stores nothing; Save stores the dataset, its source keys and the new source of the model, and the export holds no connection; a change of connection keeps the query and drops the test result and the AI conversation; a person without `connections:read`; a table of another connection and a query across two connections, as before; and the phone. It runs on the same kind of throwaway stack, ports and `E2E_*` variables as "Long-running Work", served through nginx:

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite query-connection
```

`scripts/e2e/query-connection-setup.mjs` makes two databases beside the data database, three tested connections and, per test, a model imported from a document. No built-in role has `semantic_models:write` without `connections:read`, so the setup takes `connections:read` from the Contributor role of the throwaway database; the product has no way to do that. The stand-in model gives one scripted dataset query draft. It needs `nginx` on the path (`E2E_NGINX_BIN` overrides). It reaches no outside host and calls no provider. On a machine without Neo4j, `E2E_NEO4J_STUB=1` preloads a stand-in into the API, which CI never does.

**CI:** the `query-connection-e2e` job, under the same condition as `excel-workbooks-e2e`.

### In the browser: model selection (#1395)

`tests/e2e/specs/model-selection.spec.ts` is one headful journey through model selection ([LLM-PROVIDERS.md](specs/LLM-PROVIDERS.md)), on the same kind of throwaway stack, ports and `E2E_*` variables as "Long-running Work":

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite model-selection
```

`scripts/e2e/model-selection-setup.mjs` starts two OpenAI-compatible stand-in servers (`model-selection-stubs.mjs`, ports `E2E_PRIMARY_MODEL_PORT` 4388 and `E2E_PRIVATE_MODEL_PORT` 4389). Each keeps the method, path and model name of every request, never a header or a body. The first is registered with the platform's default model; the setup also makes two people, a group and an ontology of business terms shared with everyone.

| Step | Asserted |
|---|---|
| An administrator adds the second server in the interface | The test of the provider only reads the list of models |
| Adds two models, tests them, switches them on | Three checks each, at the second server with the name at the provider; a model is added switched off |
| Shares one with a group in the Share dialog | The card says "Some people" for it and "Admins only" for the other, without a reload |
| A person of the group chooses it in the plus menu and asks, also on a phone (bottom sheet) | Only the second server is asked, with that model's name; the answer names the model; the other model is not offered |
| The administrator removes the group in the dialog while the chat is open, and they ask again | Only the first server is asked, with the default model's name; the screen says the model is no longer available; the model choice is gone |
| A person with one model | No "Model" row in the plus menu and no model name in the box |

At the end the runner prints every address the API connected to and fails on any other than PostgreSQL, the S3 stand-in and the two servers, or if one of the two was never used (`E2E_CONTACTED_FILE` of `api-outbound-guard.cjs`; Prisma's own engine connects outside Node.js and is not in the list). The API gets no provider from its environment, so nothing goes to a public address. Neo4j is stood in (`stub-neo4j.cjs`), also in CI: the journey looks at no graph. A person's choice of a model is not a measure of an answer: no real model answers.

**CI:** the `model-selection-e2e` job, under the same condition as `excel-workbooks-e2e`.

### In the browser: business-first journey (#1237)

`tests/e2e/specs/business-first.spec.ts` is the journey of [BUSINESS-FIRST-ONTOLOGY.md](specs/BUSINESS-FIRST-ONTOLOGY.md) as one headful test, on the same kind of throwaway stack, with the same needs, ports and `E2E_*` variables as "Long-running Work":

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite business-first
```

A suite with a file `scripts/e2e/<suite>-setup.mjs` prepares its own data in place of the sample suite. This one makes a small purchasing schema (suppliers and contracts, in a database of its own) and the semantic model over it.

| Step | Asserted |
|---|---|
| María Quispe starts from the business and describes Contract and Supplier with the form | One version per concept, by her; no semantic model |
| Joaquín Ramírez explores | The drawer and the graph say "No data yet" |
| He asks in English, then in Spanish | Refused with `no_data_yet`, exactly the items asked for in the card and in the stored answer (Contract, Supplier and Risk level; no "Contract number"), no SQL and no step result in the message |
| Data gaps | Exactly those items have questions, with their number, in the API and in the table; every other one says "Not asked yet" |
| He connects the semantic model and confirms two matches, with the keyboard alone | The focus is never lost: from the button to the dialog and back with Escape, to the matches after the build, to the next concept after a confirmation, to the result at the end. Concepts and mappings are unchanged until the last button; then one version, with only what he confirmed; same concepts, none lost or doubled |
| He asks the first question again | The rows of the database |
| Data gaps | Supplier and Contract are gone; Risk level is the only item with questions, one more than before |
| An administrator switches partial answers on, and he asks about risk level | The answer says first that it is not filtered by risk level, and the card names it |
| History | Concepts, `data_connected` and `mappings_connected`, each with its person; an edited concept is restored as a new version |

The stand-in model gives the scripted replies of `scripts/e2e/business-first-questions.mjs`, and no provider is called. The test proves what Knecta does with a model's replies. It does not measure how well a model answers, nor what partial answers do to accuracy.

**CI:** the `business-first-e2e` job, on the pushes and pull requests that get `full` and touch the API, the web app or these files.

### In the browser: access control flow (#1386)

`tests/e2e/specs/access-control.spec.ts` proves [access control](specs/ACCESS-CONTROL.md) through the screens, with one browser context per person: the administrator creates a group with a builder and shares one connection with it; the builder, who sees no other connection, generates a semantic model, makes an ontology and shares it with a Viewer, whose home said before that nothing is shared; the Viewer gets an answer and reaches neither the model nor the connection; the builder removes the access, the next question in the same chat is refused, the old answer stays readable and the ontology leaves the list; the administrator reads that state in Access review. It runs on the same kind of throwaway stack, with the same needs, ports and `E2E_*` variables as "Long-running Work":

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite access-control
```

`scripts/e2e/access-control-setup.mjs` makes the data and two tested connections of the administrator; `scripts/e2e/access-control-questions.mjs` holds the one scripted statement. No provider is called.

**CI:** the second run of the `business-first-e2e` job.

**PostgreSQL specs.** `apps/api/test/answer-usage.pg.integration.spec.ts` (writer, concurrency, what stays), `answer-usage-api.pg.integration.spec.ts` (the Questions API, with 50,000 records), `answer-usage-suggestions.pg.integration.spec.ts` and `usage-rebuild.pg.integration.spec.ts` (rebuild and retention) run on a database of their own, as does `data-gaps.pg.integration.spec.ts` (BF.7: what is recorded, that nothing else counts it, the list and its file, and its time on 3,000 concepts). CI runs them in part 2 of the "Semantic Model and Ontology Integration" job.

```bash
cd apps/api
POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=answer_usage npm run prisma:migrate
ANSWER_USAGE_IT_DATABASE=answer_usage POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  npx jest --config ./test/jest.config.js -w 1 '(answer-usage(-[a-z]+)?|usage-rebuild|data-gaps)\.pg'
```

## Change History Tests (epic #1146)

The library that turns a semantic model into a state, compares two states and rebuilds one runs without a database (`src/change-history/__tests__/`). `history-chain.spec.ts` makes random writes from fixed seeds and rebuilds every version to its hash, document and rows; a failure names its seed. `business-history.spec.ts` there does the same for the state of a business layer. `test/change-history.pg.integration.spec.ts` records and rebuilds versions on a real PostgreSQL: full copies, lineage of removed elements, tampered rows, a change above the listing limit, context texts and deletions of persons and models. `test/model-history.pg.integration.spec.ts` starts the application on it, calls every route that writes a semantic model, and the writers no route reaches (generation, regeneration, benchmark suite, maintenance): one version for each raise of `modelVersion`, each rebuilt and compared with what is stored; also the baseline, a write outside the helper, refused writes and a merge that is tried again. `test/business-history.pg.integration.spec.ts` (#1165) runs every write of a business layer (routes, imports, seed modes, backfills, creation of an ontology) and checks that each stores one version that rebuilds to the layer as it was, and that a dry run stores none. They run only when `CHANGE_HISTORY_IT_DATABASE` names a throwaway database with all migrations applied. `test/architecture/change-history.spec.ts` lists every writer of a model and fails for one that records nothing; `test/architecture/business-history.spec.ts` does so for a business layer. Mock-based specs take the history tables from `test/helpers/change-history-tables.ts`. `test/change-history-reads.pg.integration.spec.ts` (#1166) reads the history of a model and of a business layer through the services of the read routes: filters, pages, comparison, one element through time, what uses an element, and limits on time for 5,500 changed elements, 10,000 versions and the first read of a model with 5,000 fields or a layer with 5,000 concepts. The first read of a subject without history stores one baseline, also when several come at once. Its last part starts the application, writes a model and a business layer over HTTP and reads what was recorded, against the documented schemas. It runs only with `CHANGE_HISTORY_READS_IT_DATABASE`, which may name the same database. CI runs the PostgreSQL specs in part 1 of the "Semantic Model and Ontology Integration" job.

`test/change-history-pins.pg.integration.spec.ts` (#1170) pins, renames and unpins a version of both layers, with the locks of the writers, and builds ontologies: the model version that is stored and marked, also when the model is edited during the build or a build is retried. It needs `CHANGE_HISTORY_PINS_IT_DATABASE`.

`test/business-restore.pg.integration.spec.ts` (#1169) restores a deleted, a renamed and a seeded concept, single elements and the whole layer, on PostgreSQL and Neo4j; after each restore the rows, the history and the graph must agree. It runs with `CHANGE_HISTORY_IT_DATABASE` and needs Neo4j (`NEO4J_HOST`, `NEO4J_PORT`, `NEO4J_USER`, `NEO4J_PASSWORD`).

The routes themselves (permissions, statuses, limits, what is logged) are tested without a database in `test/change-history-api.integration.spec.ts`, and those that restore a business layer, with every refusal, in `test/business-restore.integration.spec.ts`.

The restore of one element (#1167) is tested over HTTP on a real PostgreSQL that is also the data source: `test/model-history-restore.pg.integration.spec.ts` has a case for every row of the decision, check and refusal tables of [`CHANGE-HISTORY.md`](specs/CHANGE-HISTORY.md#restore-of-one-element), and compares everything stored before and after each dry run and refusal. `restore-refusals.spec.ts` tests the refusals without a database.

The restore of a whole model (#1168) is tested over HTTP in `test/model-restore.pg.integration.spec.ts` (`CHANGE_HISTORY_IT_DATABASE`): an import in replace mode, a bulk reject and a regeneration are undone to the exact hash, document and rows; each refusal writes nothing; the dry run gives the counts and the impact of the restore. Its last case restores a model of 500 datasets, prints the time it took, and lets one restore run out of time. `model-restore-plan.spec.ts` tests which rows are written without a database.

`test/change-history-retention.pg.integration.spec.ts` (#1171) runs the daily job over random chains of both layers, from fixed seeds. After each run every version left must rebuild to its hash, and any two compare as before. It also covers the protected versions, UTC days, limits, damaged versions, and writes and pins at the same moment. It deletes across the whole tables, so it makes, migrates and drops its own database, with the `AUTH_E2E_*` variables; CI runs it in the job **Password Sign-in End to End**:

```bash
cd apps/api
AUTH_E2E_IT=1 npx jest --config ./test/jest.config.js 'change-history-retention\.pg' -w 1
```

`test/ontology-without-model.pg.integration.spec.ts` (#1228, `CHANGE_HISTORY_IT_DATABASE`) calls every route of an ontology on one without a semantic model, with the list of routes taken from the controllers, and tests the change history of its business layer. Without `NEO4J_HOST` it runs over an empty graph.

`test/business-only-answers.pg.integration.spec.ts` (#1232, the same variable) asks questions to such an ontology over HTTP and MCP with scripted models, and reads the answer back through Answers, diagnostics and sharing. With `NEO4J_HOST` its concepts are also projected; it removes only its own graph.

`test/ontology-connect-data.pg.integration.spec.ts` (#1236, `CHANGE_HISTORY_IT_DATABASE`) connects a semantic model to such an ontology, asks for matches and applies them: refusals, two requests at once, a failed build and its retry, the versions recorded and rebuilt, and a restore. With `NEO4J_HOST` it also builds a real graph and refreshes the projection. The matcher itself is tested without a database (`src/ontologies/business/mapping-suggestions/`), with the supplier example of the design and with look-alike tables, and time limits for 100 concepts over 300 datasets and over 500 datasets that all share a word with every concept (`SHOW_TIMES=1` prints the times).

The other specs on PostgreSQL:

```bash
cd apps/api
POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=change_history npm run prisma:migrate
CHANGE_HISTORY_IT_DATABASE=change_history CHANGE_HISTORY_READS_IT_DATABASE=change_history CHANGE_HISTORY_PINS_IT_DATABASE=change_history \
  POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
  npx jest --config ./test/jest.config.js -w 1 '(change-history(-reads|-pins)?|(model|business)-history(-restore)?|(model|business)-restore|ontology-without-model|business-only-answers|ontology-connect-data)\.pg'
```

### Change history scale check

`scripts/change-history-scale-check.mjs` (#1209) measures change history on a large semantic model against the limits of [`CHANGE-HISTORY.md`](specs/CHANGE-HISTORY.md#limits). Run it after a change to `apps/api/src/change-history/`.

It drives the API's own services from `apps/api/dist`, so a time is that of the service call, without HTTP. It calls no model. It needs:

- `apps/api` built (`cd apps/api && npm run build`).
- A **throwaway** PostgreSQL database with the migrations applied (`POSTGRES_HOST` and `POSTGRES_DB` must be set; there is no default). No Neo4j.

```bash
export POSTGRES_HOST=127.0.0.1 POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres POSTGRES_DB=knecta_scale
node scripts/change-history-scale-check.mjs --yes-throwaway-database
```

| Option | Meaning |
|---|---|
| `--datasets N` | Datasets of the generated semantic model (default 500) |
| `--fields N` | Fields per dataset (default 10). At most 5,000 fields in all: a version with more lists none, which is quicker |
| `--versions N` | Versions of the model whose list is read (default 10,000) |
| `--repeats N` | Times each bulk write and each read is measured (default 5) |
| `--yes-throwaway-database` | Required. Without it the script does nothing |

| Measured, at the median | Limit |
|---|---|
| Extra time of accepting every field in one write, just after a full copy; each version is checked to list them all | 1.5 s |
| Extra time of reviewing one element, at every distance from a full copy; also with a bulk accept since the full copy | 1.5 s |
| Rebuild of the version farthest from its full copy (24 change sets, no full copy between), checked against its hash; also with a bulk accept on the way | 2 s |
| Version list: first and last page, by kind of change, by element name | 500 ms |

The extra time is the difference between the same write on two equal models that take turns. For one of them the recorder only takes the lock and runs the write. The report gives the median and the range of each measure, and says when PostgreSQL runs with `fsync` off.

Exit codes: 0 every target met, 1 a target missed or not measured, 2 not run or not cleaned up, 130 interrupted. The script removes the rows it created, also after a failure or Ctrl-C. It takes about two minutes.

It is **not run in CI**: a time measured on a shared runner proves nothing. The pure parts are in `scripts/lib/change-history-scale.mjs`, tested by `npm run test:scripts`, which CI runs. That a version stores the same rows as Prisma would is a test of `test/change-history.pg.integration.spec.ts`. The last results are in the spec.

### In the browser: time zones (TZ.12 #1162, epic #1145)

One headful test follows the time zone journey through the real web UI, with a browser in `America/Bogota`. The stack is throwaway: a migrated and seeded database, the built API (password sign-in, no provider) and the built web app with `/api` proxied. Three invented answers are written straight into the database, so no model and no warehouse is called. It needs no Neo4j (`scripts/e2e/stub-neo4j.cjs` answers the API's start-up check) and no provider key.

```bash
xvfb-run -a node scripts/e2e/time-zones.mjs            # builds what is missing, then runs
xvfb-run -a node scripts/e2e/time-zones.mjs --build    # rebuild the API and the web app first
```

The spec (`tests/e2e/specs/time-zones.spec.ts`) checks that:

1. The Profile notice names the browser's zone.
2. `Europe/Madrid` is chosen and saved, and a list shows Madrid times without a reload.
3. The tooltip of a time shows the local and the UTC time.
4. "Last 7 days" sends Madrid's midnight as a UTC instant.
5. An administrator sets a schedule in `America/Mexico_City` and sees the UTC time and the next run.
6. After signing in again, the zone is kept.

**Needs:** PostgreSQL that can create databases (`E2E_PG_HOST`, `_PORT`, `_USER`, `_PASSWORD`; default `127.0.0.1:5432`, `postgres`/`postgres`) and the Playwright runner with Chromium (one time: `cd tests/e2e && npm install && npx playwright install chromium`). The script creates and drops `knecta_e2e_time_zones` (`E2E_DB_NAME`). Ports: API 3102, web 4332 (`E2E_API_PORT`, `E2E_WEB_PORT`). When a run fails, the API log is kept and its path is printed.

**Files:** `scripts/e2e/time-zones.mjs` (stack and run), `tests/e2e/playwright.time-zones.config.ts`, `tests/e2e/specs/time-zones.spec.ts`.

**CI:** the `time-zones-e2e` job of `.github/workflows/ci.yml`, on the pushes and pull requests that get `full` (see [Continuous Integration](#continuous-integration)) and touch the API, the web app or these files.

## Access Control Tests (epic #1372)

- `apps/api/test/architecture/access-control.spec.ts` - Every route of the protected areas declares `access`; only `access/` reads grants ([ACCESS-CONTROL](specs/ACCESS-CONTROL.md#5-route-declaration-and-architecture-test)). No database.
- `apps/api/test/access-question-model.pg.integration.spec.ts` - Which model a question runs on (#1393): the order, every loss, the refusal by web session, personal access token and MCP, older chats and settings, with two servers on one database and two stub model servers that count their requests. Runs with the ones below.
- `apps/api/test/access-*.pg.integration.spec.ts` - The decision, the groups, the upgrade and what the database refuses, on a real PostgreSQL. Skipped unless `ACCESS_CONTROL_IT=1`; each creates and drops a database of its own. CI runs them.
- `apps/api/test/access-matrix.pg.integration.spec.ts` - The leak test: every route of the protected areas, by every kind of person, with a session, a personal access token and MCP. A new route without an expected answer fails it ([what it checks](specs/ACCESS-CONTROL.md#proof)).
- `apps/api/test/access-upgrade.pg.integration.spec.ts` - A database of the release before access control, migrated: each person reaches what the spec says.
- `apps/api/test/access-speed.pg.integration.spec.ts` - A measurement of lists, home and the stream start with 2,000 items of each kind. Needs `ACCESS_SPEED_IT=1` instead; CI does not run it:
  `cd apps/api && ACCESS_SPEED_IT=1 AUTH_E2E_PG_HOST=127.0.0.1 npx jest --config ./test/jest.config.js access-speed -w 1`
- The flow through the screens: [access control flow](#in-the-browser-access-control-flow-1386).

```bash
cd apps/api && ACCESS_CONTROL_IT=1 npx jest --config ./test/jest.config.js -w 1 'test/access-.*\.pg'
```

### In the browser: semantic context journey (#1351)

`tests/e2e/specs/semantic-context.spec.ts` is the journey of [SEMANTIC-CONTEXT-AND-EVIDENCE.md](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md) as one headful test, on the same kind of throwaway stack, with the same needs, ports and `E2E_*` variables as "Long-running Work":

```bash
xvfb-run -a node scripts/e2e/long-running.mjs --suite semantic-context
E2E_CPU_THROTTLE=4 xvfb-run -a node scripts/e2e/long-running.mjs --suite semantic-context   # the browser four times slower
```

`scripts/e2e/semantic-context-setup.mjs` loads the hard test schema (15 tables, schema `semantic_hard`) and one table in a second schema (`freight_reference.holiday_calendar`), and makes the tested connection "Freight warehouse". The stand-in model describes each table and says whether the call read a sentence that a later file adds. The data is invented, and no model is called.

The journey:

1. A name, notes, a text file and a PDF, the connection, one table by search and a whole schema (16 tables).
2. The generation, and the run report of the model that opens.
3. An edit of the context that adds a file about one table. The impact step names one dataset.
4. **Update only what it affects**: one describe call, and only `invoices` changes.
5. "Where this comes from" on that dataset.

`E2E_CPU_THROTTLE` slows the browser through the DevTools protocol, to show timing faults that a fast machine hides.

**CI:** part 2 of the `long-running-e2e` job.

## Semantic Context Checks (epic #1334)

Checks that show whether a change made generation better, with no model key ([`SEMANTIC-CONTEXT-AND-EVIDENCE.md`](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#9-measurement-without-a-model-key), which also holds the "before" figures).

### Component checks

`apps/api/test/semantic-context-checks/` runs the code of a generation run on the hard test schema (`apps/api/test/fixtures/semantic-hard/`). No chat model is called. Each check prints a table of expected against found.

The specs named `*.pg.integration.spec.ts` run only when `SEMANTIC_CHECKS_IT_DATABASE` names a throwaway database on the server of the `POSTGRES_*` variables. Each spec creates and drops a schema of its own.

```bash
cd apps/api
SEMANTIC_CHECKS_IT_DATABASE=sce_checks POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
  POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres \
  npx jest --config ./test/jest.config.js semantic-context-checks
```

CI runs them in the job **Dataset Query Integration** (`dataset-query-integration`), on pull requests to `main` or labelled `full-ci`.

`section-matching.spec.ts` (#1338) needs no database and always runs. It splits the fixed documents of `section-matching/` (the PDF is built from `manual.pdf.json`) and matches them to the tables of `tables.json`, against the sections, pages and tables of `expected.json`. It prints precision and recall, pinned in `baseline.ts` (20 of 24 sections right, precision 87.0%, recall 95.2%; [spec section 9](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#section-matching-sce4)).

```bash
cd apps/api && npx jest --config ./test/jest.config.js section-matching
```

`relationship-candidates.pg.integration.spec.ts` runs twice, without SQL and with a SQL file that joins the two pairs no name tells, and pins both figures (kept after the proof: 13 relationships, 12 in gold, recall 86%, precision 92%; with SQL 15, 14, 100%, 93%; [spec 5.6](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#56-how-claims-are-used)). It also checks that wrong joins in SQL are proven like any other. `evidence-run.pg.integration.spec.ts` checks what a run with a stub model records: the counts in its prompts and the provenance of its elements.

Two of the specs cover evidence from SQL ([spec section 5](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#5-evidence-from-sql)):

| Spec | What it checks |
|---|---|
| `evidence-claims.spec.ts` | The exact claims of 45 fixed statements in three dialects (`evidence-claims/*.json`). Code only: it needs no database and also runs without the variable |
| `evidence-store.pg.integration.spec.ts` | Storing, merging and deleting claims and reads. It creates, migrates and drops a database of its own on the server of the `AUTH_E2E_PG_*` variables (default `postgres`/`postgres` on 127.0.0.1:5432); the user needs `CREATEDB` |

To add a check:

1. Write one spec file in the folder, named `*.pg.integration.spec.ts`. `hard-schema.harness.ts` gives the opt-in `describeIfDb` and the loaded schema (`openHardSchema`, with a schema name of its own).
2. Print what was expected and found with `printTable` (`print-table.ts`).
3. Pin the figures in `baseline.ts`. An issue that improves generation raises them there and in the spec.

### Semantic context scale check

`scripts/semantic-context-scale-check.mjs` builds a large generated catalog and times the catalog search of the API's own service, without HTTP. Schemas of one PostgreSQL database stand in for the databases of a warehouse.

It needs `apps/api` built (`cd apps/api && npm run build`) and `POSTGRES_HOST` and `POSTGRES_DB` naming a **throwaway** database. No migrations, Neo4j or model.

```bash
cd apps/api && npm run build && cd ../..
POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres POSTGRES_DB=knecta_scale \
  node scripts/semantic-context-scale-check.mjs --databases 200 --schemas 50 --tables 20 --yes-throwaway-database
```

| Option | Meaning |
|---|---|
| `--databases N` | Databases of the generated catalog (default 20) |
| `--schemas N` | Schemas per database (default 10) |
| `--tables N` | Tables per schema (default 20) |
| `--workers N` | Sessions that build and remove the catalog (default 4) |
| `--max-seconds N` | Longest a search may take before it is given up (default 900) |
| `--keep` | Leave the catalog in the database; a later run of the same size uses it |
| `--yes-throwaway-database` | Required. Without it the script does nothing |

It times the first page of a search for "invoice" from an empty cache, the same page again, page 100, and a search of one schema.

The checks, both on that first page (#1342):

| Check | Target |
|---|---|
| Time | Under 3 s on 200 databases × 50 schemas × 20 tables |
| Count | The total is every matching table, and no connection is left unread |

Figures for "invoice" over 200,000 tables, on a local PostgreSQL 16 shared with other work, the service call without HTTP:

| Search | Before (SCE.2) | After (SCE.8) |
|---|---|---|
| First page, empty cache | 8.15 s, 1,244 of 20,000 found, timeout | 0.20 s, 20,000 of 20,000 |
| The same page again | 8.10 s | under 0.01 s |
| Page 100 | not measured | 0.68 s |
| Every match | 82.54 s, with no time limit | counted by the first page |
| One schema | 0.04 s | 0.10 s |

The one-schema search asks the database and no longer reads a listing of the schema.

Exit codes: 0 every check met, 1 a check missed, 2 not run or not cleaned up, 130 interrupted.

It is **not run in CI**: it is too slow at the size of the epic. The pure parts are in `scripts/lib/semantic-context-scale.mjs`, tested by `npm run test:scripts`, which CI runs.

### Held-back relationships

`apps/api/test/held-back-relationships.pg.integration.spec.ts` (#1345) runs on a real PostgreSQL and a real Neo4j. It proves that a relationship whose check was inconclusive is in the graph with the mark `heldBack`, that no join path uses it until a person accepts it (an accepted status without a person's decision is not enough), that rejecting it takes it out again, and that two join path resolvers see each decision without a rebuild of the graph.

It runs only when `BUSINESS_IT_DATABASE` names a database with the migrations applied, on the server of the `POSTGRES_*` variables, and `GRAPH_NEO4J_URL` is set (`GRAPH_NEO4J_USER` defaults to `neo4j`). It deletes what it creates, in both databases.

```bash
cd apps/api
BUSINESS_IT_DATABASE=appdb GRAPH_NEO4J_URL=bolt://localhost:7687 GRAPH_NEO4J_PASSWORD=... \
  npx jest --config ./test/jest.config.js held-back-relationships.pg
```

CI runs it in the full run (job `model-integration`, step "Run the business reads and ontology build specs"). The normal test run skips it.

## Business-First Safety Net (epic #1226)

`apps/api/src/data-agent/agent/__tests__/business-first-unchanged*.spec.ts` (BF.0, #1227) record what the Data Agent does for an ontology with a semantic model: every prompt in full, every structured-output schema, the order of the model calls, the warehouse statements, the context pack, `cannotAnswer`, the final text, the message metadata and the streamed events, with scripted model replies, a fixed clock and no network, with the default settings and with `dataAgent.guards.conceptCoverage.enabled` off. `.rich.spec.ts` adds every optional prompt section (value-index matches, a verified example, preferences, business terms, embedding hits), follow-up turns, an SQL repair, a verifier revision, a streamed structured call and the router and planner schemas as Anthropic is sent them. The snapshots were written by the code before the epic, and **no issue of epic #1226 may write them again**: a failure means the change reached an ontology with a semantic model, so fix the code. Metadata, pack and settings are compared over the keys that existed then, listed by name in `business-first-unchanged.fixture.ts`; a key added later does not fail. Run them with `cd apps/api && npx jest --config ./test/jest.config.js business-first-unchanged --ci` (`--ci` writes no new snapshot).

## Test Configuration

### Backend Configuration

**File:** `apps/api/test/jest.config.js`

```javascript
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '..',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.(t|j)s$': [
      '@swc/jest',
      {
        jsc: {
          parser: { syntax: 'typescript', decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          target: 'es2022',
          keepClassNames: true,
        },
        module: { type: 'commonjs' },
        sourceMaps: 'inline',
      },
    ],
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.module.ts',
    '!src/**/*.dto.ts',
    '!src/main.ts',
    '!src/**/*.spec.ts',
  ],
  coverageDirectory: './coverage',
  testEnvironment: 'node',
  roots: ['<rootDir>/src/', '<rootDir>/test/'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  setupFilesAfterEnv: ['<rootDir>/test/setup.ts'],
  globalTeardown: '<rootDir>/test/teardown.ts',
  testTimeout: 30000,
  verbose: true,
};
```

**Key Settings:**
- `testRegex`: Matches `*.spec.ts` files
- `roots`: Includes both `src/` and `test/` directories
- `setupFilesAfterEnv`: Runs setup before tests
- `testTimeout`: 30 seconds for database operations
- `moduleNameMapper`: Supports `@/` path alias

### Frontend Configuration

**File:** `apps/web/vitest.config.ts`

```typescript
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['node_modules', 'dist'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules',
        'src/__tests__',
        '**/*.d.ts',
        '**/*.config.*',
        'src/main.tsx',
      ],
      thresholds: {
        lines: 70,
        branches: 70,
        functions: 70,
        statements: 70,
      },
    },
    testTimeout: 10000,
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
});
```

**Key Settings:**
- `environment: 'jsdom'`: Browser-like environment for React
- `globals: true`: No need to import `describe`, `it`, `expect`
- `setupFiles`: Runs MSW setup and browser mocks
- `coverage.thresholds`: Enforces minimum 70% coverage
- `testTimeout`: 10 seconds for async operations

## Best Practices

### General

1. **Test Behavior, Not Implementation**
   - Test what the code does, not how it does it
   - Avoid testing internal state or private methods
   - Focus on public API and observable outcomes

2. **Test Isolation**
   - Each test should run independently
   - Use `beforeEach` to reset state
   - Don't rely on test execution order

3. **Clear Test Names**
   - Use descriptive names: `should return 401 when token is invalid`
   - Follow pattern: "should [expected behavior] when [condition]"

4. **Arrange-Act-Assert Pattern**
   - **Arrange:** Set up test data and mocks
   - **Act:** Execute the code under test
   - **Assert:** Verify the outcome

5. **Test Error Cases**
   - Always test both success and failure paths
   - Test edge cases and boundary conditions
   - Test validation errors and exceptions

### Backend-Specific

1. **Unit Test External Dependencies**
   - Mock Prisma, external APIs, file system
   - Unit tests should be fast (<100ms per test)

2. **E2E Test Critical Paths**
   - Auth flows (login, logout, refresh)
   - RBAC enforcement
   - Database transactions
   - API contract validation

3. **Use Test Helpers**
   - Leverage provided helpers for mock users, auth headers, mock reset
   - Keep test code DRY with shared utilities

4. **Database Isolation**
   - A spec on a real database creates its own database or schema and removes it
   - Use a separate test database
   - Never use production data in tests

### Frontend-Specific

1. **Query by Accessibility**
   - Prefer `getByRole`, `getByLabelText`, `getByText`
   - Avoid `getByTestId` unless necessary
   - Mirrors how users interact with UI

2. **User-Centric Testing**
   - Use `userEvent` instead of `fireEvent`
   - Test user flows, not implementation
   - Wait for async updates with `waitFor`

3. **Mock Network at Network Level**
   - Use MSW for realistic API mocking
   - Define default handlers, override in tests
   - MSW works in both tests and browser

4. **Avoid Testing Implementation Details**
   - Don't test component state directly
   - Don't test CSS classes or internal methods
   - Test visible output and user interactions

### Coverage Guidelines

**Target Coverage:** 70% minimum (enforced in frontend)

**What to Focus On:**
- Business logic in services
- RBAC guards and decorators
- API controllers (especially auth)
- React contexts and custom hooks
- Critical user flows (login, settings)

**What Can Have Lower Coverage:**
- DTOs and type definitions
- Module configuration files
- Simple getter/setter methods
- UI styling components

### Debugging Tests

**Backend:**
```bash
# Run tests with Node debugger
npm run test:debug

# Add breakpoint in code
debugger;

# Run single test file
npm test -- auth.service.spec.ts

# Run single test by name
npm test -- -t "should create user"
```

**Frontend:**
```bash
# Open Vitest UI for interactive debugging
npm run test:ui

# Run single test file
npm test -- LoginPage.test.tsx

# Run with browser-like debugging
npm run test:ui
```

**Helpful Debugging Tools:**
- `screen.debug()` - Print current DOM state
- `screen.logTestingPlaygroundURL()` - Get query suggestions
- `console.log` in tests (shown in output)
- VS Code debugger integration

## Common Issues and Solutions

### Backend

**Issue:** Tests timeout waiting for database
- **Solution:** Check the `POSTGRES_*` variables (`apps/api/.env.test`, or those of the opt-in spec), ensure that database is running

**Issue:** Prisma mock not working as expected
- **Solution:** Clear mocks in `afterEach`, use `mockResolvedValue` for promises

**Issue:** JWT validation fails in tests
- **Solution:** Ensure `JWT_SECRET` is set in test environment

### Frontend

**Issue:** "Target container is not a DOM element"
- **Solution:** Ensure `jsdom` environment is set in vitest.config.ts

**Issue:** "window.matchMedia is not a function"
- **Solution:** Check that setup.ts is imported in vitest.config

**Issue:** MSW not intercepting requests
- **Solution:** Verify server.listen() is called in beforeAll

**Issue:** Async state not updating in tests
- **Solution:** Use `await waitFor()` to wait for async updates

## E2E Testing with Playwright

### Overview

The application supports end-to-end testing using Playwright with a dedicated test authentication mechanism that bypasses Google OAuth.

### Test Authentication

In development/test environments, a special login page at `/testing/login` allows Playwright tests to authenticate as any user with any role without going through Google OAuth.

**How it works:**
1. Backend provides `POST /api/auth/test/login` endpoint (disabled in production)
2. Frontend provides `/testing/login` page (excluded from production builds)
3. Tests can authenticate as admin, contributor, or viewer roles

### Directory Structure

```
tests/e2e/
├── playwright.config.ts       # Playwright configuration
├── playwright.password.config.ts  # Password sign-in browser test (headful)
├── helpers/
│   └── auth.helper.ts         # Login helper functions
├── fixtures/
│   └── auth.fixture.ts        # Pre-authenticated page fixtures
└── specs/
    ├── auth.spec.ts           # Authentication tests
    ├── password-sign-in.spec.ts  # Password sign-in lifecycle
    └── example.spec.ts        # Example feature tests
```

### Auth Helper

```typescript
// tests/e2e/helpers/auth.helper.ts
import { Page } from '@playwright/test';

export async function loginAsTestUser(
  page: Page,
  options: { email: string; role?: 'admin' | 'contributor' | 'viewer' }
): Promise<void> {
  await page.goto('/testing/login');
  await page.fill('[data-testid="test-email-input"]', options.email);
  if (options.role) {
    await page.click('[data-testid="test-role-select"]');
    await page.click(`[data-value="${options.role}"]`);
  }
  await page.click('[data-testid="test-login-button"]');
  await page.waitForURL('/');
}
```

### Auth Fixtures

```typescript
// tests/e2e/fixtures/auth.fixture.ts
import { test as base, Page } from '@playwright/test';
import { loginAsAdmin, loginAsViewer } from '../helpers/auth.helper';

export const test = base.extend<{
  adminPage: Page;
  viewerPage: Page;
}>({
  adminPage: async ({ page }, use) => {
    await loginAsAdmin(page);
    await use(page);
  },
  viewerPage: async ({ page }, use) => {
    await loginAsViewer(page);
    await use(page);
  },
});

export { expect } from '@playwright/test';
```

### Example Test

```typescript
// tests/e2e/specs/admin.spec.ts
import { test, expect } from '../fixtures/auth.fixture';

test.describe('Admin functionality', () => {
  test('can access user management', async ({ adminPage }) => {
    await adminPage.goto('/admin/settings/users');
    await expect(adminPage).toHaveURL('/admin/settings/users');
  });

  test('viewer cannot access admin pages', async ({ viewerPage }) => {
    await viewerPage.goto('/admin/settings/users');
    await expect(viewerPage).not.toHaveURL('/admin/settings/users');
  });
});
```

### Running E2E Tests

```bash
# Navigate to e2e test directory
cd tests/e2e

# Install dependencies (first time)
npm install
npx playwright install chromium

# Run all E2E tests in a headful browser (never headless: AGENTS.md).
# `npm test` alone runs this config headless, so do not use it.
# Without a desktop, prefix the command with `xvfb-run -a`.
npm run test:headed

# Run with UI mode (interactive)
npm run test:ui

# Run specific test file
npx playwright test auth.spec.ts --headed
```

### Security Note

The test authentication endpoint (`/api/auth/test/login`) and the test login page (`/testing/login`) are **completely disabled in production** through multiple security layers. See [SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md#13-test-authentication-development-only) for details.

---

## Resources

- [Jest Documentation](https://jestjs.io/docs/getting-started)
- [Vitest Documentation](https://vitest.dev/)
- [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/)
- [MSW Documentation](https://mswjs.io/docs/)
- [NestJS Testing](https://docs.nestjs.com/fundamentals/testing)
- [Supertest Documentation](https://github.com/visionmedia/supertest)
- [Playwright Documentation](https://playwright.dev/)

## Summary

This project uses industry-standard testing frameworks tailored to each layer:

- **Backend:** Jest + Supertest for comprehensive API testing with real database
- **Frontend:** Vitest + React Testing Library + MSW for fast, user-centric component testing
- **Mocking:** Prisma mocks, OAuth mocks, MSW handlers for realistic test scenarios
- **Helpers:** Shared utilities for mock users, Prisma mock reset, and test app setup

When writing tests, focus on behavior over implementation, maintain test isolation, and leverage the provided helpers for consistency. Target 70% coverage with emphasis on business logic, auth flows, and RBAC enforcement.
