import { randomUUID } from 'crypto';

/**
 * In-memory stand-in for the OAuth Prisma delegates (oAuthClient,
 * oAuthPendingAuthorization, oAuthGrant, oAuthRefreshToken,
 * oAuthAuthorizationCode) on top of the shared Prisma mock, so integration
 * tests can run the whole authorize → consent → token → MCP flow.
 *
 * Supports only the query shapes the OAuth code uses.
 */
export interface OAuthStore {
  clients: Map<string, any>;
  pending: Map<string, any>;
  grants: Map<string, any>;
  refreshTokens: Map<string, any>;
  codes: Map<string, any>;
  addClient(data: Partial<any> & { clientId: string; redirectUris: string[] }): any;
}

function matches(row: any, where: any): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'client') {
      const sub = cond as any;
      if (sub?.disabledAt === null && row.__client?.disabledAt) return false;
      continue;
    }
    const value = row[key];
    if (cond === null) {
      if (value !== null && value !== undefined) return false;
    } else if (cond instanceof Date) {
      if (!(value instanceof Date) || value.getTime() !== cond.getTime()) return false;
    } else if (typeof cond === 'object') {
      const c = cond as any;
      if ('gt' in c && !(value > c.gt)) return false;
      if ('lt' in c && !(value < c.lt)) return false;
      if ('in' in c && !c.in.includes(value)) return false;
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

export function installOAuthStore(prismaMock: any): OAuthStore {
  const clients = new Map<string, any>();
  const pending = new Map<string, any>();
  const grants = new Map<string, any>();
  const refreshTokens = new Map<string, any>();
  const codes = new Map<string, any>();

  const clientById = (id: string) => clients.get(id) ?? null;

  // ---- oAuthClient -------------------------------------------------------
  prismaMock.oAuthClient.findUnique.mockImplementation(async ({ where }: any) => {
    if (where.id) return clients.get(where.id) ?? null;
    for (const c of clients.values()) if (c.clientId === where.clientId) return c;
    return null;
  });
  prismaMock.oAuthClient.update.mockImplementation(async ({ where, data }: any) => {
    const c = clients.get(where.id);
    if (!c) throw new Error('not found');
    Object.assign(c, data, { updatedAt: new Date() });
    return c;
  });
  const newClient = (data: any) => ({
    id: randomUUID(),
    secretHash: null,
    metadata: null,
    createdById: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastUsedAt: null,
    disabledAt: null,
    metadataExpiresAt: null,
    ...data,
  });
  prismaMock.oAuthClient.create.mockImplementation(async ({ data }: any) => {
    for (const c of clients.values()) {
      if (c.clientId === data.clientId) throw new Error('unique constraint');
    }
    const row = newClient(data);
    clients.set(row.id, row);
    return row;
  });
  prismaMock.oAuthClient.upsert.mockImplementation(async ({ where, create, update }: any) => {
    for (const c of clients.values()) {
      if (c.clientId === where.clientId) {
        Object.assign(c, update, { updatedAt: new Date() });
        return c;
      }
    }
    const row = newClient(create);
    clients.set(row.id, row);
    return row;
  });
  const activeGrants = (oauthClientId: string) =>
    [...grants.values()].filter((g) => g.oauthClientId === oauthClientId && !g.revokedAt).length;
  const clientMatches = (c: any, where: any): boolean => {
    if (!where) return true;
    const { OR, ...rest } = where;
    if (!matches(c, rest)) return false;
    if (OR) return OR.some((w: any) => matches(c, w));
    return true;
  };
  prismaMock.oAuthClient.findMany.mockImplementation(async ({ where, include }: any = {}) => {
    return [...clients.values()]
      .filter((c) => clientMatches(c, where))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((c) => (include?._count ? { ...c, _count: { grants: activeGrants(c.id) } } : { ...c }));
  });
  prismaMock.oAuthClient.deleteMany.mockImplementation(async ({ where }: any = {}) => {
    let count = 0;
    for (const [id, c] of clients) {
      if (clientMatches(c, where)) {
        clients.delete(id);
        for (const [gid, g] of grants) if (g.oauthClientId === id) grants.delete(gid);
        count++;
      }
    }
    return { count };
  });

  // ---- oAuthPendingAuthorization ----------------------------------------
  prismaMock.oAuthPendingAuthorization.create.mockImplementation(async ({ data }: any) => {
    const row = { id: randomUUID(), consumedAt: null, createdAt: new Date(), ...data };
    pending.set(row.id, row);
    return row;
  });
  prismaMock.oAuthPendingAuthorization.findUnique.mockImplementation(
    async ({ where, include }: any) => {
      const row = pending.get(where.id);
      if (!row) return null;
      return include?.client ? { ...row, client: clientById(row.oauthClientId) } : row;
    },
  );
  prismaMock.oAuthPendingAuthorization.updateMany.mockImplementation(
    async ({ where, data }: any) => {
      let count = 0;
      for (const row of pending.values()) {
        if (matches(row, where)) {
          Object.assign(row, data);
          count++;
        }
      }
      return { count };
    },
  );
  prismaMock.oAuthPendingAuthorization.deleteMany.mockResolvedValue({ count: 0 });

  // ---- oAuthGrant -------------------------------------------------------
  const withClient = (g: any, include: any) =>
    include?.client ? { ...g, client: clientById(g.oauthClientId) } : { ...g };
  prismaMock.oAuthGrant.findUnique.mockImplementation(async ({ where, include }: any) => {
    let g: any = null;
    if (where.id) g = grants.get(where.id) ?? null;
    else if (where.userId_oauthClientId) {
      const { userId, oauthClientId } = where.userId_oauthClientId;
      for (const row of grants.values()) {
        if (row.userId === userId && row.oauthClientId === oauthClientId) g = row;
      }
    }
    return g ? withClient(g, include) : null;
  });
  prismaMock.oAuthGrant.upsert.mockImplementation(async ({ where, create, update }: any) => {
    const { userId, oauthClientId } = where.userId_oauthClientId;
    for (const row of grants.values()) {
      if (row.userId === userId && row.oauthClientId === oauthClientId) {
        Object.assign(row, update, { updatedAt: new Date() });
        return { ...row };
      }
    }
    const row = {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      lastUsedAt: null,
      revokedAt: null,
      ...create,
    };
    grants.set(row.id, row);
    return { ...row };
  });
  prismaMock.oAuthGrant.update.mockImplementation(async ({ where, data }: any) => {
    const g = grants.get(where.id);
    if (!g) throw new Error('not found');
    Object.assign(g, data, { updatedAt: new Date() });
    return { ...g };
  });
  prismaMock.oAuthGrant.findMany.mockImplementation(async ({ where, include }: any) => {
    return [...grants.values()]
      .map((g) => ({ ...g, __client: clientById(g.oauthClientId) }))
      .filter((g) => matches(g, where))
      .map(({ __client, ...g }) => withClient(g, include));
  });

  prismaMock.oAuthGrant.count.mockImplementation(async ({ where }: any = {}) => {
    return [...grants.values()].filter((g) => matches(g, where)).length;
  });

  // ---- oAuthRefreshToken ------------------------------------------------
  prismaMock.oAuthRefreshToken.create.mockImplementation(async ({ data }: any) => {
    const row = { id: randomUUID(), createdAt: new Date(), rotatedAt: null, revokedAt: null, ...data };
    refreshTokens.set(row.id, row);
    return row;
  });
  prismaMock.oAuthRefreshToken.findUnique.mockImplementation(async ({ where, include }: any) => {
    let row: any = null;
    for (const r of refreshTokens.values()) if (r.tokenHash === where.tokenHash) row = r;
    if (!row) return null;
    if (include?.grant) {
      const g = grants.get(row.grantId);
      return { ...row, grant: g ? { ...g, client: clientById(g.oauthClientId) } : null };
    }
    return { ...row };
  });
  prismaMock.oAuthRefreshToken.updateMany.mockImplementation(async ({ where, data }: any) => {
    let count = 0;
    for (const row of refreshTokens.values()) {
      if (matches(row, where)) {
        Object.assign(row, data);
        count++;
      }
    }
    return { count };
  });

  // ---- oAuthAuthorizationCode ------------------------------------------
  prismaMock.oAuthAuthorizationCode.create.mockImplementation(async ({ data }: any) => {
    const row = { id: randomUUID(), createdAt: new Date(), ...data };
    codes.set(row.code, row);
    return row;
  });
  prismaMock.oAuthAuthorizationCode.findUnique.mockImplementation(async ({ where }: any) => {
    const row = codes.get(where.code);
    return row ? { ...row } : null;
  });
  prismaMock.oAuthAuthorizationCode.updateMany.mockImplementation(
    async ({ where, data }: any) => {
      let count = 0;
      for (const row of codes.values()) {
        if (matches(row, where)) {
          Object.assign(row, data);
          count++;
        }
      }
      return { count };
    },
  );

  return {
    clients,
    pending,
    grants,
    refreshTokens,
    codes,
    addClient(data) {
      const row = {
        id: randomUUID(),
        name: 'Test AI App',
        type: 'public',
        secretHash: null,
        source: 'admin',
        metadata: null,
        createdById: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastUsedAt: null,
        disabledAt: null,
        metadataExpiresAt: null,
        ...data,
      };
      clients.set(row.id, row);
      return row;
    },
  };
}
