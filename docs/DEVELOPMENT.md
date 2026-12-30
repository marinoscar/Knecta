# Development Guide

This document provides essential information for developers working on this project, including setup instructions, common patterns, and important lessons learned from implementation.

## Table of Contents

1. [Technology Stack](#technology-stack)
2. [Development Setup](#development-setup)
3. [Working with NestJS + Fastify](#working-with-nestjs--fastify)
4. [Database Patterns](#database-patterns)
5. [Common Pitfalls and Solutions](#common-pitfalls-and-solutions)
6. [Testing Guidelines](#testing-guidelines)
7. [Debugging Tips](#debugging-tips)

---

## Technology Stack

### Backend
- **Framework**: NestJS with **Fastify adapter** (NOT Express)
- **ORM**: Prisma with PostgreSQL
- **Authentication**: Passport.js (Google and Microsoft OAuth, both optional) and optional email and password sign-in
- **Validation**: Zod schemas with nestjs-zod
- **Documentation**: OpenAPI (`@nestjs/swagger`), shown in the API reference at `/api/docs`

### Key Difference: Fastify vs Express

This application uses **Fastify** as the HTTP adapter, not Express. This has important implications for how you write controllers and work with request/response objects.

**Why Fastify?**
- Faster performance (2-3x faster than Express)
- Better TypeScript support
- Lower overhead
- Built-in schema validation support

---

## Development Setup

### Prerequisites
- Node.js 24
- Docker Desktop
- An external PostgreSQL server (there is no database container)
- Optional: Google or Microsoft OAuth credentials

### Initial Setup

1. **Clone and install dependencies**
   ```bash
   git clone <repository-url>
   cd Knecta
   npm install
   ```

   Both `package.json` (root) and `apps/api/package.json` have the override
   `"tar": "^7.5.24"`; keep the two the same, because the API image installs from
   `apps/api/package.json` only. It is there because the install tools of `duckdb`
   1.4.4 bring `tar` (through `@mapbox/node-pre-gyp`, and `node-gyp` 9 with
   `cacache`), and `node-gyp` 9 asks for `tar` 6, which has no fix for the
   critical advisory GHSA-23hp-3jrh-7fpw (versions up to 7.5.18). Remove it once
   `duckdb` no longer brings a `tar` below 7.5.19 by itself (newer install tools,
   or a move to `@duckdb/node-api`): remove the override, then check with
   `npm ls tar --all`.

2. **Set up environment variables**
   ```bash
   cd infra/compose
   cp .env.example .env
   # Edit .env: PostgreSQL server (POSTGRES_*), sign-in providers (optional) and the other settings
   ```

   Every sign-in method is optional:
   - **Google**: set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (and `GOOGLE_CALLBACK_URL`).
   - **Microsoft**: set `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` (see `docs/specs/AZURE-AD-AUTH.md`).
   - **Email and password**: no variable. The super administrator
     (`INITIAL_ADMIN_EMAIL`) switches it in Administration → Authentication, and
     it is on whenever no provider is configured.

   A provider whose client id or secret is missing is off: it is left out of
   `GET /api/auth/providers` and its routes answer 404.

   `INITIAL_ADMIN_AUTH` (`sso` default, or `password`) and `INITIAL_ADMIN_PASSWORD`
   choose how the initial administrator signs in. A temporary password must be
   changed at first sign-in; remove `INITIAL_ADMIN_PASSWORD` from `.env` afterwards.

3. **Start development environment**
   ```bash
   docker network create devnet   # once; the API reaches PostgreSQL through it
   cd infra/compose
   docker compose -f base.compose.yml -f dev.compose.yml up
   ```

4. **IMPORTANT: Run database migrations and seeds**

   Before your first login, you MUST create the tables and seed them with roles and permissions:

   ```bash
   # In a new terminal, from the repository root: apply migrations
   npm run db:migrate

   # Then run the seed script in the API container
   cd infra/compose
   docker compose -f base.compose.yml -f dev.compose.yml exec api npm run prisma:seed
   ```

   **Why this is critical:**
   - Seeds create the RBAC roles (admin, contributor, viewer)
   - Seeds create permissions (users:read, users:write, etc.)
   - Without seeds, user creation will fail with "Default role not found"
   - Seeds are idempotent - safe to run multiple times

5. **Access the application**
   - Frontend: http://localhost:8319
   - API: http://localhost:8319/api
   - API reference: http://localhost:8319/api/docs

### First Login

The first user to login with the email matching `INITIAL_ADMIN_EMAIL` (from .env) will automatically be granted the **admin** role. All subsequent users get the **contributor** role by default.

---

## Working with NestJS + Fastify

### Critical Differences from Express

#### 1. Response Methods

**❌ WRONG (Express-style):**
```typescript
@Get('example')
example(@Res() res: Response) {
  return res.status(200).json({ data: 'Hello' });
}
```

**✅ CORRECT (Fastify-style):**
```typescript
@Get('example')
example(@Res() res: FastifyReply) {
  return res.code(200).send({ data: 'Hello' });
}
```

**Key Differences:**
- Use `code()` instead of `status()`
- Use `send()` instead of `json()`
- Import types from `fastify` not `express`

**Best Practice:**
Most of the time, avoid using `@Res()` decorator directly. Let NestJS handle responses:

```typescript
@Get('example')
example() {
  // NestJS automatically serializes to JSON
  return { data: 'Hello' };
}
```

#### 2. Request Objects

**Type Imports:**
```typescript
import { FastifyRequest, FastifyReply } from 'fastify';

// NOT from express:
// import { Request, Response } from 'express';
```

**Request Properties:**
```typescript
@Get('example')
example(@Req() req: FastifyRequest) {
  // Fastify uses req.body, req.params, req.query like Express
  // But some properties differ
  const ip = req.ip;           // Client IP
  const protocol = req.protocol; // http/https
  const hostname = req.hostname; // Host header
}
```

### Passport OAuth with Fastify

Passport strategies (like Google OAuth) are designed for Express and expect Express-style request/response objects. To work with Fastify, you need special handling.

#### The Problem

Passport OAuth guards expect to work with Node.js `IncomingMessage` and `ServerResponse` objects, but Fastify wraps these in its own request/response objects.

#### The Solution

Override `getRequest()` and `getResponse()` in your OAuth guard to return the raw Node.js objects:

```typescript
import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class GoogleOAuthGuard extends AuthGuard('google') {
  getRequest(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    // Return the raw Node.js IncomingMessage for Passport compatibility
    return request.raw || request;
  }

  getResponse(context: ExecutionContext) {
    const response = context.switchToHttp().getResponse();
    // Return the raw Node.js ServerResponse for Passport compatibility
    return response.raw || response;
  }

  handleRequest<TUser = unknown>(
    err: Error | null,
    user: TUser | false,
    _info: unknown,
    context: ExecutionContext,
  ): TUser {
    if (err || !user) {
      throw err || new Error('Authentication failed');
    }

    // IMPORTANT: Copy user from raw request to Fastify request
    // so controllers can access req.user normally
    const fastifyRequest = context.switchToHttp().getRequest();
    fastifyRequest.user = user;

    return user;
  }
}
```

**What this does:**
1. `getRequest()` returns `request.raw` - the underlying Node.js request object
2. `getResponse()` returns `response.raw` - the underlying Node.js response object
3. Passport performs OAuth using these raw objects
4. `handleRequest()` copies the authenticated user back to the Fastify request
5. Your controllers can now access `req.user` as normal

**Example in Controller:**
```typescript
@Get('google/callback')
@Public()
@UseGuards(GoogleOAuthGuard)
async googleAuthCallback(
  @Req() req: FastifyRequest & { user?: GoogleProfile },
  @Res() res: FastifyReply,
) {
  // Guard has set req.user for us
  const profile = req.user;

  // Use Fastify methods for response
  return res.redirect(302, redirectUrl.toString());
}
```

### Cookies with Fastify

Fastify uses `@fastify/cookie` plugin for cookie handling.

**Set Cookie:**
```typescript
res.setCookie('name', 'value', {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/api/auth',
  maxAge: 14 * 24 * 60 * 60 * 1000, // milliseconds
});
```

**Read Cookie:**
```typescript
const value = req.cookies['name'];
```

**Clear Cookie:**
```typescript
res.clearCookie('name', { path: '/api/auth' });
```

---

## Database Patterns

### Prisma Transactions

When creating related records (e.g., user with roles), always use transactions to maintain data consistency.

#### Why Transactions Matter

Without transactions, you can encounter foreign key violations:

**❌ WRONG (No Transaction):**
```typescript
// This can fail if user creation succeeds but role assignment fails
const user = await prisma.user.create({
  data: { email, displayName }
});

await prisma.userRole.create({
  data: {
    userId: user.id,
    roleId: defaultRole.id, // FK violation if role doesn't exist
  }
});
```

**✅ CORRECT (With Transaction):**
```typescript
const user = await prisma.$transaction(async (tx) => {
  const newUser = await tx.user.create({
    data: {
      email,
      displayName,
      userRoles: {
        create: {
          roleId: defaultRole.id,
        },
      },
      userSettings: {
        create: {
          value: DEFAULT_USER_SETTINGS,
        },
      },
    },
    include: {
      userRoles: {
        include: { role: true },
      },
    },
  });

  return newUser;
});
```

**Benefits:**
- All-or-nothing: Either all records are created or none
- No orphaned records
- No foreign key violations
- Consistent database state

### Nested Creates

Prisma supports nested creates which are automatically wrapped in transactions:

```typescript
const user = await prisma.user.create({
  data: {
    email: 'user@example.com',
    // Create related records in the same operation
    identities: {
      create: {
        provider: 'google',
        providerSubject: 'google-id-123',
        providerEmail: 'user@example.com',
      },
    },
    userRoles: {
      create: {
        roleId: roleId,
      },
    },
    userSettings: {
      create: {
        value: { theme: 'light' },
      },
    },
  },
  include: {
    identities: true,
    userRoles: { include: { role: true } },
    userSettings: true,
  },
});
```

### Seeding the Database

The seed script (`apps/api/prisma/seed.ts`) is idempotent and safe to run multiple times.

**Running Seeds:**

**In Docker:**
```bash
cd infra/compose
docker compose -f base.compose.yml -f dev.compose.yml exec api npm run prisma:seed
```

**Locally:**
```bash
# Needs the POSTGRES_* variables set
cd apps/api
npm run prisma:seed
```

**What Gets Seeded:**
- RBAC roles (admin, contributor, viewer)
- RBAC permissions (users:read, users:write, system_settings:read, etc.)
- Role-permission assignments
- Default system settings

**When to Run Seeds:**
- Before first login
- After database reset
- After pulling schema changes that add new roles/permissions
- In CI/CD before running tests

---

## Common Pitfalls and Solutions

### 1. "Default role not found" Error

**Symptom:** First OAuth login fails with database error.

**Cause:** Database hasn't been seeded with RBAC roles.

**Solution:**
```bash
cd infra/compose
docker compose -f base.compose.yml -f dev.compose.yml exec api npm run prisma:seed
```

### 2. Passport OAuth Not Working with Fastify

**Symptom:** OAuth redirect fails, or user object is undefined in callback.

**Cause:** Passport expects Express-style request/response objects.

**Solution:** Use the guard pattern shown above with `getRequest()`, `getResponse()`, and `handleRequest()` overrides to return raw Node.js objects and copy user back to Fastify request.

### 3. Response Method Not Working

**Symptom:** `res.status(200).json()` throws an error.

**Cause:** Using Express-style methods with Fastify adapter.

**Solution:** Use Fastify methods: `res.code(200).send()` or let NestJS handle the response.

### 4. Foreign Key Violation on User Creation

**Symptom:** User creation fails with FK constraint error.

**Cause:** Not using transaction when creating user with roles.

**Solution:** Wrap in `prisma.$transaction()` or use nested creates.

### 5. Error Messages in Redirect URLs

A single sign-on callback that the guard refuses redirects with a fixed code instead (`apps/api/src/auth/oauth-callback-refusal.ts`).

**Symptom:** Redirect fails or displays malformed error message.

**Cause:** Error messages contain newlines or special characters not safe for URLs.

**Solution:** Sanitize error messages before adding to URL:
```typescript
const errorMessage = error instanceof Error
  ? encodeURIComponent(error.message.replace(/[\r\n]/g, ' ').substring(0, 100))
  : 'authentication_failed';
return res.redirect(`${appUrl}/auth/callback?error=${errorMessage}`);
```

---

## Testing Guidelines

### Running Tests

**Backend Tests:**
```bash
cd apps/api
npm test                # Run all tests
npm run test:watch      # Watch mode
npm run test:cov        # With coverage
npm run test:e2e        # E2E tests only
```

**Frontend Tests:**
```bash
cd apps/web
npm test                # Run all tests
npm run test:watch      # Watch mode
npm run test:coverage   # With coverage
```

### Test Database

`npm test` needs no database: the integration specs run the app with a mocked Prisma. The tests load the checked-in `apps/api/.env.test`, which points to a PostgreSQL database on `localhost:5433` (`enterprise_app_test`). Specs that need a real server are opt-in; start the test database first (from `infra/compose`):

```bash
docker compose -f test.compose.yml up -d
```

See [TESTING.md](./TESTING.md) for the opt-in suites. Never point tests at your development database.

### Mocking OAuth in Tests

OAuth strategies are mocked in tests to avoid external dependencies:

```typescript
import { MockGoogleStrategy } from '../../test/mocks/google-oauth.mock';

// Set custom profile for test
MockGoogleStrategy.setMockProfile({
  email: 'test@example.com',
  displayName: 'Test User',
});

// Perform OAuth test
const response = await request(app.getHttpServer())
  .get('/api/auth/google/callback')
  .expect(302);
```

---

## Debugging Tips

### Debugging OAuth Flow

1. **Check Environment Variables:**
   ```bash
   echo $GOOGLE_CLIENT_ID
   echo $GOOGLE_CLIENT_SECRET
   echo $GOOGLE_CALLBACK_URL
   ```

2. **Verify Callback URL:**
   - Must match exactly in Google Cloud Console
   - Include protocol: `http://` or `https://`
   - Include port if not 80/443: `http://localhost:8319/api/auth/google/callback`

3. **Check Container Logs:**
   ```bash
   cd infra/compose
   docker compose -f base.compose.yml -f dev.compose.yml logs -f api
   ```

4. **Test OAuth Provider Endpoint:**
   ```bash
   curl http://localhost:8319/api/auth/providers
   ```

### Debugging Database Issues

1. **Check the Database Connection:**
   ```bash
   cd infra/compose
   docker compose -f base.compose.yml -f dev.compose.yml exec api npm run db:test
   ```

2. **Inspect Database:**

   PostgreSQL is an external server. Connect with any client that can reach it, using the `POSTGRES_*` values from `infra/compose/.env`:
   ```bash
   psql -h <POSTGRES_HOST> -p <POSTGRES_PORT> -U <POSTGRES_USER> -d <POSTGRES_DB>
   \dt              # List tables
   SELECT * FROM roles;
   SELECT * FROM permissions;
   ```

3. **View Prisma Logs:**
   Set `LOG_LEVEL=debug` in `.env` to see SQL queries.

### Common Log Messages

**"Database connected"**
✅ Prisma successfully connected to PostgreSQL

**"User logged out: user@example.com"**
✅ Logout successful

**"Refresh token reuse detected for user: xxx"**
⚠️ Security alert: Possible token theft

**"CRITICAL: Default role \"contributor\" not found in database..."**
❌ Database not seeded - run `npm run prisma:seed`

---

## Development Workflow

### Making Database Changes

1. **Update Prisma Schema:**
   ```bash
   cd apps/api
   # Edit prisma/schema.prisma
   ```

2. **Create Migration:**
   ```bash
   # On the host, from apps/api, with the POSTGRES_* variables set.
   # The dev API container mounts prisma/ read-only, so it cannot write migration files.
   npm run prisma:migrate:dev -- --name descriptive_name
   ```

   To apply existing migrations to the running dev stack, run `npm run db:migrate` from the repository root. It runs `prisma migrate deploy` inside the API container (using `infra/compose/.env`) and generates the Prisma client on the host; the migration step is skipped if the stack is not running.

3. **Generate Prisma Client:**
   ```bash
   # Using npm script (recommended)
   npm run prisma:generate

   # Or in the Docker container (from infra/compose), then restart the API
   docker compose -f base.compose.yml -f dev.compose.yml exec api npm run prisma:generate
   docker compose -f base.compose.yml -f dev.compose.yml restart api
   ```

4. **Update Seeds (if needed):**
   ```bash
   # Edit prisma/seed.ts
   npm run prisma:seed   # needs the POSTGRES_* variables set

   # Or in the Docker container (from infra/compose)
   docker compose -f base.compose.yml -f dev.compose.yml exec api npm run prisma:seed
   ```

**Note:** The project uses individual database environment variables (`POSTGRES_HOST`, `POSTGRES_PORT`, etc.) instead of a single `DATABASE_URL`. The npm scripts (`prisma:*`) automatically construct the connection URL from these variables. See `apps/api/scripts/README.md` for details.

### Adding New API Endpoints

1. Create DTO with Zod schema
2. Add controller method with `@Auth()` (guards, and the credentials and permissions shown in the API reference), or `@Public()`. A route under `connections`, `catalog`, `data-imports`, `semantic-models`, `ontologies` or `data-agent` also declares [access](specs/ACCESS-CONTROL.md#5-route-declaration-and-architecture-test): `access: { type, level: 'use' | 'edit' | 'owner', param }` when the id of the item is in the path, or `access: 'in-service'` and a call to `AccessService` (`assert`, or `where` for a list) when it is not. A route with no item goes into `NO_ITEM` of `apps/api/test/architecture/access-control.spec.ts` with its reason. The service throws `itemNotFound(type, id)` for an unknown id. The API reference gets the 404 and 403 from the declaration. A guard of the feature, such as a switch that answers 404 while off, goes in `@Auth({ guards: [...] })`, not in `@UseGuards`: it then runs after the permissions and before the access check
3. Implement service method with business logic
4. Add `@nestjs/swagger` decorators for documentation. Tag with `@ApiTag('KEY')` from `apps/api/src/openapi/api-tags.ts`, never `@ApiTags`. Start the summary with a verb and leave permissions out of it. A handler that refuses a personal access token itself takes `@ApiWebSession()` above `@Auth()`. Never add a bare `@ApiBearerAuth()`. A route guarded by `JwtAuthGuard` alone takes `ApiSignedIn()`, or `ApiWebSession()` when it refuses a personal access token (`apps/api/src/openapi/api-credentials.ts`)
5. Describe the success response. Add a schema to the module's `*.responses.ts` and put `ApiData` (`{ data, meta }`), `ApiBareData` (the handler returns `{ data }` itself), `ApiNoData` (`meta` alone), `ApiRawJson` (no envelope) or `ApiDownload` on the handler (`apps/api/src/openapi/response-schema.ts`). A `204` or a redirect has no body and needs none. Never write an error schema by hand: every error gets one from `apps/api/src/openapi/api-errors.ts`. `apps/api/test/openapi/openapi-responses.spec.ts` fails otherwise. Add every new response field to the schema by hand: `tsc` reports a documented field that is missing, not an extra one that is undocumented. A paged list answers `items`, `total`, `page`, `pageSize` and `totalPages`: put `...pageOf(ItemSchema)` in its schema and compute `totalPages` with `totalPagesOf` (`apps/api/src/common/utils/paging.ts`)
6. Write tests (unit + integration)
7. Update API.md documentation

### The API Reference Page

The page at `/api/docs` is Scalar API Reference. The API serves it itself (`apps/api/src/openapi/reference-page.ts`): the settings of the page, the colours and the content security policy are in that file.

The browser file is vendored in `apps/api/vendor/scalar-api-reference`, at the version in `vendor.json`. The npm package is not a dependency, because only one file is served. Never edit the vendored files by hand. Use the script:

```bash
cd apps/api
node scripts/update-api-reference.js          # check the files against vendor.json
node scripts/update-api-reference.js 1.89.0   # download that exact version and replace them
```

It exits with 1 on any problem. After an update, run the API tests and look at `/api/docs` in a headful browser (never headless; under `xvfb-run -a` on a machine without a desktop). Check both the light and the dark theme, **Test** and **Send** on an operation, and that the page makes no request to another origin and reports no content security policy error.

### Adding New Guards

1. Create guard in `apps/api/src/auth/guards/`
2. Implement `canActivate()` method
3. Register in module if not global
4. Add tests for guard logic
5. Document usage in [SECURITY-ARCHITECTURE.md](./SECURITY-ARCHITECTURE.md)

---

## Performance Considerations

### Fastify Performance Tips

1. **Avoid `@Res()` decorator when possible** - Let NestJS handle serialization
2. **Use schema validation** - Fastify's built-in validation is faster than runtime checks
3. **Enable compression** - Use `@fastify/compress` for large responses
4. **Connection pooling** - Prisma handles this automatically

### Database Query Optimization

1. **Use `select` to limit fields:**
   ```typescript
   const user = await prisma.user.findUnique({
     where: { id },
     select: { id: true, email: true, displayName: true },
   });
   ```

2. **Use `include` judiciously:**
   ```typescript
   // Only include what you need
   include: {
     userRoles: {
       include: { role: true }, // Avoid deep nesting
     },
   }
   ```

3. **Index frequently queried fields** - Already done in schema for email, provider combinations

---

## Resources

- [NestJS Documentation](https://docs.nestjs.com/)
- [Fastify Documentation](https://www.fastify.io/)
- [Prisma Documentation](https://www.prisma.io/docs/)
- [Passport.js Documentation](http://www.passportjs.org/)
- [Project SECURITY-ARCHITECTURE.md](./SECURITY-ARCHITECTURE.md)
- [Project TESTING.md](./TESTING.md)

---

## Getting Help

If you encounter issues:

1. Check this guide for common pitfalls
2. Review container logs (from `infra/compose`): `docker compose -f base.compose.yml -f dev.compose.yml logs -f api`
3. Verify database seeds have run
4. Check environment variables are set correctly
5. Consult the specification docs in `docs/specs/`
6. Ask the team in Slack/Teams

## Summary

Key takeaways for developers:

- ✅ **Use Fastify methods**: `code()` and `send()`, not `status()` and `json()`
- ✅ **Seed before first login**: `npm run prisma:seed` in the API container
- ✅ **Use transactions**: Wrap related creates in `prisma.$transaction()`
- ✅ **Return raw objects for OAuth**: Override guard methods for Passport compatibility
- ✅ **Sanitize redirect URLs**: Encode and remove newlines from error messages

Following these patterns will help you avoid the most common issues and maintain consistency with the existing codebase.
