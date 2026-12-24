/**
 * SMC.7 (#642) against a real PostgreSQL: the parts of a generation context as
 * rows (order, the unique position, the version guard under concurrent writes,
 * the foreign keys), a context over 500,000 characters read back identical,
 * and the backfill statement of the migration.
 *
 * Opt-in: runs with ELEMENT_AUTHORING_IT=1 (the spec creates, migrates and
 * drops a database of its own; the user needs CREATEDB) or with
 * CONTEXT_IT_DATABASE=<an already migrated database>, which it only adds its
 * own rows to and removes them. The connection comes from the AUTH_E2E_PG_*
 * variables.
 *
 *   ELEMENT_AUTHORING_IT=1 npx jest --config ./test/jest.config.js semantic-model-context.pg -w 1
 */
import { randomUUID } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { createFreshDatabase, dropDatabase, migrateDatabase, pgSettings } from './helpers/doctor-pg.helper';
import { GenerationContextService } from '../src/semantic-models/context/generation-context.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const PROVIDED = process.env.CONTEXT_IT_DATABASE;
const describeIf = PROVIDED || process.env.ELEMENT_AUTHORING_IT === '1' ? describe : describe.skip;
const DATABASE = PROVIDED || 'knecta_context_it';
const MIGRATIONS = resolve(__dirname, '../prisma/migrations');

/** The backfill INSERT as the migration ships it. */
function backfillStatement(): string {
  const folder = readdirSync(MIGRATIONS).find((name) => name.includes('context_parts'))!;
  const sql = readFileSync(join(MIGRATIONS, folder, 'migration.sql'), 'utf8');
  return sql.match(/INSERT INTO "semantic_model_context_parts"[\s\S]*?;/)![0];
}

