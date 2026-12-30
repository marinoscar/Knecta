/**
 * The Share API of a connection, a semantic model, an ontology (ACC.3, #1377;
 * docs/specs/ACCESS-CONTROL.md, "Share API") and an LLM model (#1392). Shares are changed by a
 * person in the web application only: no job, MCP tool or access token.
 *
 * Audit and logs hold ids and levels only.
 */
import { ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { AccessGrantLevel, Prisma } from '@prisma/client';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { ROLES } from '../../common/constants/roles.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { isAdministrator } from '../access-actor';
import { ACCESS_ITEMS, itemNotFound, type AccessItemType, type AccessLevel, type OwnedItemType } from '../access-items';
import { AccessService, type ItemAccess } from '../access.service';
import { ITEM_ROWS, SET_OWNER } from './item-rows';
import type { SetGrant } from './sharing.dto';

type Tx = Prisma.TransactionClient;

/** A change can wait for a longer write of the same item. */
const SHARE_TRANSACTION = { maxWait: 5_000, timeout: 20_000 };

const PERSON = { select: { id: true, displayName: true, providerDisplayName: true } } as const;
interface Person {
  id: string;
  displayName: string | null;
  providerDisplayName: string | null;
}
const nameOf = (person: Person): string | null => person.displayName || person.providerDisplayName || null;

export interface GrantView {
  id: string;
  subject: { kind: 'user' | 'group'; id: string; name: string; detail: string | number };
  level: AccessGrantLevel;
  grantedBy: ItemAccess['owner'];
  createdAt: Date;
}

export interface SharingView {
  owner: ItemAccess['owner'];
  myLevel: AccessLevel;
  canShare: boolean;
  /** Only for an LLM model: while true everyone may use it, and its grants change nothing. */
  isDefault?: boolean;
  /** This and what follows only with level `owner`. */
  everyone?: AccessGrantLevel | null;
  everyoneGrantId?: string | null;
  grants?: GrantView[];
}

const refused = (code: string, message: string) => new UnprocessableEntityException({ code, message });

@Injectable()
export class AccessSharingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  /** Who can reach the item. A person who does not own it learns the owner and their own level. */
  async view(user: RequestUser, type: AccessItemType, id: string): Promise<SharingView> {
    const mine = [...(await this.access.describe(user, type, [id])).values()][0];
    if (!mine) throw itemNotFound(type, id);
    const { owner, level: myLevel } = mine;
    const model = type === 'ai_model' && (await this.prisma.llmModel.findUnique({ where: { id }, select: { isDefault: true } }));
    const isDefault = model ? { isDefault: model.isDefault } : {};
    if (myLevel !== 'owner') return { owner, myLevel, canShare: false, ...isDefault };

    const rows = await this.prisma.accessGrant.findMany({
      where: { [ACCESS_ITEMS[type].grantKey]: id },
      include: {
        user: { select: { ...PERSON.select, email: true } },
        group: { select: { id: true, name: true, _count: { select: { members: true } } } },
        createdByUser: PERSON,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const everyone = rows.find((row) => row.subject === 'everyone');
    return {
      owner,
      myLevel,
      canShare: user.permissions.includes(ACCESS_ITEMS[type].writePermission),
      ...isDefault,
      everyone: everyone?.level ?? null,
      everyoneGrantId: everyone?.id ?? null,
      grants: rows.flatMap(({ id: grantId, user: person, group, level, createdByUser, createdAt }) => {
        const subject = person
          ? { kind: 'user' as const, id: person.id, name: nameOf(person) ?? person.email, detail: person.email }
          : group && { kind: 'group' as const, id: group.id, name: group.name, detail: group._count.members };
        return subject ? [{ id: grantId, subject, level, grantedBy: createdByUser && { id: createdByUser.id, displayName: nameOf(createdByUser) }, createdAt }] : [];
      }),
    };
  }

  /** Shares the item with one subject, or changes the level it has. */
  async setGrant(user: RequestUser, type: AccessItemType, id: string, { subject, level }: SetGrant): Promise<SharingView> {
    const { label, grantLevels } = ACCESS_ITEMS[type];
    if (!grantLevels.includes(level)) throw refused('LEVEL_NOT_ALLOWED', `A ${label.toLowerCase()} can only be shared for use`);
    const subjectId = subject.kind === 'everyone' ? null : subject.id;

    await this.change(user, type, id, async (tx, ownerId) => {
      if (subject.kind === 'user' && subject.id === ownerId) throw refused('SUBJECT_IS_OWNER', 'The owner has every right on the item already');
      await this.assertSubject(tx, subject);
      const grant = {
        [ACCESS_ITEMS[type].grantKey]: id,
        subject: subject.kind,
        userId: subject.kind === 'user' ? subject.id : null,
        groupId: subject.kind === 'group' ? subject.id : null,
      };
      const existing = await tx.accessGrant.findFirst({ where: grant });
      if (existing?.level === level) return;
      if (existing) await tx.accessGrant.update({ where: { id: existing.id }, data: { level } });
      else await tx.accessGrant.create({ data: { ...grant, level, createdByUserId: user.id } });
      await this.audit(tx, user, type, id, existing ? 'changed' : 'granted', { subjectKind: subject.kind, subjectId, from: existing?.level ?? null, to: level });
    });
    return this.view(user, type, id);
  }

  async removeGrant(user: RequestUser, type: AccessItemType, id: string, grantId: string): Promise<void> {
    await this.change(user, type, id, async (tx) => {
      const grant = await tx.accessGrant.findFirst({ where: { id: grantId, [ACCESS_ITEMS[type].grantKey]: id } });
      if (!grant) throw new NotFoundException({ code: 'GRANT_NOT_FOUND', message: 'The item is not shared by a grant with this id' });
      await tx.accessGrant.delete({ where: { id: grant.id } });
      await this.audit(tx, user, type, id, 'revoked', { subjectKind: grant.subject, subjectId: grant.userId ?? grant.groupId, from: grant.level, to: null });
    });
  }

  /** Gives the item to another person. The previous owner keeps no access of their own. */
  async setOwner(user: RequestUser, type: OwnedItemType, id: string, userId: string): Promise<SharingView> {
    if (!isAdministrator(user)) throw new ForbiddenException('Only an administrator can change the owner');

    await this.change(user, type, id, async (tx, ownerId) => {
      if (ownerId === userId) return;
      if (!(await this.mayOwn(tx, type, userId))) {
        throw refused('OWNER_NOT_ALLOWED', `The new owner must be an active user whose role has ${ACCESS_ITEMS[type].writePermission}`);
      }
      const theirGrant = { [ACCESS_ITEMS[type].grantKey]: id, userId };
      const had = await tx.accessGrant.findFirst({ where: theirGrant });
      await tx.accessGrant.deleteMany({ where: theirGrant });
      await SET_OWNER[type](tx, id, userId);
      await this.audit(tx, user, type, id, 'owner_changed', { fromUserId: ownerId, toUserId: userId, removedLevel: had?.level ?? null });
    });
    return this.view(user, type, id);
  }

  /** One transaction that holds the row of the item. The right to share is read again under the lock: it can be gone since the guard. */
  private async change(user: RequestUser, type: AccessItemType, id: string, work: (tx: Tx, ownerId: string | null) => Promise<void>): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const [item] = await ITEM_ROWS[type].lock(tx, id);
      if (!item) throw itemNotFound(type, id);
      await this.access.assert(user, type, id, 'owner', tx);
      ITEM_ROWS[type].assertNotDeleting(item);
      await work(tx, item.ownerId);
    }, SHARE_TRANSACTION);
  }

  /** 422 unless the person exists and is active, or the group exists. The row stays until the grant that points at it is stored. */
  private async assertSubject(tx: Tx, subject: SetGrant['subject']): Promise<void> {
    if (subject.kind === 'everyone') return;
    const found =
      subject.kind === 'user'
        ? await tx.$queryRaw<unknown[]>`SELECT id FROM users WHERE id = ${subject.id}::uuid AND is_active FOR KEY SHARE`
        : await tx.$queryRaw<unknown[]>`SELECT id FROM user_groups WHERE id = ${subject.id}::uuid FOR KEY SHARE`;
    if (found.length === 0) throw refused('SUBJECT_NOT_FOUND', subject.kind === 'user' ? 'No active user has this id' : 'No group has this id');
  }

  private async mayOwn(tx: Tx, type: OwnedItemType, userId: string): Promise<boolean> {
    const role = { OR: [{ name: ROLES.ADMIN }, { rolePermissions: { some: { permission: { name: ACCESS_ITEMS[type].writePermission } } } }] };
    return (await tx.user.count({ where: { id: userId, isActive: true, userRoles: { some: { role } } } })) > 0;
  }

  private async audit(
    tx: Tx,
    user: RequestUser,
    type: AccessItemType,
    id: string,
    what: 'granted' | 'changed' | 'revoked' | 'owner_changed',
    meta: Record<string, string | null>,
  ): Promise<void> {
    await tx.auditEvent.create({ data: { actorUserId: user.id, action: `access.${what}`, targetType: ACCESS_ITEMS[type].auditTarget, targetId: id, meta } });
  }
}
