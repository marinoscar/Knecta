/**
 * #676: the row cap of a table of a query over several sources is one
 * setting, `dataAgent.research.intermediateRowCap`, read by the discovery
 * service for every reader that passes no number of its own.
 */
import { DEFAULT_CROSS_SOURCE_ROW_CAP } from '../../semantic-models/sources/cross-source-relation';
import { DiscoveryService } from '../discovery.service';

jest.mock('../../common/utils/encryption.util', () => ({ decrypt: jest.fn(), getEncryptionKey: () => Buffer.alloc(32) }));

const serviceOf = (findUnique: jest.Mock) => new DiscoveryService({ systemSettings: { findUnique } } as any);

describe('DiscoveryService.crossSourceRowCap', () => {
  it('is the setting', async () => {
    const findUnique = jest.fn(async () => ({ value: { dataAgent: { research: { intermediateRowCap: 2500 } } } }));
    expect(await serviceOf(findUnique).crossSourceRowCap()).toBe(2500);
    expect(findUnique).toHaveBeenCalledWith({ where: { key: 'global' }, select: { value: true } });
  });

  it('is the default with no settings row, a setting out of range, or a database that cannot be read', async () => {
    expect(await serviceOf(jest.fn(async () => null)).crossSourceRowCap()).toBe(DEFAULT_CROSS_SOURCE_ROW_CAP);
    expect(await serviceOf(jest.fn(async () => ({ value: { dataAgent: { research: { intermediateRowCap: 5 } } } }))).crossSourceRowCap()).toBe(DEFAULT_CROSS_SOURCE_ROW_CAP);
    expect(await serviceOf(jest.fn(async () => { throw new Error('down'); })).crossSourceRowCap()).toBe(DEFAULT_CROSS_SOURCE_ROW_CAP);
  });

  it('is read once for a burst of statements', async () => {
    const findUnique = jest.fn(async () => ({ value: { dataAgent: { research: { intermediateRowCap: 300 } } } }));
    const service = serviceOf(findUnique);
    expect([await service.crossSourceRowCap(), await service.crossSourceRowCap(), await service.crossSourceRowCap()]).toEqual([300, 300, 300]);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('the default is the default of the setting', async () => {
    const { resolveDataAgentSettings } = await import('../../common/schemas/settings.schema');
    expect(resolveDataAgentSettings({}).research.intermediateRowCap).toBe(DEFAULT_CROSS_SOURCE_ROW_CAP);
  });
});
