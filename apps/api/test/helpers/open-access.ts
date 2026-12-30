import { AccessService, type AccessRow } from '../../src/access/access.service';
import type { AccessActor } from '../../src/access/access-actor';
import type { AccessItemType, AccessLevel } from '../../src/access/access-items';

/**
 * `AccessService` for the tests whose database is a mock, which cannot answer
 * its SQL: every person owns every id, unknown ones too, so that a spec of
 * another subject needs no grants. A spec sets `levelFor` to see a refusal; the
 * decision itself is tested on a real database.
 */
export class OpenAccessService extends AccessService {
  levelFor: (type: AccessItemType, id: string, actor: AccessActor) => AccessLevel | null = () => 'owner';

  protected async read(actor: AccessActor, type: AccessItemType, ids: readonly string[]): Promise<AccessRow[]> {
    return ids.map((id) => ({ id, level: this.levelFor(type, id, actor), ownerId: null, ownerName: null, shared: 'private' as const }));
  }

  async sharedOf(_type: 'ai_model', ids: readonly string[]): Promise<Map<string, AccessRow['shared']>> {
    return new Map(ids.map((id) => [id, 'private']));
  }
}

/** For `overrideProvider(AccessService).useFactory(...)`, beside the mocked `PrismaService`. */
export const openAccess = (prisma: unknown) => new OpenAccessService(prisma as ConstructorParameters<typeof AccessService>[0]);
