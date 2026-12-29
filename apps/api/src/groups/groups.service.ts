import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { groupGrantCounts } from '../access/group-grant-counts';
import { ROLES } from '../common/constants/roles.constants';
import { escapeLike } from '../common/utils/like';
import { totalPagesOf } from '../common/utils/paging';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateGroup, GroupListQuery, UpdateGroup } from './dto/groups.dto';

/** Members a list row shows. */
const MEMBERS_SHOWN = 5;

/** Most rights first. */
const ROLE_ORDER: readonly string[] = [ROLES.ADMIN, ROLES.CONTRIBUTOR, ROLES.VIEWER];

const GROUP_SELECT = { id: true, name: true, description: true, _count: { select: { members: true } } } satisfies Prisma.UserGroupSelect;
type GroupRow = Prisma.UserGroupGetPayload<{ select: typeof GROUP_SELECT }>;

export interface GroupListItem {
  id: string;
  name: string;
  description: string | null;
  memberCount: number;
  grantCount: number;
  members: { id: string; displayName: string }[];
}

export interface GroupDetail extends Omit<GroupListItem, 'members'> {
  members: { id: string; displayName: string; email: string; role: string | null; isActive: boolean }[];
}

/** The email for a person without a name; `firstMembers` says the same in SQL. */
const nameOf = (user: { displayName: string | null; providerDisplayName: string | null; email: string }) =>
  user.displayName || user.providerDisplayName || user.email;

const roleOf = (roles: string[]) => ROLE_ORDER.find((role) => roles.includes(role)) ?? roles[0] ?? null;

const groupNotFound = () => new NotFoundException({ code: 'GROUP_NOT_FOUND', message: 'Group not found' });

/**
 * Groups of people (ACC.2, #1376): made and filled by administrators, given
 * access like a person. Audit rows hold ids, and on a deletion the name.
 */
@Injectable()
export class GroupsService {
  constructor(private readonly prisma: PrismaService) {}