describeIf('Generation context parts on PostgreSQL (SMC.7)', () => {
  let prisma: PrismaClient;
  let service: GenerationContextService;
  const users: string[] = [];
  const models: string[] = [];
  let connectionId: string;
  let author: string;

  /** Over 500,000 characters of one, two and four byte characters, with spaces and line breaks at both ends. */
  const LONG = `  \n\tInicio año ${'é🚀x\r\n## Task\n'.repeat(60_000)}fin \n  `;

  const newUser = async () => {
    const user = await prisma.user.create({ data: { email: `ctx-${randomUUID()}@example.com`, displayName: 'Ana' } });
    users.push(user.id);
    return user.id;
  };
  const newModel = async (data: Record<string, unknown> = {}) => {
    const model = await prisma.semanticModel.create({ data: { name: 'ctx-it', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, ...data } });
    models.push(model.id);
    return model.id;
  };
  const version = async (id: string) => (await prisma.semanticModel.findUniqueOrThrow({ where: { id } })).modelVersion;
  const rows = (semanticModelId: string) => prisma.semanticModelContextPart.findMany({ where: { semanticModelId }, orderBy: { position: 'asc' } });
  const content = (parts: Array<{ kind: string; title: string; text: string }>) => parts.map(({ kind, title, text }) => ({ kind, title, text }));

  beforeAll(async () => {
    if (!PROVIDED) {
      await createFreshDatabase(DATABASE);
      migrateDatabase(DATABASE);
    }
    prisma = new PrismaClient({
      datasourceUrl: `postgresql://${pgSettings.user}:${pgSettings.password}@${pgSettings.host}:${pgSettings.port}/${DATABASE}`,
    });
    await prisma.$connect();
    service = new GenerationContextService(prisma as unknown as PrismaService);
    author = await newUser();
    connectionId = (await prisma.dataConnection.create({ data: { name: `ctx-it-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  }, 180_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.auditEvent.deleteMany({ where: { targetId: { in: models } } });
      await prisma.semanticModel.deleteMany({ where: { id: { in: models } } });
      await prisma.dataConnection.deleteMany({ where: { id: connectionId } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      await prisma.$disconnect();
    }
    if (!PROVIDED) await dropDatabase(DATABASE);
  }, 60_000);

  it('reads a context over 500,000 characters back identical', async () => {
    expect(LONG.length).toBeGreaterThan(500_000);
    const id = await newModel();
    await service.put(id, { context: LONG }, 1, author);
    const out = await service.get(id);
    expect(out.context === LONG).toBe(true);
    expect(out.parts).toHaveLength(1);
    expect(out.parts[0].text === LONG).toBe(true);
    expect(out.length).toBe(LONG.length);
    expect((await prisma.semanticModel.findUniqueOrThrow({ where: { id } })).generationContext === LONG).toBe(true);
    const audit = await prisma.auditEvent.findMany({ where: { targetId: id } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('Inicio');
  });

  it('reorders in one write without colliding on the position, and keeps who added a kept part', async () => {
    const id = await newModel();
    const parts = ['one', 'two', 'three'].map((text) => ({ kind: 'file' as const, title: `${text}.md`, text: ` ${text} ` }));
    const first = await service.put(id, { parts }, 1, author);
    const other = await newUser();
    const reversed = [...first.parts].reverse().map((p) => ({ id: p.id, kind: p.kind, title: p.title, text: p.text }));
    const second = await service.put(id, { parts: reversed }, 2, other);
    expect(second.parts.map((p) => [p.id, p.text, p.addedBy?.id])).toEqual([...first.parts].reverse().map((p) => [p.id, p.text, author]));
    expect((await rows(id)).map((r) => r.position)).toEqual([0, 1, 2]);
    expect(await version(id)).toBe(3);
  });

  it('of two writes on the same version one is 409 and leaves nothing behind', async () => {
    const id = await newModel();
    await service.put(id, { context: 'before' }, 1, author);
    const results = await Promise.allSettled([
      service.put(id, { context: 'first writer' }, 2, author),
      service.put(id, { context: 'second writer' }, 2, author),
    ]);
    const won = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect([won.length, lost.length]).toEqual([1, 1]);
    expect((lost[0].reason as HttpException).getStatus()).toBe(409);
    expect(await version(id)).toBe(3);
    expect(content(await rows(id))).toEqual([{ kind: 'text', title: '', text: won[0].value.context }]);
    expect(await prisma.auditEvent.count({ where: { targetId: id } })).toBe(2);
  });

  it('a deleted user leaves the part with no author, and a deleted model takes its parts', async () => {
    const id = await newModel();
    const gone = await newUser();
    await service.put(id, { context: 'kept' }, 1, gone);
    await prisma.user.delete({ where: { id: gone } });
    expect((await service.get(id)).parts).toEqual([expect.objectContaining({ text: 'kept', addedBy: null })]);
    await prisma.semanticModel.delete({ where: { id } });
    expect(await rows(id)).toEqual([]);
  });

  it('the migration backfill copies a stored context byte for byte, with its author and time', async () => {
    const editor = await newUser();
    const edited = new Date('2026-01-02T03:04:05.000Z');
    const withEditor = await newModel({
      generationContext: LONG,
      generationContextCreatedById: author,
      generationContextUpdatedById: editor,
      generationContextUpdatedAt: edited,
    });
    const creatorOnly = await newModel({ generationContext: '   ', generationContextCreatedById: author });
    const empty = await newModel({ generationContext: '' });
    const none = await newModel();

    const ids = [withEditor, creatorOnly, empty, none];
    let copied: any[] = [];
    const undo = new Error('undo');
    // Rolled back: the backfill runs over every model of the database
    await expect(
      prisma.$transaction(
        async (tx) => {
          await tx.semanticModelContextPart.deleteMany();
          await tx.$executeRawUnsafe(backfillStatement());
          copied = await tx.semanticModelContextPart.findMany({ where: { semanticModelId: { in: ids } } });
          throw undo;
        },
        { timeout: 60_000 },
      ),
    ).rejects.toBe(undo);

    const of = (id: string) => copied.filter((p) => p.semanticModelId === id);
    const createdAt = (await prisma.semanticModel.findUniqueOrThrow({ where: { id: creatorOnly } })).createdAt;
    expect(of(withEditor)).toHaveLength(1);
    expect(of(withEditor)[0]).toMatchObject({ kind: 'text', title: '', position: 0, addedById: editor, addedAt: edited });
    expect(Buffer.from(of(withEditor)[0].text).equals(Buffer.from(LONG))).toBe(true);
    expect(of(creatorOnly)).toEqual([expect.objectContaining({ text: '   ', addedById: author, addedAt: createdAt })]);
    expect(of(empty)).toEqual([]);
    expect(of(none)).toEqual([]);
  });
});
