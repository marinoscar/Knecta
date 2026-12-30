/**
 * Shared helpers for MCP unit tests. Not imported by production code.
 */
import { McpAuthContext } from '../../src/mcp/mcp-auth.types';
import type { AuthService } from '../../src/auth/auth.service';

export function makeMcpAuth(
  overrides: Partial<McpAuthContext> = {},
): McpAuthContext {
  const scopes = overrides.scopes ?? [
    'ontologies:read',
    'data_agent:read',
    'data_agent:write',
  ];
  return {
    user: { id: overrides.userId ?? 'user-1', userRoles: [{ role: { name: 'contributor', rolePermissions: [] } }] } as any,
    userId: 'user-1',
    clientId: 'client-abc',
    oauthClientId: '11111111-1111-1111-1111-111111111111',
    clientName: 'Claude',
    grantId: '22222222-2222-2222-2222-222222222222',
    scopes,
    permissions: overrides.permissions ?? scopes,
    ...overrides,
  };
}

/**
 * The context of a stored person, for a spec that calls a tool directly: the
 * user and their permissions are loaded as `McpAuthGuard` loads them.
 */
export async function storedMcpAuth(auth: Pick<AuthService, 'validateJwtPayload'>, userId: string): Promise<McpAuthContext> {
  const user = (await auth.validateJwtPayload({ sub: userId, email: '', roles: [] }))!;
  const permissions = user.userRoles.flatMap((ur) => ur.role.rolePermissions.map((rp) => rp.permission.name));
  return makeMcpAuth({ user, userId, permissions: [...new Set(permissions)] });
}

type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date) return value?.getTime() === cond.getTime();
    if (cond && typeof cond === 'object') {
      if ('lte' in cond && !(value instanceof Date && value <= cond.lte)) return false;
      if ('lt' in cond && !(value instanceof Date && value < cond.lt)) return false;
      if ('gt' in cond && !(value instanceof Date && value > cond.gt)) return false;
      if ('gte' in cond && !(value instanceof Date && value >= cond.gte)) return false;
      return true;
    }
    return value === cond;
  });
}

/**
 * An in-memory `mcp_sessions` table behind a Prisma mock delegate. The `rows`
 * map outlives app instances, which is how tests simulate an API restart.
 */
export function installMcpSessionStore(
  delegate: any,
  rows: Map<string, Row> = new Map(),
): Map<string, Row> {
  delegate.create.mockImplementation(async ({ data }: any) => {
    const row = { closedAt: null, ...data };
    rows.set(row.id, row);
    return { ...row };
  });
  delegate.findUnique.mockImplementation(async ({ where }: any) => {
    const row = rows.get(where.id);
    return row ? { ...row } : null;
  });
  delegate.update.mockImplementation(async ({ where, data }: any) => {
    const row = rows.get(where.id);
    if (!row) throw new Error('not found');
    Object.assign(row, data);
    return { ...row };
  });
  delegate.updateMany.mockImplementation(async ({ where, data }: any) => {
    let count = 0;
    for (const row of rows.values()) {
      if (matches(row, where)) {
        Object.assign(row, data);
        count++;
      }
    }
    return { count };
  });
  delegate.deleteMany.mockImplementation(async ({ where }: any) => {
    let count = 0;
    for (const [id, row] of rows) {
      if (matches(row, where)) {
        rows.delete(id);
        count++;
      }
    }
    return { count };
  });
  delegate.count.mockImplementation(
    async ({ where }: any = {}) =>
      [...rows.values()].filter((r) => matches(r, where)).length,
  );
  return rows;
}

/** A clock tests move by hand */
export class FakeMcpClock {
  constructor(private current = new Date('2026-12-13T10:00:00.000Z')) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
  advanceMinutes(minutes: number): void {
    this.current = new Date(this.current.getTime() + minutes * 60_000);
  }
}
