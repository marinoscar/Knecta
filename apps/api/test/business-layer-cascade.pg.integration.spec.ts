/**
 * BO.3 against a real PostgreSQL: the business layer tables cascade with the
 * ontology (and relationships and mappings with their concept), and the
 * unique keys and the verbalization check hold.
 *
 * Opt-in: runs only when BUSINESS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. Everything runs inside one transaction
 * that is rolled back, so the database is left as it was.
 *   BUSINESS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js business-layer-cascade.pg
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';

const database = process.env.BUSINESS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Business layer tables on PostgreSQL (integration)', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({
      host: process.env.POSTGRES_HOST || '127.0.0.1',
      port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
      database,
      user: process.env.POSTGRES_USER || 'postgres',
      password: process.env.POSTGRES_PASSWORD || undefined,
    });
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  beforeEach(async () => {
    await client.query('BEGIN');
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
  });

  const count = async (table: string, ontologyId: string): Promise<number> => {
    const r = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE ontology_id = $1`, [ontologyId]);
    return r.rows[0].n as number;
  };

  /** An ontology with a business model, two concepts, a relationship and a mapping. */
  async function seed(): Promise<{ ontologyId: string; wellId: string }> {
    const connectionId = randomUUID();
    const semanticModelId = randomUUID();
    const ontologyId = randomUUID();
    const wellId = randomUUID();
    const fieldId = randomUUID();
    await client.query(
      `INSERT INTO data_connections (id, name, db_type, host, port, updated_at) VALUES ($1, 'bo3-it', 'postgresql', 'localhost', 5432, now())`,
      [connectionId],
    );
    await client.query(
      `INSERT INTO semantic_models (id, name, connection_id, database_name, updated_at) VALUES ($1, 'bo3-it', $2, 'db', now())`,
      [semanticModelId, connectionId],
    );
    await client.query(`INSERT INTO ontologies (id, name, semantic_model_id, updated_at) VALUES ($1, 'bo3-it', $2, now())`, [
      ontologyId,
      semanticModelId,
    ]);
    await client.query(
      `INSERT INTO ontology_business_models (id, ontology_id, name, annotations, updated_at) VALUES ($1, $2, 'Upstream', '{"x-keep": 1}', now())`,
      [randomUUID(), ontologyId],
    );
    await client.query(
      `INSERT INTO ontology_concepts (id, ontology_id, name, type, domain, updated_at) VALUES
         ($1, $3, 'Well', 'entity', 'Wells', now()), ($2, $3, 'Field', 'entity', NULL, now())`,
      [wellId, fieldId, ontologyId],
    );
    await client.query(
      `INSERT INTO ontology_concept_relationships (id, concept_id, ontology_id, name, roles, multiplicity, verbalizes, updated_at)
       VALUES ($1, $2, $3, 'belongs_to', '[{"concept":"Field"}]', 'many_to_one', ARRAY['{Well} belongs to {Field}'], now())`,
      [randomUUID(), wellId, ontologyId],
    );
    await client.query(
      `INSERT INTO ontology_concept_mappings (id, ontology_id, concept_id, object_mappings, updated_at)
       VALUES ($1, $2, $3, '[{"expression":"well_master.uwi"}]', now())`,
      [randomUUID(), ontologyId, wellId],
    );
    return { ontologyId, wellId };
  }

  it('deletes every business row with the ontology', async () => {
    const { ontologyId } = await seed();
    expect(await count('ontology_business_models', ontologyId)).toBe(1);
    expect(await count('ontology_concepts', ontologyId)).toBe(2);
    expect(await count('ontology_concept_relationships', ontologyId)).toBe(1);
    expect(await count('ontology_concept_mappings', ontologyId)).toBe(1);

    await client.query('DELETE FROM ontologies WHERE id = $1', [ontologyId]);

    for (const table of ['ontology_business_models', 'ontology_concepts', 'ontology_concept_relationships', 'ontology_concept_mappings']) {
      expect(await count(table, ontologyId)).toBe(0);
    }
  });

  it('deletes relationships and the mapping with their concept', async () => {
    const { ontologyId, wellId } = await seed();
    await client.query('DELETE FROM ontology_concepts WHERE id = $1', [wellId]);
    expect(await count('ontology_concepts', ontologyId)).toBe(1);
    expect(await count('ontology_concept_relationships', ontologyId)).toBe(0);
    expect(await count('ontology_concept_mappings', ontologyId)).toBe(0);
  });

  it('enforces unique concept names per ontology', async () => {
    const { ontologyId } = await seed();
    await expect(
      client.query(`INSERT INTO ontology_concepts (id, ontology_id, name, type, updated_at) VALUES ($1, $2, 'Well', 'value', now())`, [
        randomUUID(),
        ontologyId,
      ]),
    ).rejects.toThrow(/ontology_concepts_ontology_id_name_key/);
  });

  it('enforces one mapping per concept', async () => {
    const { ontologyId, wellId } = await seed();
    await expect(
      client.query(`INSERT INTO ontology_concept_mappings (id, ontology_id, concept_id, updated_at) VALUES ($1, $2, $3, now())`, [
        randomUUID(),
        ontologyId,
        wellId,
      ]),
    ).rejects.toThrow(/ontology_concept_mappings_concept_id_key/);
  });

  it('requires at least one verbalization', async () => {
    const { ontologyId, wellId } = await seed();
    await expect(
      client.query(
        `INSERT INTO ontology_concept_relationships (id, concept_id, ontology_id, name, verbalizes, updated_at)
         VALUES ($1, $2, $3, 'offshore', ARRAY[]::text[], now())`,
        [randomUUID(), wellId, ontologyId],
      ),
    ).rejects.toThrow(/ontology_concept_relationships_verbalizes_check/);
  });
});
