import neo4j from 'neo4j-driver';
import { classifyDeletionError } from '../../deletion/deletion-error-code';
import { buildErrorCode } from '../build-error-code';
import { FENCE_WAIT_MS, GraphBusyTimeoutError, GraphFence } from '../graph-fence';
import { BuildClaimLostError } from '../ontology-build-recorder';

const ID = 'ont-1';
const graphError = (code: string) => new neo4j.Neo4jError('secreto', code as any, '', '');

/** Records what is sent; the behaviour of the locks is in `test/ontology-build-claims.pg.integration.spec.ts`. */
function setup() {
  const sent: string[] = [];
  const run = jest.fn(async (cypher: string, _params?: unknown) => {
    sent.push(cypher.trim().split(/[ \n]/).slice(0, 2).join(' '));
    return { records: [] as unknown[] };
  });
  const writeTransaction = jest.fn(async (work: any, _database?: string, _config?: { timeout: number }): Promise<any> => work({ run }));
  return { sent, run, writeTransaction, fence: new GraphFence({ writeTransaction } as any) };
}

describe('GraphFence (#772)', () => {
  it('asks for the claim while it holds the lock, then puts the token there, within a time limit', async () => {
    const t = setup();
    await t.fence.take(ID, 'mine', async () => void t.sent.push('prove'));
    expect(t.sent).toEqual(['CREATE CONSTRAINT', 'MERGE (f:OntologyBuildFence', 'prove', 'MATCH (f:OntologyBuildFence']);
    expect(t.run.mock.calls.at(-1)![1]).toEqual({ ontologyId: ID, token: 'mine' });
    expect(t.writeTransaction).toHaveBeenCalledTimes(2);
    expect(t.writeTransaction.mock.calls[1][2]).toEqual({ timeout: FENCE_WAIT_MS });
  });

  it('a claim that is lost is thrown inside the transaction, and the token is not written', async () => {
    const t = setup();
    const lost = new BuildClaimLostError();
    await expect(t.fence.take(ID, 'mine', async () => { throw lost; })).rejects.toBe(lost);
    expect(t.sent).toEqual(['CREATE CONSTRAINT', 'MERGE (f:OntologyBuildFence']);
  });

  it('creates the constraint once, and takes no fence without it', async () => {
    const t = setup();
    t.writeTransaction.mockRejectedValueOnce(graphError('ServiceUnavailable'));
    await expect(t.fence.take(ID, 'mine', async () => undefined)).rejects.toMatchObject({ code: 'ServiceUnavailable' });
    expect(t.sent).toEqual([]);
    await t.fence.take(ID, 'mine', async () => undefined);
    await t.fence.take(ID, 'mine', async () => undefined);
    expect(t.sent.filter((s) => s === 'CREATE CONSTRAINT')).toHaveLength(1);
  });

  it('check: refuses unless the locked fence has the token', async () => {
    const t = setup();
    await expect(t.fence.check({ run: t.run } as any, ID, 'mine')).rejects.toBeInstanceOf(BuildClaimLostError);
    // The write, and with it the lock, comes before the token is read
    expect(t.run.mock.calls[0][0]).toMatch(/SET f\.lockedAt[\s\S]*WHERE f\.token = \$token/);
    t.run.mockResolvedValueOnce({ records: [{}] });
    await expect(t.fence.check({ run: t.run } as any, ID, 'mine')).resolves.toBeUndefined();
  });

  it.each(['Neo.ClientError.Transaction.LockClientStopped', 'Neo.ClientError.Transaction.TransactionTimedOut', 'Neo.TransientError.Transaction.Terminated'])(
    'a wait that ends (%s) is a passing failure of a build and of a deletion',
    async (code) => {
      const t = setup();
      t.writeTransaction.mockRejectedValue(graphError(code));
      const error = await t.fence.remove(ID).catch((e) => e);
      expect(error).toBeInstanceOf(GraphBusyTimeoutError);
      expect(error.message).not.toContain('secreto');
      expect(buildErrorCode(error, 'load_graph')).toBe('timeout');
      expect(classifyDeletionError(error)).toMatchObject({ code: 'graph_unavailable', transient: true });
    },
  );

  it('another failure is thrown as it is', async () => {
    const t = setup();
    const down = graphError('ServiceUnavailable');
    t.writeTransaction.mockRejectedValue(down);
    await expect(t.fence.remove(ID)).rejects.toBe(down);
  });
});
