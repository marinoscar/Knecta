/**
 * Who may do what with a connection, a semantic model, an ontology (ACC.3,
 * #1377; docs/specs/ACCESS-CONTROL.md) or a model of an LLM provider (#1392).
 * The only code that decides: a route, a list and a tool ask here, and only
 * `access/` reads `access_grants`.
 *
 * Nothing is kept between requests, so a removed grant works on the next one.
 */
import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isAdministrator, isSystemActor, type AccessActor, type PersonActor } from './access-actor';
import { ACCESS_ITEMS, itemNotFound, reaches, type AccessItemType, type AccessLevel, type OwnedItemType } from './access-items';

export const ACCESS_LEVEL_REQUIRED = 'ACCESS_LEVEL_REQUIRED';

/** `access` of an item in a list or detail. `shared` only for level `owner`. */
export interface ItemAccess {
  level: AccessLevel;
  /** The display name, never an email. Null when the owner was deleted: administrators manage the item. An LLM model never has one. */
  owner: { id: string; displayName: string | null } | null;
  shared?: 'private' | 'some' | 'everyone';
}

/** The filter of a list, by type of item. */
export interface AccessWhere {
  connection: Prisma.DataConnectionWhereInput;
  semantic_model: Prisma.SemanticModelWhereInput;
  ontology: Prisma.OntologyWhereInput;
  ai_model: Prisma.LlmModelWhereInput;
}

export interface AccessRow {
  id: string;
  level: AccessLevel | null;
  ownerId: string | null;
  ownerName: string | null;
  shared: 'private' | 'some' | 'everyone';
}

/** The client, or the one of a transaction. */
type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** The person whose ownership and grants count, or null for one who reaches everything. */
const limitedTo = (actor: AccessActor): PersonActor | null => {
  if (isSystemActor(actor) || isAdministrator(actor)) return null;
  // Prisma leaves `undefined` out of a filter: without an id it would match every item
  if (!actor.id) throw new Error('Access was asked for a person without an id');
  return actor;
};

/** The grants `ag` that reach a person: to everyone, to them, or to a group of theirs. */
const reachesPerson = (userId: string): Prisma.Sql => Prisma.sql`(
  ag.subject = 'everyone'
  OR ag.user_id = ${userId}::uuid
  OR ag.group_id IN (SELECT agm.group_id FROM user_group_members agm WHERE agm.user_id = ${userId}::uuid)
)`;

/** The grants `ag` of the row `item`, for a `FROM`. */
const grantsOf = (type: AccessItemType): Prisma.Sql =>
  Prisma.sql`access_grants ag WHERE ag.${Prisma.raw(ACCESS_ITEMS[type].grantColumn)} = item.id`;

