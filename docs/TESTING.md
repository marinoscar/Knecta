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
8. [Data Agent Benchmark](#data-agent-benchmark)
9. [Business Ontology Tests](#business-ontology-tests-epic-202)
10. [Test Configuration](#test-configuration)
11. [Best Practices](#best-practices)

## Testing Framework Overview

### Backend (API)

**Framework:** Jest + Supertest + @nestjs/testing

**Why These Frameworks:**
- **Jest**: Industry-standard JavaScript testing framework with excellent TypeScript support, built-in mocking, and parallel test execution
- **Supertest**: HTTP assertion library that works seamlessly with NestJS applications, allowing end-to-end API testing without spinning up a real server
- **@nestjs/testing**: Official NestJS testing utilities that provide dependency injection and module compilation for isolated testing

**Key Features:**
- Unit tests run in isolation with mocked dependencies
- E2E tests use a real test database (PostgreSQL)
- OAuth strategies are mocked to avoid external dependencies
- Test database is reset between test suites for isolation

### Frontend (Web)

**Framework:** Vitest + React Testing Library + MSW (Mock Service Worker)

**Why These Frameworks:**
- **Vitest**: Fast, modern test runner built for Vite projects with Jest-compatible API, native ESM support, and excellent performance
- **React Testing Library**: Encourages testing components from the user's perspective rather than implementation details, promoting maintainable tests
- **MSW (Mock Service Worker)**: Intercepts network requests at the network level, providing realistic API mocking without changing application code
- **@testing-library/user-event**: Simulates real user interactions more accurately than fireEvent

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
│   │   ├── auth.helper.ts        # User creation & JWT helpers
│   │   └── database.helper.ts    # DB seeding & cleanup
│   ├── mocks/                 # Mock implementations
│   │   ├── prisma.mock.ts        # Prisma client mocks
│   │   └── google-oauth.mock.ts  # OAuth strategy mocks
│   └── **/*.e2e.spec.ts       # E2E integration tests
└── .env.test                  # Test environment variables
```

**Test Types:**
- **Unit tests** (`*.spec.ts`): Located alongside source files, test individual services/controllers/guards in isolation
- **E2E tests** (`*.e2e.spec.ts`): Located in `test/` directory, test full request-response cycles with real database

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

Backend tests require a test database. Create `apps/api/.env.test`:

```bash
DATABASE_URL="postgresql://user:password@localhost:5432/app_test"
JWT_SECRET="test-secret-key-min-32-characters"
NODE_ENV="test"
```

**Important:** The test database should be separate from development database. Tests will truncate all data between runs.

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

### Backend Test Pattern (E2E Test)

```typescript
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from '../helpers/test-app.helper';
import { resetDatabase } from '../helpers/database.helper';
import { createTestUser, authHeader } from '../helpers/auth.helper';

describe('Controller (e2e)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestApp();
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    await resetDatabase(context.prisma);
  });

  describe('GET /api/endpoint', () => {
    it('should return data for authenticated user', async () => {
      const user = await createTestUser(context);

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

### Adding a Backend E2E Test

1. **Create test file** in `apps/api/test/` directory: `feature.e2e.spec.ts`
2. **Use test helpers:**
   ```typescript
   import { createTestApp, closeTestApp } from '../helpers/test-app.helper';
   import { resetDatabase } from '../helpers/database.helper';
   import { createTestUser, authHeader } from '../helpers/auth.helper';
   ```
3. **Set up test context** in `beforeAll`
4. **Reset database** in `beforeEach` for test isolation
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

| Job | Runs when these change | What it runs |
|-----|------------------------|--------------|
| Agent Instructions Sync and Script Tests | `AGENTS.md`, `CLAUDE.md`, `scripts/**` | `node scripts/check-agent-sync.mjs`, `npm run test:scripts` |
| API Typecheck and Tests | `apps/api/**`, `package.json`, `package-lock.json`, `tsconfig.base.json` | Prisma generate, API typecheck, API Jest tests |
| Web Tests (1/3 to 3/3) | `apps/web/**` and the same root files | Vitest in 3 shards; the web typecheck runs on shard 1 |
| Docker Build (API) | `apps/api/**` | Builds the API image (`nest build`) |
| Docker Build (Web) | `apps/web/**` | Builds the web image (`tsc && vite build`) |
| CI Result | Always | Fails if any job failed or was cancelled |

- A change to `.github/workflows/ci.yml` or `.github/actions/**` runs every job. A docs-only change runs only "Detect Changes" and "CI Result".
- There is no separate lint or build job. The Docker image builds are the build check.
- `node_modules` is cached on the hash of `package-lock.json`. `npm ci` runs only on a cache miss.
- The Docker layer cache has one scope per image (`api`, `web`). Only pushes to `main` write it; pull requests read it. `deploy.yml` uses the same scopes.
- A pull-request run is cancelled by a newer push. A run on `main` is never cancelled.
- "CI Result" is the single check to require in branch protection. A job skipped by the path filter counts as passed.

Run one web shard locally:

```bash
npm run test:run --workspace=web -- --shard=1/3
```

To add a job:

1. Add a filter for its paths in "Detect Changes" and an output for it.
2. Add the job with `needs: changes` and `if: needs.changes.outputs.<name> == 'true'`.
3. Add the job to the `needs` list of "CI Result".

## Data Agent Benchmark

The command-line benchmark below stays as it is. The product feature is specified in [specs/BENCHMARKS.md](specs/BENCHMARKS.md) and tracked in epic [#237](https://github.com/marinoscar/Knecta/issues/237).

The Data Agent benchmark (epic #108) measures accuracy, LLM call count and latency per question category against a fixed, invented retail warehouse. Every change to the agent's prompts, routing or grounding should be compared against an earlier report. It lives in `apps/api/test/benchmark/`.

### What is in it

| Path | Purpose |
|---|---|
| `fixture/schema.sql` | 13 tables: two fact tables sharing dimensions (`order_items`, `inventory`), a bridge table (`product_promotions`), two relationships between `orders` and `dim_date` (order date, ship date) and between `stores` and `employees` (works at, manages), state codes stored as `CA` |
| `fixture/data.ts` | Deterministic seed data (fixed-seed generator, about 3,700 rows, loads in seconds) |
| `fixture/osi-model.ts` | Hand-written OSI semantic model: synonyms, relationships (many side to one side), 7 metrics. It goes through the normal ontology creation path |
| `questions.yaml` | 83 questions in 12 categories with `referenceSql` (76 in the first 10 categories, at least 6 each; `empty_result` has 3 and `information` has 4) |
| `lib/` | Result comparator, metrics from events and `LlmTrace`, grading, report and comparison, CLI parsing |
| `run.ts` | The runner |

### Running it

The runner needs PostgreSQL, Neo4j and a real LLM key, so it never runs in the default CI job. It stops with a list of what is missing if the environment is incomplete.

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

# 4. Run the benchmark (default: all questions, 3 runs each)
npm run benchmark:data-agent
npm run benchmark:data-agent -- --runs 1 --category join_2
npm run benchmark:data-agent -- --id st_customer_count,fu_corporate_share
npm run benchmark:data-agent -- --compare path/to/earlier/benchmark-report.json
npm run benchmark:data-agent -- --verified-queries   # load test/benchmark/verified-queries.yaml first (DA2.15)

# Compare two existing reports without running anything
npm run benchmark:data-agent -- --compare old.json --current new.json
```

The first run creates a benchmark user, a connection to the fixture database, a semantic model and an ontology (all named "Benchmark Retail Fixture"). Later runs reuse the ontology while the model file is unchanged.

`--verified-queries [FILE]` (DA2.15) makes the ontology's verified queries match the file (default `test/benchmark/verified-queries.yaml`) before running; without the flag the benchmark ontology's verified queries are removed, so a run with and a run without are comparable. The file holds paraphrases only: a unit test fails if a question equals a benchmark question or an SQL equals a reference SQL. The report records the number loaded.

Output goes to `benchmark-results/` (change with `--out`): `benchmark-report.json` (every run of every question) and `benchmark-report.md` (summary). The summary has accuracy, median and 90th percentile of duration, time to first text and LLM calls per category and overall, plus tokens, mean revisions, fallback rate, verifier bypass rate, retrieval recall and median time per phase.

The manual GitHub workflow "Data Agent benchmark" (`.github/workflows/data-agent-benchmark.yml`, `workflow_dispatch`) starts PostgreSQL and Neo4j, runs the benchmark and uploads the report as an artifact. It needs the `OPENAI_API_KEY` repository secret (and `ANTHROPIC_API_KEY` for Anthropic).

### How a run is graded

- Each question runs `--runs N` times (default 3). Accuracy is the share of correct runs. A question that follows another (`followUpOf`) runs in the same chat as its parent, for each run number.
- The runner calls `DataAgentAgentService.executeAgent`, takes the SQL behind the final answer from the event stream (the last full `query_database` call that succeeded; for multi-step plans, the last step), runs it on the fixture and compares it to `referenceSql`.
- Comparison ignores column names and column order (columns are matched by their values) and row order unless `orderMatters`. Numbers match within 1e-6 (relative above 1), or the question's `tolerance`. The agent may return extra columns. Empty results match only empty results.
- `expect: cannot_answer` and `expect: clarification` check the outcome type instead of rows.
- `expect: information` (category `information`) is graded on the outcome `information`: `routing.tier` or `plan.complexity` is `information`, there is no `cannotAnswer`, `finalSql` is null and there were 0 `query_database` calls.
- Warehouse time in a report includes the empty-result probe (`probeMs`). The runner does not record `metadata.requirements`.

### New categories (epic #166)

| Category | Questions | What it checks |
|---|---|---|
| `empty_result` | 3: `er_promo_code_uppercase` (promotion code `HOLIDAY24`; `promotions.promo_code` is a unique key and not value-indexed), `er_postal_code_number` (postal code `2108`; `customers.postal_code` is zero-padded and skipped by the index as non-text), `er_genuinely_empty` (cancelled orders from Corporate customers in Florida; the count is 0) | The empty-result probe repairs a literal that matches nothing, and reports a genuinely empty result as such |
| `information` | 4: `info_net_revenue_meaning`, `info_customer_datasets`, `info_orders_stores_link`, `info_aov_definition` | The information route answers from the ontology with no query |

The fixture data is otherwise unchanged, but the model fingerprint changes, so the next run rebuilds the benchmark ontology. The minimum is 6 questions per category, except `information` (4) and `empty_result` (3).
- Timing: total duration, time to first `text` or `message_chunk` event, duration per phase (from `phase_start` and `phase_complete`). LLM calls and tokens come from `llm_traces` rows (events when no rows exist). A fallback is a phase that ends without its artifact or a failed LLM call. A verifier bypass is any verifier check named `*_bypass`.
- Retrieval recall (DA2.6): the share of the tables a question's reference SQL reads (FROM and JOIN targets, CTEs excluded; `lib/retrieval.ts`) that the grounding step put in the context pack (`packDatasets` of the `discovery_complete` event; `matchedDatasets` for older agents). Reported per category as the mean over runs with reference SQL. The benchmark ontology's marker includes the graph scheme (`GRAPH_SCHEME` in `lib/bootstrap.ts`), so an ontology built before field embeddings is rebuilt.

### Grounding against a live Neo4j (optional)

`apps/api/test/integration/grounding-neo4j.spec.ts` checks ontology-scoped retrieval and the context pack on a real Neo4j 5.18+. It is skipped unless `GROUNDING_NEO4J_URL` is set (CI has no Neo4j). It creates two throwaway ontologies (`da26-test-<random>-a/-b`) with a deterministic fake embedding, and deletes only their nodes afterwards:

```bash
cd apps/api
GROUNDING_NEO4J_URL=bolt://localhost:7687 GROUNDING_NEO4J_USER=neo4j GROUNDING_NEO4J_PASSWORD=... \
  npx jest --config ./test/jest.config.js test/integration/grounding-neo4j
```

### Adding a question

1. Add an entry to `apps/api/test/benchmark/questions.yaml` (fields are documented at the top of the file). Use only invented data; reference SQL must run unchanged on PostgreSQL and DuckDB, with tables written as `knecta_bench.<table>`.
2. Avoid ties where a question asks for "top N" or "the highest", and say "rounded to 2 decimals" (or set `tolerance`) where rounding could differ.
3. For a follow-up, set `category: follow_up` and `followUpOf` to an earlier question's id.
4. Run `npm test -- test/benchmark`. The unit tests check the file against its schema, run every `referenceSql` against an in-memory DuckDB copy of the fixture (so it must execute and return rows) and require at least 60 questions with at least 6 per category (4 for `information`, 3 for `empty_result`).

To change the fixture, edit `fixture/schema.sql`, `fixture/data.ts` and `fixture/osi-model.ts` together; a test checks the model against the schema columns and relationships. Changing the model changes its fingerprint, so the next run rebuilds the ontology.

The benchmark tests (`npm test -- test/benchmark`) need no database, Neo4j or LLM key. They include `test/benchmark/__tests__/ambiguous-date.spec.ts` (#147): an offline regression that feeds every benchmark question, with its reference SQL as the router's query, to the ambiguous-date check. Only the two `expect: clarification` questions may clarify; any other question that clarifies fails the spec.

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
| Ambiguous date (#147) | candidate dates, join alternatives, resolution order, round limit |

The benchmark itself (accuracy, calls, latency) has not been run for these guards yet; see [DATA_AGENT.md](specs/DATA_AGENT.md#14-benchmark).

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

`BUSINESS_NEO4J_USER` defaults to `neo4j`. The opt-in PostgreSQL specs (`test/business-layer-cascade.pg.integration.spec.ts`, `business-ontology.pg.integration.spec.ts`, `business-seed.pg.integration.spec.ts`) need `BUSINESS_IT_DATABASE` and `POSTGRES_PORT`.

### The scale script

`scripts/ontology-scale-check.mjs` measures the real endpoints on the large fixture and exits 1 on a miss. It calls `summary`, `overview`, `concepts` (a page and a filtered page), `neighbourhood` (depth 1, a group expanded to the 150-concept cap, depth 3) and `search`, over HTTP to a running API, and prints response size, the first (cold) time and the median of `--runs` repeats per call against the targets of epic 4.9: under 500 ms, under 300 KB per response, at most 150 concepts on the canvas, pages of 50.

```bash
# a running API with Neo4j, and a personal access token (Settings -> Access tokens) of a user with ontologies:read/write
cd apps/api && npm run build && cd ../..
KNECTA_API_URL=http://localhost:8319/api KNECTA_PAT=pat_... KNECTA_ONTOLOGY_ID=<an ontology id> \
  node scripts/ontology-scale-check.mjs --seed
```

`--seed` replaces that ontology's business layer with the large fixture, in process through `BusinessOntologyService.seed` (it needs `apps/api` built and the API's `POSTGRES_*` and `NEO4J_*` variables in the environment: `POST /import` cannot carry a 2 MB document, the body limit is 1 MiB). Use a throwaway ontology. Without `--seed` it measures whatever the ontology holds. Search needs an embedding provider for its meaning leg: without one the API answers `mode: "lexical"` and the script says the meaning leg was not measured. The pure parts (targets, verdicts, report, arguments) are unit-tested in `scripts/lib/ontology-scale.test.mjs`, run by `npm run test:scripts`.

### Screenshots of the business screens

`scripts/ux-screens/web.mjs` renders every screen of the epic (Business, Mapping, Physical, Domains, overview, Explore with results, Browse, Glossary, details, YAML, edit with a problem, the unconnected case) in a headful Chromium under `xvfb-run -a`, desktop and phone, light and dark, into `docs/ux/screenshots/web-ontology-<shot>-<desktop|phone>-<light|dark>.png`.

## Test Configuration

### Backend Configuration

**File:** `apps/api/test/jest.config.js`

```javascript
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '..',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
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
   - Leverage provided helpers for user creation, auth headers, DB reset
   - Keep test code DRY with shared utilities

4. **Database Isolation**
   - Always reset database in `beforeEach`
   - Use separate test database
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
- **Solution:** Check `DATABASE_URL` in `.env.test`, ensure test DB is running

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
├── helpers/
│   └── auth.helper.ts         # Login helper functions
├── fixtures/
│   └── auth.fixture.ts        # Pre-authenticated page fixtures
└── specs/
    ├── auth.spec.ts           # Authentication tests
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
    await adminPage.goto('/admin/users');
    await expect(adminPage).toHaveURL('/admin/users');
  });

  test('viewer cannot access admin pages', async ({ viewerPage }) => {
    await viewerPage.goto('/admin/users');
    await expect(viewerPage).not.toHaveURL('/admin/users');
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

# Run all E2E tests
npm test

# Run with UI mode (interactive)
npm run test:ui

# Run in headed mode (see browser)
npm run test:headed

# Run specific test file
npx playwright test auth.spec.ts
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
- **Helpers:** Shared utilities for user creation, database reset, and test app setup

When writing tests, focus on behavior over implementation, maintain test isolation, and leverage the provided helpers for consistency. Target 70% coverage with emphasis on business logic, auth flows, and RBAC enforcement.
