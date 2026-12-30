/** SRV.1 (#1404): the copies of a graph in memory are current on every server. */
import { GroundingService } from './grounding.service';
import { JoinPathResolverService } from '../join-paths/join-path-resolver.service';

/** The graph and its version as two servers on one database and one Neo4j see them. */
function world() {
  const state = { version: 0 as number | null, dataset: 'inventory' };
  const prisma = {
    ontology: {
      findUnique: jest.fn(async () => (state.version === null ? null : { graphVersion: state.version })),
    },
  };
  let held: Promise<void> | null = null;
  const run = jest.fn(async () => {
    const dataset = state.dataset; // what the graph held when it was read
    await held;
    return { records: [{ get: (key: string) => (key === 'name' ? dataset : []) }] };
  });
  const neoGraph = { readTransaction: jest.fn(async (work: any) => work({ run })) };
  return {
    state,
    prisma,
    run,
    /** Loads started from now on do not end before the returned function is called. */
    hold() {
      let open!: () => void;
      held = new Promise<void>((resolve) => (open = resolve));
      return () => {
        held = null;
        open();
      };
    },
    /** As a server ends a build: the graph first, then the version. */
    rebuild(dataset: string) {
      state.dataset = dataset;
      state.version!++;
    },
    resolver: () => new JoinPathResolverService(neoGraph as any, prisma as any),
  };
}

describe('join topology across servers', () => {
  it('reads Neo4j once while the graph does not change, and again after another server changed it', async () => {
    const w = world();
    const b = w.resolver();
    expect((await b.getTopology('o')).datasets).toEqual(['inventory']);
    expect((await b.getTopology('o')).datasets).toEqual(['inventory']);
    expect(w.run).toHaveBeenCalledTimes(1);

    w.rebuild('stock');
    expect((await b.getTopology('o')).datasets).toEqual(['stock']);
    expect(w.run).toHaveBeenCalledTimes(2);
  });

  it('never keeps an old copy under the new version when a load overlaps the end of a rebuild', async () => {
    const w = world();
    const b = w.resolver();
    const release = w.hold();
    const overlapping = b.getTopology('o');
    await new Promise(setImmediate);
    w.rebuild('stock'); // ends while the load is still running
    release();
    expect((await overlapping).datasets).toEqual(['inventory']);

    expect((await b.getTopology('o')).datasets).toEqual(['stock']);
  });

  it('does not put a load at an older version over a newer copy', async () => {
    const w = world();
    const b = w.resolver();
    w.rebuild('stock');
    await b.getTopology('o');
    await b.getTopology('o', 0); // a caller that read the version before the rebuild
    await b.getTopology('o');
    expect(w.run).toHaveBeenCalledTimes(2);
  });

  it('keeps nothing for an ontology that is gone', async () => {
    const w = world();
    const b = w.resolver();
    await b.getTopology('o');
    w.state.version = null;
    w.state.dataset = 'left over';
    await b.getTopology('o');
    await b.getTopology('o');
    expect(w.run).toHaveBeenCalledTimes(3);
  });
});

describe('grounding catalog across servers', () => {
  const grounding = (w: ReturnType<typeof world>) => {
    const service = new GroundingService({} as any, {} as any, {} as any, w.resolver());
    const load = jest.fn(async () => ({ datasets: [{ name: w.state.dataset }] }));
    (service as any).loadCatalog = load;
    return { service, load };
  };
  const names = async (service: GroundingService) => (await service.getCatalog('o')).datasets.map((d) => d.name);

  it('loads once per graph version', async () => {
    const w = world();
    const { service, load } = grounding(w);
    expect(await names(service)).toEqual(['inventory']);
    expect(await names(service)).toEqual(['inventory']);
    expect(load).toHaveBeenCalledTimes(1);

    w.rebuild('stock');
    expect(await names(service)).toEqual(['stock']);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('never keeps an old catalog under the new version', async () => {
    const w = world();
    const { service, load } = grounding(w);
    let finish!: () => void;
    load.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ datasets: [{ name: 'inventory' }] }))));
    const overlapping = service.getCatalog('o');
    await new Promise(setImmediate);
    w.rebuild('stock');
    finish();
    await overlapping;

    expect(await names(service)).toEqual(['stock']);
  });
});