/** Whom these grants reach, whoever asks. */
const sharedWith = (grantsOfItem: Prisma.Sql): Prisma.Sql => Prisma.sql`CASE
          WHEN EXISTS (SELECT 1 FROM ${grantsOfItem} AND ag.subject = 'everyone') THEN 'everyone'
          WHEN EXISTS (SELECT 1 FROM ${grantsOfItem}) THEN 'some'
          ELSE 'private'
        END`;

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** The level of a person on one item, or null: no access, or no such item, also for an administrator. One query. */
  async levelOf(actor: AccessActor, type: AccessItemType, id: string, db: Db = this.prisma): Promise<AccessLevel | null> {
    const [row] = await this.read(actor, type, [id], db);
    return row?.level ?? null;
  }

  /** The levels on the items of one page, by id. An item without access is left out. One query. */
  async levelsOf(actor: AccessActor, type: AccessItemType, ids: readonly string[]): Promise<Map<string, AccessLevel>> {
    const rows = await this.read(actor, type, ids);
    return new Map(rows.flatMap((row) => (row.level ? [[row.id, row.level] as const] : [])));
  }

  /**
   * Refuses unless the person has the level: 404, as for an unknown id, without
   * any access, and 403 `ACCESS_LEVEL_REQUIRED` with a lower one. Answers the
   * level they have. Inside a transaction, pass its client.
   */
  async assert(actor: AccessActor, type: AccessItemType, id: string, required: AccessLevel, db?: Db): Promise<AccessLevel> {
    const level = await this.levelOf(actor, type, id, db);
    if (!level) throw itemNotFound(type, id);
    if (!reaches(level, required)) {
      throw new ForbiddenException({
        code: ACCESS_LEVEL_REQUIRED,
        message: `This needs the access level "${required}"; yours is "${level}"`,
        details: { required, level },
      });
    }
    return level;
  }

  /**
   * The items a list may show. `{}` for an administrator, else one `AND`, so
   * that it never replaces the `OR` of a search. Combine it with `AND`:
   * `{ AND: [filters, access.where(user, 'ontology')] }`.
   */
  where<T extends AccessItemType>(actor: AccessActor, type: T): AccessWhere[T] {
    const person = limitedTo(actor);
    if (!person) return {};
    // The Prisma models of the items name these columns and relations alike
    const granted = {
      grants: {
        some: {
          OR: [{ subject: 'everyone' }, { userId: person.id }, { group: { members: { some: { userId: person.id } } } }],
        },
      },
    } satisfies AccessWhere[AccessItemType];
    const reachable = ACCESS_ITEMS[type].unowned
      ? ({ OR: [{ isDefault: true }, granted] } satisfies Prisma.LlmModelWhereInput)
      : ({ OR: [{ ownerUserId: person.id }, granted] } satisfies AccessWhere[OwnedItemType]);
    return { AND: [reachable] } as AccessWhere[T];
  }

  /**
   * `where` as an SQL condition, for a raw query. `alias` is the name the query
   * gives the table of the items: a constant of the code, never a value.
   */
  sqlWhere(actor: AccessActor, type: AccessItemType, alias: string): Prisma.Sql {
    // `ag` and `agm` are used inside: an item table of that name would be hidden by them
    if (!/^[a-z][a-z0-9_]*$/.test(alias) || alias === 'ag' || alias === 'agm') throw new Error(`Not usable as the alias of a table: ${alias}`);
    const person = limitedTo(actor);
    if (!person) return Prisma.sql`TRUE`;
    const item = Prisma.raw(alias);
    const { unowned } = ACCESS_ITEMS[type];
    const ungranted = unowned ? Prisma.sql`${item}.${Prisma.raw(unowned.openToAll)}` : Prisma.sql`${item}.owner_user_id = ${person.id}::uuid`;
    return Prisma.sql`(
      ${ungranted}
      OR EXISTS (SELECT 1 FROM access_grants ag WHERE ag.${Prisma.raw(ACCESS_ITEMS[type].grantColumn)} = ${item}.id AND ${reachesPerson(person.id)})
    )`;
  }

  /** `access` of the items of one page, by id. An item without access is left out. One query. */
  async describe(actor: AccessActor, type: AccessItemType, ids: readonly string[], db: Db = this.prisma): Promise<Map<string, ItemAccess>> {
    const rows = await this.read(actor, type, ids, db);
    return new Map(
      rows.flatMap(({ id, level, ownerId, ownerName, shared }) =>
        level
          ? [[id, { level, owner: ownerId ? { id: ownerId, displayName: ownerName } : null, ...(level === 'owner' && { shared }) }] as const]
          : [],
      ),
    );
  }

  /**
   * With whom models of LLM providers are shared, by id, from the grants alone.
   * For answers whose permission (`llm_providers:write`) already lets the caller
   * read the grants; nothing about a person is decided here. One query.
   */
  async sharedOf(type: 'ai_model', ids: readonly string[]): Promise<Map<string, AccessRow['shared']>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<Pick<AccessRow, 'id' | 'shared'>[]>`
      SELECT item.id, ${sharedWith(grantsOf(type))} AS shared
      FROM ${Prisma.raw(ACCESS_ITEMS[type].table)} item
      WHERE item.id = ANY(${[...ids]}::uuid[])`;
    return new Map(rows.map((row) => [row.id, row.shared]));
  }

  /** An item as the API answers it, with its `access`. */
  async withAccess<T extends { id: string }>(actor: AccessActor, type: AccessItemType, item: T): Promise<T & { access: ItemAccess }> {
    return (await this.addAccess(actor, type, [item]))[0];
  }

  /** The page of a list, with the `access` of each item. Adds one query to the list. */
  async withAccessPage<T extends { id: string }, P extends { items: T[] }>(
    actor: AccessActor,
    type: AccessItemType,
    page: P & { items: T[] },
  ): Promise<Omit<P, 'items'> & { items: (T & { access: ItemAccess })[] }> {
    return { ...page, items: await this.addAccess(actor, type, page.items) };
  }

  private async addAccess<T extends { id: string }>(actor: AccessActor, type: AccessItemType, items: readonly T[]): Promise<(T & { access: ItemAccess })[]> {
    const access = await this.describe(actor, type, items.map((item) => item.id));
    // Until ACC.4 to ACC.7 (#1378-#1381) put the check on the routes, an item can be
    // shown to a person without access: it has no `access` then. Afterwards that is
    // only an item deleted, or taken from the person, during the request.
    return items.map((item) => {
      const own = access.get(item.id);
      return (own ? { ...item, access: own } : { ...item }) as T & { access: ItemAccess };
    });
  }

  /** The one query behind every answer about a person but the two filters. No row for an unknown id. `protected` for the tests with a mocked database. */
  protected async read(actor: AccessActor, type: AccessItemType, ids: readonly string[], db: Db = this.prisma): Promise<AccessRow[]> {
    if (ids.length === 0) return [];
    const { unowned } = ACCESS_ITEMS[type];
    const table = Prisma.raw(ACCESS_ITEMS[type].table);
    const owner = unowned ? Prisma.sql`NULL::uuid` : Prisma.sql`item.owner_user_id`;
    const grantsOfItem = grantsOf(type);
    const person = limitedTo(actor);
    // `max` follows the order of the enum: use, edit
    const granted = person && Prisma.sql`(SELECT max(ag.level)::text FROM ${grantsOfItem} AND ${reachesPerson(person.id)})`;
    const level = !person
      ? Prisma.sql`'owner'`
      : unowned
        ? Prisma.sql`coalesce(${granted}, CASE WHEN item.${Prisma.raw(unowned.openToAll)} THEN 'use' END)`
        : Prisma.sql`CASE WHEN ${owner} = ${person.id}::uuid THEN 'owner' ELSE ${granted} END`;
    return db.$queryRaw<AccessRow[]>`
      SELECT
        item.id,
        ${level} AS level,
        owner.id AS "ownerId",
        coalesce(nullif(owner.display_name, ''), nullif(owner.provider_display_name, '')) AS "ownerName",
        ${sharedWith(grantsOfItem)} AS shared
      FROM ${table} item
      LEFT JOIN users owner ON owner.id = ${owner}
      WHERE item.id = ANY(${[...ids]}::uuid[])`;
  }
}