  async listGroups({ q, page, pageSize }: GroupListQuery) {
    const where = q ? Prisma.sql`name ILIKE ${`%${escapeLike(q)}%`}` : Prisma.sql`TRUE`;
    // In SQL: Prisma cannot order without letter case
    const [ids, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM user_groups WHERE ${where} ORDER BY lower(name), id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.prisma.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM user_groups WHERE ${where}`,
    ]);
    const found = await this.prisma.userGroup.findMany({ where: { id: { in: ids.map(({ id }) => id) } }, select: GROUP_SELECT });
    const rows = ids.flatMap(({ id }) => found.find((row) => row.id === id) ?? []);
    return { items: await this.listItems(rows), total, page, pageSize, totalPages: totalPagesOf(total, pageSize) };
  }

  async getGroup(id: string): Promise<GroupDetail> {
    const [group, grantCounts] = await Promise.all([
      this.prisma.userGroup.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          description: true,
          members: {
            select: {
              user: {
                select: {
                  id: true,
                  displayName: true,
                  providerDisplayName: true,
                  email: true,
                  isActive: true,
                  userRoles: { select: { role: { select: { name: true } } } },
                },
              },
            },
          },
        },
      }),
      groupGrantCounts(this.prisma, [id]),
    ]);
    if (!group) throw groupNotFound();
    const members = group.members
      .map(({ user }) => ({
        id: user.id,
        displayName: nameOf(user),
        email: user.email,
        role: roleOf(user.userRoles.map(({ role }) => role.name)),
        isActive: user.isActive,
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
    return {
      id: group.id,
      name: group.name,
      description: group.description,
      memberCount: members.length,
      grantCount: grantCounts.get(id) ?? 0,
      members,
    };
  }

  async createGroup({ name, description, memberIds = [] }: CreateGroup, actorUserId: string): Promise<GroupListItem> {
    const id = await this.withNameCheck(() =>
      this.prisma.$transaction(async (tx) => {
        await this.assertUsersExist(tx, memberIds);
        const group = await tx.userGroup.create({
          data: { name, description: description ?? null, createdByUserId: actorUserId },
          select: { id: true },
        });
        await this.addMembers(tx, group.id, memberIds, actorUserId);
        await this.audit(tx, actorUserId, 'group.created', group.id, { memberIds });
        return group.id;
      }),
    );
    return this.getListItem(id);
  }

  async updateGroup(id: string, dto: UpdateGroup, actorUserId: string): Promise<GroupListItem> {
    await this.withNameCheck(() =>
      this.prisma.$transaction(async (tx) => {
        await this.lockGroup(tx, id);
        const before = await tx.userGroup.findUniqueOrThrow({ where: { id }, select: { name: true, description: true } });
        const changed = (['name', 'description'] as const).filter((key) => dto[key] !== undefined && dto[key] !== before[key]);
        if (changed.length === 0) return;
        await tx.userGroup.update({ where: { id }, data: { name: dto.name, description: dto.description } });
        await this.audit(tx, actorUserId, 'group.updated', id, { changed });
      }),
    );
    return this.getListItem(id);
  }

  /** The whole list: who is not in it is removed. The same list writes nothing. */
  async setMembers(id: string, memberIds: string[], actorUserId: string): Promise<GroupListItem> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockGroup(tx, id);
      const before = (await tx.userGroupMember.findMany({ where: { groupId: id }, select: { userId: true } })).map((m) => m.userId);
      const current = new Set(before);
      const wanted = new Set(memberIds);
      const added = memberIds.filter((userId) => !current.has(userId));
      const removed = before.filter((userId) => !wanted.has(userId));
      if (added.length === 0 && removed.length === 0) return;
      await this.assertUsersExist(tx, added);
      if (removed.length > 0) await tx.userGroupMember.deleteMany({ where: { groupId: id, userId: { in: removed } } });
      await this.addMembers(tx, id, added, actorUserId);
      await this.audit(tx, actorUserId, 'group.members_changed', id, { added, removed });
    });
    return this.getListItem(id);
  }

  /** The members and grants go with the row (foreign keys). */
  async deleteGroup(id: string, actorUserId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockGroup(tx, id);
      const memberCount = await tx.userGroupMember.count({ where: { groupId: id } });
      const grantCount = (await groupGrantCounts(tx, [id])).get(id) ?? 0;
      const { name } = await tx.userGroup.delete({ where: { id }, select: { name: true } });
      await this.audit(tx, actorUserId, 'group.deleted', id, { name, memberCount, grantCount });
    });
  }

  private async getListItem(id: string): Promise<GroupListItem> {
    const row = await this.prisma.userGroup.findUnique({ where: { id }, select: GROUP_SELECT });
    if (!row) throw groupNotFound();
    return (await this.listItems([row]))[0];
  }

  private async listItems(rows: GroupRow[]): Promise<GroupListItem[]> {
    const ids = rows.map((row) => row.id);
    const [members, grantCounts] = await Promise.all([this.firstMembers(ids), groupGrantCounts(this.prisma, ids)]);
    return rows.map(({ id, name, description, _count }) => ({
      id,
      name,
      description,
      memberCount: _count.members,
      grantCount: grantCounts.get(id) ?? 0,
      members: members.filter((m) => m.groupId === id).map((m) => ({ id: m.id, displayName: m.displayName })),
    }));
  }

  /** In SQL: a nested `take` of Prisma would read every member of every group of the page. */
  private async firstMembers(groupIds: string[]) {
    if (groupIds.length === 0) return [];
    return this.prisma.$queryRaw<{ groupId: string; id: string; displayName: string }[]>`
      SELECT group_id AS "groupId", id, name AS "displayName"
      FROM (
        SELECT m.group_id, u.id, n.name,
          row_number() OVER (PARTITION BY m.group_id ORDER BY lower(n.name), u.id) AS place
        FROM user_group_members m
        JOIN users u ON u.id = m.user_id
        CROSS JOIN LATERAL (SELECT coalesce(nullif(u.display_name, ''), nullif(u.provider_display_name, ''), u.email) AS name) n
        WHERE m.group_id = ANY(${groupIds}::uuid[])
      ) ranked
      WHERE place <= ${MEMBERS_SHOWN}
      ORDER BY group_id, place`;
  }

  /** Changes of one group wait for each other, so two member lists never mix. */
  private async lockGroup(tx: Prisma.TransactionClient, id: string): Promise<void> {
    const locked = await tx.$executeRaw`SELECT 1 FROM user_groups WHERE id = ${id}::uuid FOR UPDATE`;
    if (locked === 0) throw groupNotFound();
  }

  private async assertUsersExist(tx: Prisma.TransactionClient, userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    const found = new Set((await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true } })).map((u) => u.id));
    const missing = userIds.filter((id) => !found.has(id));
    if (missing.length === 0) return;
    throw new UnprocessableEntityException({
      code: 'USERS_NOT_FOUND',
      message: 'Some of these users do not exist',
      details: { userIds: missing },
    });
  }

  private async addMembers(tx: Prisma.TransactionClient, groupId: string, userIds: string[], addedByUserId: string): Promise<void> {
    if (userIds.length === 0) return;
    await tx.userGroupMember.createMany({ data: userIds.map((userId) => ({ groupId, userId, addedByUserId })) });
  }

  /** The database decides whether a name is taken (`user_groups_name_lower_key`), so two requests at once cannot both have it. */
  private async withNameCheck<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      throw new ConflictException({ code: 'GROUP_NAME_TAKEN', message: 'Another group has this name' });
    }
  }

  private async audit(tx: Prisma.TransactionClient, actorUserId: string, action: string, groupId: string, meta: Prisma.InputJsonObject): Promise<void> {
    await tx.auditEvent.create({ data: { actorUserId, action, targetType: 'group', targetId: groupId, meta } });
  }
}
