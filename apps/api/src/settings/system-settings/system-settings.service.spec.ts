import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { SystemSettingsService, USE_SIGN_IN_METHOD_ROUTE } from './system-settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../../../test/mocks/prisma.mock';
import {
  DEFAULT_SYSTEM_SETTINGS,
  SystemSettingsValue,
} from '../../common/types/settings.types';
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS } from '../../common/schemas/settings.schema';
import { patchSystemSettingsSchema, updateSystemSettingsSchema } from '../dto/update-system-settings.dto';

describe('SystemSettingsService', () => {
  let service: SystemSettingsService;
  let mockPrisma: MockPrismaService;

  const mockUserId = 'user-123';
  const mockUser = {
    id: mockUserId,
    email: 'admin@example.com',
  };

  const mockSystemSettings = {
    id: 'settings-1',
    key: 'global',
    value: DEFAULT_SYSTEM_SETTINGS as any,
    version: 1,
    updatedAt: new Date(),
    updatedByUserId: mockUserId,
    updatedByUser: mockUser,
  };

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SystemSettingsService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<SystemSettingsService>(SystemSettingsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getSettings', () => {
    it('should return current system settings with version', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(
        mockSystemSettings as any,
      );

      const result = await service.getSettings();

      expect(result).toMatchObject({
        ui: DEFAULT_SYSTEM_SETTINGS.ui,
        features: DEFAULT_SYSTEM_SETTINGS.features,
        version: 1,
      });
      expect(result.updatedAt).toBeDefined();
      expect(result.updatedBy).toEqual(mockUser);
      expect(mockPrisma.systemSettings.findUnique).toHaveBeenCalledWith({
        where: { key: 'global' },
        include: {
          updatedByUser: {
            select: { id: true, email: true },
          },
        },
      });
    });

    it('should create and return default settings when none exist', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(null);
      mockPrisma.systemSettings.create.mockResolvedValue({
        ...mockSystemSettings,
        updatedByUserId: null,
        updatedByUser: null,
      } as any);

      const result = await service.getSettings();

      expect(result).toMatchObject({
        ui: DEFAULT_SYSTEM_SETTINGS.ui,
        features: DEFAULT_SYSTEM_SETTINGS.features,
        version: 1,
      });
      expect(mockPrisma.systemSettings.create).toHaveBeenCalledWith({
        data: {
          key: 'global',
          value: DEFAULT_SYSTEM_SETTINGS as any,
        },
        include: {
          updatedByUser: {
            select: { id: true, email: true },
          },
        },
      });
    });
  });

  describe('replaceSettings (PUT)', () => {
    it('should replace entire settings', async () => {
      const newSettings: SystemSettingsValue = {
        ui: { allowUserThemeOverride: false },
        features: { newFeature: true },
      };

      mockPrisma.systemSettings.upsert.mockResolvedValue({
        ...mockSystemSettings,
        value: newSettings as any,
        version: 2,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.replaceSettings(newSettings, mockUserId);

      expect(result).toMatchObject({
        ui: newSettings.ui,
        features: newSettings.features,
        version: 2,
      });
      expect(mockPrisma.systemSettings.upsert).toHaveBeenCalledWith({
        where: { key: 'global' },
        update: {
          value: newSettings as any,
          updatedByUserId: mockUserId,
          version: { increment: 1 },
        },
        create: {
          key: 'global',
          value: newSettings as any,
          updatedByUserId: mockUserId,
        },
        include: {
          updatedByUser: {
            select: { id: true, email: true },
          },
        },
      });
    });

    it('should increment version on update', async () => {
      const newSettings: SystemSettingsValue = {
        ui: { allowUserThemeOverride: true },
        features: {},
      };

      mockPrisma.systemSettings.upsert.mockResolvedValue({
        ...mockSystemSettings,
        value: newSettings as any,
        version: 5,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.replaceSettings(newSettings, mockUserId);

      expect(result.version).toBe(5);
      expect(mockPrisma.systemSettings.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            version: { increment: 1 },
          }),
        }),
      );
    });

    it('should create audit event on replace', async () => {
      const newSettings: SystemSettingsValue = {
        ui: { allowUserThemeOverride: false },
        features: {},
      };

      mockPrisma.systemSettings.upsert.mockResolvedValue({
        ...mockSystemSettings,
        value: newSettings as any,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.replaceSettings(newSettings, mockUserId);

      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: {
          actorUserId: mockUserId,
          action: 'system_settings:replace',
          targetType: 'system_settings',
          targetId: mockSystemSettings.id,
          meta: {
            newValue: newSettings,
          } as any,
        },
      });
    });
  });

  describe('patchSettings (PATCH)', () => {
    beforeEach(() => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(
        mockSystemSettings as any,
      );
    });

    it('should merge partial settings with existing settings', async () => {
      const partialUpdate = {
        ui: { allowUserThemeOverride: false },
      };

      mockPrisma.systemSettings.update.mockResolvedValue({
        ...mockSystemSettings,
        value: {
          ui: { allowUserThemeOverride: false },
          features: DEFAULT_SYSTEM_SETTINGS.features,
        } as any,
        version: 2,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.patchSettings(partialUpdate, mockUserId);

      expect(result.ui.allowUserThemeOverride).toBe(false);
      expect(result.features).toEqual(DEFAULT_SYSTEM_SETTINGS.features);
    });

    it('should merge a partial dataAgent.grounding block over the resolved defaults', async () => {
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.patchSettings({ dataAgent: { grounding: { maxDatasets: 20 } } } as any, mockUserId);

      const written = (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;
      expect(written.dataAgent.grounding).toEqual({ maxDatasets: 20, schemaTokenBudget: 30000 });
      expect(result.dataAgent.grounding).toEqual({ maxDatasets: 20, schemaTokenBudget: 30000 });
      // The conversation, value index and verified queries blocks keep their defaults
      expect(result.dataAgent.conversation).toEqual({ contextBudgetTokens: 6000, historyMessages: 10 });
      expect(result.dataAgent.valueIndex).toMatchObject({ enabled: true, maxValuesPerField: 1000, maxFieldsPerOntology: 200 });
      expect(result.dataAgent.verifiedQueries).toEqual({ threshold: 0.75, maxExamples: 3 });
      expect(mockPrisma.ontologyFieldValue.deleteMany).not.toHaveBeenCalled();
    });

    it('should keep dataAgent.diagnostics when a patch changes another block, and change it on its own (DIAG.3, #517)', async () => {
      const stored = {
        ...mockSystemSettings,
        value: { ...DEFAULT_SYSTEM_SETTINGS, dataAgent: { diagnostics: { enabled: false } } } as any,
      };
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...stored,
        value: data.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      const written = (n: number) => (mockPrisma.systemSettings.update.mock.calls[n][0] as any).data.value.dataAgent;

      // Another block: the switch-off stays
      const other = await service.patchSettings({ dataAgent: { grounding: { maxDatasets: 20 } } } as any, mockUserId);
      expect(written(0).diagnostics).toEqual({ enabled: false, retentionDays: 90 });
      expect(other.dataAgent.diagnostics).toEqual({ enabled: false, retentionDays: 90 });

      // An empty diagnostics block changes nothing
      await service.patchSettings({ dataAgent: { diagnostics: {} } } as any, mockUserId);
      expect(written(1).diagnostics).toEqual({ enabled: false, retentionDays: 90 });

      // The block on its own: the other blocks keep their values
      const on = await service.patchSettings({ dataAgent: { diagnostics: { enabled: true } } } as any, mockUserId);
      expect(written(2).diagnostics).toEqual({ enabled: true, retentionDays: 90 });
      expect(on.dataAgent.diagnostics).toEqual({ enabled: true, retentionDays: 90 });
      expect(on.dataAgent.grounding).toEqual({ maxDatasets: 12, schemaTokenBudget: 30000 });

      // DIAG.5 (#519): the retention period alone keeps the switch
      await service.patchSettings({ dataAgent: { diagnostics: { retentionDays: 0 } } } as any, mockUserId);
      expect(written(3).diagnostics).toEqual({ enabled: false, retentionDays: 0 });
    });

    it('switches feedback on its own, and audits the changed keys with the switches and the number only (ANS.4, #975)', async () => {
      const stored = { ...mockSystemSettings, value: { ...DEFAULT_SYSTEM_SETTINGS, dataAgent: { feedback: { enabled: false } } } as any };
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({ ...stored, value: data.value, version: 2 }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      // Another block: the switch-off stays
      const other = await service.patchSettings({ dataAgent: { grounding: { maxDatasets: 20 } } } as any, mockUserId);
      expect(other.dataAgent.feedback).toEqual({ enabled: false });

      const patch = { dataAgent: { diagnostics: { enabled: false, retentionDays: 180 }, feedback: { enabled: true } } };
      const out = await service.patchSettings(patch as any, mockUserId);
      expect(out.dataAgent).toMatchObject(patch.dataAgent);
      const { action, meta } = (mockPrisma.auditEvent.create.mock.calls[1][0] as any).data;
      expect(action).toBe('system_settings:patch');
      expect(meta.changes).toEqual(patch);
      expect(meta.resultingValue.dataAgent).toMatchObject(patch.dataAgent);
    });

    it('audits a change of the partial answer mode with what it was and what it is (#1233)', async () => {
      let value: any = { ...DEFAULT_SYSTEM_SETTINGS };
      mockPrisma.systemSettings.findUnique.mockImplementation((async () => ({ ...mockSystemSettings, value })) as any);
      const write = async (next: any) => ({ ...mockSystemSettings, value: (value = next), version: 2 });
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => write(data.value));
      (mockPrisma.systemSettings.upsert as jest.Mock).mockImplementation(async ({ update }: any) => write(update.value));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      const lastMeta = () => (mockPrisma.auditEvent.create.mock.calls.at(-1)![0] as any).data.meta;
      const mode = (m: string) => ({ dataAgent: { guards: { partialAnswer: { mode: m } } } }) as any;

      const on = await service.patchSettings(mode('on'), mockUserId);
      expect(on.dataAgent.guards.partialAnswer).toEqual({ mode: 'on' });
      expect(lastMeta().partialAnswerMode).toEqual({ from: 'observe', to: 'on' });

      await service.patchSettings({ dataAgent: { guards: { periodCoverage: { enabled: false } } } } as any, mockUserId);
      expect(value.dataAgent.guards.partialAnswer).toEqual({ mode: 'on' });
      expect(lastMeta()).not.toHaveProperty('partialAnswerMode');

      // A replace without the block gives the default back
      await service.replaceSettings({ ui: value.ui, security: value.security, features: value.features } as any, mockUserId);
      expect(lastMeta().partialAnswerMode).toEqual({ from: 'on', to: 'observe' });
    });

    it('changes one access switch at a time, keeps the other also on a replace, and audits from and to (ACC.8, #1382)', async () => {
      let value: any = { ...DEFAULT_SYSTEM_SETTINGS };
      mockPrisma.systemSettings.findUnique.mockImplementation((async () => ({ ...mockSystemSettings, value })) as any);
      const write = async (next: any) => ({ ...mockSystemSettings, value: (value = next), version: 2 });
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => write(data.value));
      (mockPrisma.systemSettings.upsert as jest.Mock).mockImplementation(async ({ update }: any) => write(update.value));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      const lastMeta = () => (mockPrisma.auditEvent.create.mock.calls.at(-1)![0] as any).data.meta;
      const rest = { ui: value.ui, features: value.features };
      const both = (enabled: boolean, contributorsCreateConnections: boolean) => ({ publicChatLinks: { enabled }, contributorsCreateConnections });

      expect((await service.getSettings()).access).toEqual(both(false, false));
      expect(await service.getAccessSettings()).toEqual(both(false, false));

      const links = await service.patchSettings({ access: { publicChatLinks: { enabled: true } } }, mockUserId);
      expect(links.access).toEqual(both(true, false));
      expect(lastMeta().publicChatLinks).toEqual({ from: false, to: true });
      expect(lastMeta()).not.toHaveProperty('contributorsCreateConnections');

      const connections = await service.patchSettings({ access: { contributorsCreateConnections: true } }, mockUserId);
      expect(connections.access).toEqual(both(true, true));
      expect(lastMeta().contributorsCreateConnections).toEqual({ from: false, to: true });
      expect(lastMeta()).not.toHaveProperty('publicChatLinks');
      expect(await service.getAccessSettings()).toEqual(both(true, true));

      // A replace without the block, or without one switch, keeps what is stored
      for (const access of [undefined, {}, { publicChatLinks: {} }]) {
        expect((await service.replaceSettings({ ...rest, access }, mockUserId)).access).toEqual(both(true, true));
        expect(lastMeta()).not.toHaveProperty('publicChatLinks');
        expect(lastMeta()).not.toHaveProperty('contributorsCreateConnections');
      }
      expect((await service.replaceSettings({ ...rest, access: { publicChatLinks: { enabled: false } } }, mockUserId)).access).toEqual(both(false, true));
      expect(lastMeta().publicChatLinks).toEqual({ from: true, to: false });

      // A patch of another block changes neither
      expect((await service.patchSettings({ features: { webSearchEnabled: true } }, mockUserId)).access).toEqual(both(false, true));

      value = { ...value, access: { publicChatLinks: 'yes', contributorsCreateConnections: true } };
      expect(await service.getAccessSettings()).toEqual(both(false, false));
    });

    it.each([
      ['openaiResponsesApi', true, 'azureOpenaiResponsesApi'],
      ['azureOpenaiResponsesApi', false, 'openaiResponsesApi'],
    ] as const)('the switch %s is %s by default, is changed alone, kept on a replace and audited with from and to (#1562, #1563)', async (key, byDefault, other) => {
      const changed = !byDefault;
      // The two defaults differ, so that of the other one is `changed`
      let value: any = { ...DEFAULT_SYSTEM_SETTINGS };
      mockPrisma.systemSettings.findUnique.mockImplementation((async () => ({ ...mockSystemSettings, value })) as any);
      const write = async (next: any) => ({ ...mockSystemSettings, value: (value = next), version: 2 });
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => write(data.value));
      (mockPrisma.systemSettings.upsert as jest.Mock).mockImplementation(async ({ update }: any) => write(update.value));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      const lastMeta = () => (mockPrisma.auditEvent.create.mock.calls.at(-1)![0] as any).data.meta;
      const api = (enabled: boolean) => ({ [key]: { enabled }, [other]: { enabled: changed } });
      const rest = { ui: value.ui, features: value.features };

      expect((await service.getSettings()).llm).toEqual(api(byDefault));
      expect(await service.getLlmSettings()).toEqual(api(byDefault));

      // Nothing stored and nothing sent: a replace writes no block
      expect((await service.replaceSettings(rest, mockUserId)).llm).toEqual(api(byDefault));
      expect(value).not.toHaveProperty('llm');
      expect(lastMeta()).not.toHaveProperty(key);

      // Saying what is already so is no change
      await service.patchSettings({ llm: api(byDefault) }, mockUserId);
      expect(lastMeta()).not.toHaveProperty(key);

      expect((await service.patchSettings({ llm: { [key]: { enabled: changed } } }, mockUserId)).llm).toEqual(api(changed));
      expect(value.llm).toEqual(api(changed));
      expect(lastMeta()[key]).toEqual({ from: byDefault, to: changed });
      expect(lastMeta()).not.toHaveProperty(other);
      expect(await service.getLlmSettings()).toEqual(api(changed));

      // An empty block or a patch of another block keeps it
      for (const llm of [{}, { [key]: {} }, { [other]: { enabled: changed } }]) {
        expect((await service.patchSettings({ llm }, mockUserId)).llm).toEqual(api(changed));
        expect(lastMeta()).not.toHaveProperty(key);
      }
      expect((await service.patchSettings({ features: { webSearchEnabled: true } }, mockUserId)).llm).toEqual(api(changed));

      // A replace without the block keeps the change
      for (const llm of [undefined, {}, { [key]: {} }, { [other]: { enabled: changed } }]) {
        expect((await service.replaceSettings({ ...rest, llm }, mockUserId)).llm).toEqual(api(changed));
        expect(value.llm).toEqual(api(changed));
        expect(lastMeta()).not.toHaveProperty(key);
      }

      expect((await service.replaceSettings({ ...rest, llm: api(byDefault) }, mockUserId)).llm).toEqual(api(byDefault));
      expect(lastMeta()[key]).toEqual({ from: changed, to: byDefault });
    });

    it.each([
      ['is not an object', 'off'],
      ['has a switch that is no boolean', { openaiResponsesApi: { enabled: 'no' } }],
      ['has an Azure OpenAI switch that is no boolean', { azureOpenaiResponsesApi: { enabled: 'no' } }],
      ['is empty', {}],
      ['has no Azure OpenAI switch', { openaiResponsesApi: { enabled: true } }],
      ['has an Azure OpenAI switch without a state', { azureOpenaiResponsesApi: {} }],
    ])('a stored llm block that %s reads as the default: OpenAI on, Azure OpenAI off (#1562, #1563)', async (_name, llm) => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue({ ...mockSystemSettings, value: { ...DEFAULT_SYSTEM_SETTINGS, llm } } as any);
      expect(await service.getLlmSettings()).toEqual({ openaiResponsesApi: { enabled: true }, azureOpenaiResponsesApi: { enabled: false } });
      expect((await service.getSettings()).llm).toEqual({ openaiResponsesApi: { enabled: true }, azureOpenaiResponsesApi: { enabled: false } });
    });

    it('the request bodies take the llm block and refuse a switch that is no boolean (#1562)', () => {
      const off = { llm: { openaiResponsesApi: { enabled: false }, azureOpenaiResponsesApi: { enabled: false } } };
      expect(patchSystemSettingsSchema.parse(off)).toEqual(off);
      expect(updateSystemSettingsSchema.parse({ ui: { allowUserThemeOverride: true }, features: {}, ...off }).llm).toEqual(off.llm);
      for (const key of Object.keys(off.llm)) {
        expect(patchSystemSettingsSchema.safeParse({ llm: { [key]: { enabled: 'false' } } }).success).toBe(false);
      }
    });

    it('a patch of dataAgent.llm.maxOutputTokens keeps callTimeoutSeconds (DA6.1)', async () => {
      const stored = { ...mockSystemSettings, value: { ...DEFAULT_SYSTEM_SETTINGS, dataAgent: { llm: { callTimeoutSeconds: 60 } } } as any };
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({ ...stored, value: data.value, version: 2 }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      const out = await service.patchSettings({ dataAgent: { llm: { maxOutputTokens: 8000 } } } as any, mockUserId);
      expect(out.dataAgent.llm).toEqual({ callTimeoutSeconds: 60, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 8000 });
    });

    it('should return the retention period as stored, not resolved (DIAG.5, #519)', async () => {
      const stored = (dataAgent: unknown) =>
        mockPrisma.systemSettings.findUnique.mockResolvedValue({
          ...mockSystemSettings,
          value: { ...DEFAULT_SYSTEM_SETTINGS, dataAgent } as any,
        } as any);

      // An invalid sibling key: getSettings() would answer 90, the stored 0 must win
      stored({ diagnostics: { retentionDays: 0 }, grounding: { maxDatasets: 0 } });
      await expect(service.getStoredRetentionDays()).resolves.toBe(0);
      stored({ diagnostics: { retentionDays: 3 } });
      await expect(service.getStoredRetentionDays()).resolves.toBe(3);
      stored(undefined);
      await expect(service.getStoredRetentionDays()).resolves.toBeUndefined();
      mockPrisma.systemSettings.findUnique.mockResolvedValue(null);
      await expect(service.getStoredRetentionDays()).resolves.toBeUndefined();
      expect(mockPrisma.systemSettings.create).not.toHaveBeenCalled();
    });

    it('should patch and return the trace retention of semantic models (#741)', async () => {
      const stored = (semanticModel: unknown) =>
        mockPrisma.systemSettings.findUnique.mockResolvedValue({
          ...mockSystemSettings,
          value: { ...DEFAULT_SYSTEM_SETTINGS, semanticModel } as any,
        } as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      stored({ domains: { enabled: false, max: 5 } });
      const result = await service.patchSettings({ semanticModel: { traces: { retentionDays: 0 } } } as any, mockUserId);
      expect(result.semanticModel).toMatchObject({ traces: { retentionDays: 0 }, domains: { enabled: false, max: 5 } });

      // Stored as it is, not resolved: an invalid sibling must not turn 0 into 90
      stored({ traces: { retentionDays: 0 }, domains: { max: 999 } });
      await expect(service.getStoredSemanticModelTraceRetentionDays()).resolves.toBe(0);
      stored(undefined);
      await expect(service.getStoredSemanticModelTraceRetentionDays()).resolves.toBeUndefined();
    });

    it('should return the AI usage retention as stored, not resolved (#994)', async () => {
      const stored = (value: object) => mockPrisma.systemSettings.findUnique.mockResolvedValue({ ...mockSystemSettings, value } as any);

      stored({ ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { retentionDays: 0, warnAtPercent: 1 } });
      await expect(service.getStoredAiUsageRetentionDays()).resolves.toBe(0);
      stored({ ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { retentionDays: 3 } });
      await expect(service.getStoredAiUsageRetentionDays()).resolves.toBe(3);
      stored({ ...DEFAULT_SYSTEM_SETTINGS, aiUsage: undefined });
      await expect(service.getStoredAiUsageRetentionDays()).resolves.toBeUndefined();
      mockPrisma.systemSettings.findUnique.mockResolvedValue(null);
      await expect(service.getStoredAiUsageRetentionDays()).resolves.toBeUndefined();
    });

    it('should patch one change history key and keep the other, and give the retention as stored (#1171)', async () => {
      const stored = (changeHistory: unknown) =>
        mockPrisma.systemSettings.findUnique.mockResolvedValue({ ...mockSystemSettings, value: { ...DEFAULT_SYSTEM_SETTINGS, changeHistory } } as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({ ...mockSystemSettings, value: data.value }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      stored(undefined);
      expect((await service.getSettings()).changeHistory).toEqual({ retentionDays: 365, fullCopyEvery: 25 });
      await expect(service.getStoredHistoryRetentionDays()).resolves.toBeUndefined();

      stored({ retentionDays: 0, fullCopyEvery: 25 });
      const result = await service.patchSettings({ changeHistory: { fullCopyEvery: 50 } } as any, mockUserId);
      expect(result.changeHistory).toEqual({ retentionDays: 0, fullCopyEvery: 50 });
      expect((await service.patchSettings({ ui: {} } as any, mockUserId)).changeHistory).toEqual({ retentionDays: 0, fullCopyEvery: 25 });

      // Stored as it is, not resolved: an invalid sibling must not turn 0 into 365
      stored({ retentionDays: 0, fullCopyEvery: 1 });
      await expect(service.getStoredHistoryRetentionDays()).resolves.toBe(0);
    });

    it('should accept a patch holding the removed businessOntology key and not store it (#538)', async () => {
      // A row saved before #538 still holds the key
      mockPrisma.systemSettings.findUnique.mockResolvedValue({
        ...mockSystemSettings,
        value: { ...(mockSystemSettings.value as any), dataAgent: { businessOntology: { enabled: false } } },
      } as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.patchSettings(
        { dataAgent: { businessOntology: { enabled: true }, grounding: { maxDatasets: 20 } } } as any,
        mockUserId,
      );

      const written = (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;
      expect(written.dataAgent).not.toHaveProperty('businessOntology');
      expect(written.dataAgent.grounding).toEqual({ maxDatasets: 20, schemaTokenBudget: 30000 });
      expect(result.dataAgent).not.toHaveProperty('businessOntology');
    });

    it('should read a stored research.enabled: false without it and drop it on the next patch (#540)', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue({
        ...mockSystemSettings,
        value: { ...(mockSystemSettings.value as any), dataAgent: { research: { enabled: false, maxQueries: 7 } } },
      } as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const read = (await service.getSettings()).dataAgent.research;
      expect(read).not.toHaveProperty('enabled');
      expect(read.maxQueries).toBe(7);

      const result = await service.patchSettings({ dataAgent: { research: { maxParallel: 2 } } } as any, mockUserId);

      const written = (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;
      expect(written.dataAgent.research).toMatchObject({ maxQueries: 7, maxParallel: 2 });
      expect(written.dataAgent.research).not.toHaveProperty('enabled');
      expect(result.dataAgent.research).not.toHaveProperty('enabled');
    });

    it('should patch one research cap and keep the other research keys (DA4.8)', async () => {
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.patchSettings({ dataAgent: { research: { maxConceptToolCalls: 5 } } } as any, mockUserId);

      const written = (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;
      expect(written.dataAgent.research).toMatchObject({ maxConceptToolCalls: 5, maxQueries: 20, budgetUsd: 2 });
      expect(written.dataAgent.research).not.toHaveProperty('enabled');
      expect(result.dataAgent.research.maxConceptToolCalls).toBe(5);
      expect(result.dataAgent.research.maxSubQuestions).toBe(8);
    });

    it('should patch one investigation key and keep the stored ones (#858)', async () => {
      const stored = { research: { investigation: { maxProbesPerSubQuestion: 3 } } };
      mockPrisma.systemSettings.findUnique.mockResolvedValue({ ...mockSystemSettings, value: { ...(mockSystemSettings.value as any), dataAgent: stored } } as any);
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({ ...mockSystemSettings, value: data.value, version: 2 }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const patched = await service.patchSettings({ dataAgent: { research: { investigation: { mode: 'tools' } } } } as any, mockUserId);
      const investigation = { mode: 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 3, probeRowCap: 100 };
      expect(patched.dataAgent.research).toMatchObject({ maxQueries: 20, investigation });
    });

    it('should patch the suggestions switch and keep the other blocks (DA4.22)', async () => {
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.patchSettings({ dataAgent: { suggestions: { enabled: false } } } as any, mockUserId);

      const written = (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;
      expect(written.dataAgent.suggestions).toEqual({ enabled: false });
      expect(result.dataAgent.evidence).toEqual({ inPrompt: false });
    });

    describe('auth.password block (AUTH.8)', () => {
      const passwordDefaults = { enabled: false, minLength: 12, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 };

      beforeEach(() => {
        (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
          ...mockSystemSettings,
          value: data.value,
          version: 2,
        }));
        mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      });

      it('getSettings fills the defaults for a row saved before the block existed', async () => {
        const result = await service.getSettings();
        expect(result.auth).toEqual({ password: passwordDefaults });
      });

      it('a patch of one key keeps the others', async () => {
        const result = await service.patchSettings({ auth: { password: { minLength: 16 } } } as any, mockUserId);

        const written = (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;
        expect(written.auth.password).toEqual({ ...passwordDefaults, minLength: 16 });
        expect(result.auth.password).toEqual({ ...passwordDefaults, minLength: 16 });
      });

      it('merges a patch over stored values', async () => {
        mockPrisma.systemSettings.findUnique.mockResolvedValue({
          ...mockSystemSettings,
          value: { ...DEFAULT_SYSTEM_SETTINGS, auth: { password: { ...passwordDefaults, lockoutThreshold: 8 } } },
        } as any);

        const result = await service.patchSettings({ auth: { password: { lockoutMinutes: 60 } } } as any, mockUserId);

        expect(result.auth.password).toEqual({ ...passwordDefaults, lockoutThreshold: 8, lockoutMinutes: 60 });
      });

      it('a patch without the block keeps the stored values', async () => {
        mockPrisma.systemSettings.findUnique.mockResolvedValue({
          ...mockSystemSettings,
          value: { ...DEFAULT_SYSTEM_SETTINGS, auth: { password: { ...passwordDefaults, blockCommon: false } } },
        } as any);

        const result = await service.patchSettings({ ui: { allowUserThemeOverride: false } } as any, mockUserId);

        expect(result.auth.password).toEqual({ ...passwordDefaults, blockCommon: false });
      });

      it('rejects a merged value out of bounds', async () => {
        await expect(
          service.patchSettings({ auth: { password: { minLength: 7 } } } as any, mockUserId),
        ).rejects.toThrow();
        expect(mockPrisma.systemSettings.update).not.toHaveBeenCalled();
      });
    });

    describe('auth.password.enabled: only the sign-in method route changes it (#477)', () => {
      const passwordDefaults = { enabled: false, minLength: 12, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 };
      const storedWith = (enabled: boolean) =>
        mockPrisma.systemSettings.findUnique.mockResolvedValue({
          ...mockSystemSettings,
          value: { ...DEFAULT_SYSTEM_SETTINGS, auth: { password: { ...passwordDefaults, enabled } } },
        } as any);

      beforeEach(() => {
        (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
          ...mockSystemSettings,
          value: data.value,
          version: 2,
        }));
        (mockPrisma.systemSettings.upsert as jest.Mock).mockImplementation(async ({ update }: any) => ({
          ...mockSystemSettings,
          value: update.value,
          version: 2,
        }));
        mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      });

      it('PATCH with a different value is refused with 400 USE_SIGN_IN_METHOD_ROUTE and writes nothing', async () => {
        storedWith(false);
        const error = await service
          .patchSettings({ auth: { password: { enabled: true } } } as any, mockUserId)
          .catch((e) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.getResponse()).toMatchObject({ code: USE_SIGN_IN_METHOD_ROUTE });
        expect(mockPrisma.systemSettings.update).not.toHaveBeenCalled();
      });

      it('PATCH with the stored value or without it keeps the stored value', async () => {
        storedWith(true);
        const equal = await service.patchSettings(
          { auth: { password: { enabled: true, minLength: 14 } } } as any,
          mockUserId,
        );
        expect(equal.auth.password).toMatchObject({ enabled: true, minLength: 14 });
        const absent = await service.patchSettings({ auth: { password: { minLength: 15 } } } as any, mockUserId);
        expect(absent.auth.password.enabled).toBe(true);
      });

      it('PUT with a different value is refused with 400 USE_SIGN_IN_METHOD_ROUTE and writes nothing', async () => {
        storedWith(true);
        const error = await service
          .replaceSettings(
            { ui: { allowUserThemeOverride: true }, features: {}, auth: { password: { ...passwordDefaults, enabled: false } } } as any,
            mockUserId,
          )
          .catch((e) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.getResponse()).toMatchObject({ code: USE_SIGN_IN_METHOD_ROUTE });
        expect(mockPrisma.systemSettings.upsert).not.toHaveBeenCalled();
      });

      it('PUT without the value keeps the stored one, also without an auth block', async () => {
        storedWith(true);
        const result = await service.replaceSettings(
          { ui: { allowUserThemeOverride: true }, features: {} } as any,
          mockUserId,
        );
        expect(result.auth.password.enabled).toBe(true);
        const withBlock = await service.replaceSettings(
          { ui: { allowUserThemeOverride: true }, features: {}, auth: { password: { minLength: 20 } } } as any,
          mockUserId,
        );
        expect(withBlock.auth.password).toMatchObject({ enabled: true, minLength: 20 });
      });

      it('setPasswordSignInSetting writes the value and audits { enabled, previous } with the actor', async () => {
        storedWith(false);
        await expect(service.setPasswordSignInSetting(true, mockUserId)).resolves.toEqual({
          previous: false,
          changed: true,
        });
        const written = (mockPrisma.systemSettings.upsert.mock.calls[0][0] as any).update.value;
        expect(written.auth.password).toEqual({ ...passwordDefaults, enabled: true });
        expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            actorUserId: mockUserId,
            action: 'auth.password_sign_in_switched',
            meta: { enabled: true, previous: false },
          }),
        });
      });

      it('setPasswordSignInSetting with an unchanged value writes and audits nothing; actor null is the system', async () => {
        storedWith(true);
        await expect(service.setPasswordSignInSetting(true, null)).resolves.toEqual({
          previous: true,
          changed: false,
        });
        expect(mockPrisma.systemSettings.upsert).not.toHaveBeenCalled();
        expect(mockPrisma.auditEvent.create).not.toHaveBeenCalled();

        await service.setPasswordSignInSetting(false, null);
        expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ actorUserId: null, meta: { enabled: false, previous: true } }),
        });
      });

      it('getPasswordSignInSetting is false for a row without the key', async () => {
        mockPrisma.systemSettings.findUnique.mockResolvedValue({
          ...mockSystemSettings,
          value: DEFAULT_SYSTEM_SETTINGS,
        } as any);
        await expect(service.getPasswordSignInSetting()).resolves.toBe(false);
        storedWith(true);
        await expect(service.getPasswordSignInSetting()).resolves.toBe(true);
      });
    });

    describe('value index switch (DA2.14)', () => {
      beforeEach(() => {
        (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
          ...mockSystemSettings,
          value: data.value,
          version: 2,
        }));
        mockPrisma.auditEvent.create.mockResolvedValue({} as any);
        (mockPrisma.$transaction as jest.Mock).mockResolvedValue([{ count: 7 }, { count: 2 }]);
        mockPrisma.ontologyFieldValue.deleteMany.mockReturnValue('values' as any);
        mockPrisma.ontologyFieldValueStat.deleteMany.mockReturnValue('stats' as any);
      });

      it('deletes every stored value and statistic, the date ranges of #854 with them, when switched off', async () => {
        const result = await service.patchSettings({ dataAgent: { valueIndex: { enabled: false } } } as any, mockUserId);
        expect(result.dataAgent.valueIndex.enabled).toBe(false);
        expect(mockPrisma.ontologyFieldValue.deleteMany).toHaveBeenCalledWith({});
        expect(mockPrisma.ontologyFieldValueStat.deleteMany).toHaveBeenCalledWith({});
        expect(mockPrisma.$transaction).toHaveBeenCalledWith(['values', 'stats']);
      });

      it('ends the live refreshes before it deletes (#825)', async () => {
        const findMany = mockPrisma.ontologyValueRefresh.findMany as jest.Mock;
        findMany.mockResolvedValue([{ ontologyId: 'ontology-1', claimToken: 'token-1', steps: [] }]);

        await service.patchSettings({ dataAgent: { valueIndex: { enabled: false } } } as any, mockUserId);

        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'running' } }));
        const end = mockPrisma.ontologyValueRefresh.updateMany as jest.Mock;
        expect(end).toHaveBeenCalledWith({
          where: { ontologyId: 'ontology-1', status: 'running', claimToken: 'token-1' },
          data: expect.objectContaining({ status: 'cancelled', claimToken: null }),
        });
        expect(end.mock.invocationCallOrder[0]).toBeLessThan(mockPrisma.ontologyFieldValue.deleteMany.mock.invocationCallOrder[0]);
      });

      it('deletes nothing when it was already off, or stays on', async () => {
        mockPrisma.systemSettings.findUnique.mockResolvedValue({
          ...mockSystemSettings,
          value: { ...DEFAULT_SYSTEM_SETTINGS, dataAgent: { valueIndex: { enabled: false } } },
        } as any);
        await service.patchSettings({ dataAgent: { valueIndex: { maxValuesPerField: 50 } } } as any, mockUserId);
        expect(mockPrisma.ontologyFieldValue.deleteMany).not.toHaveBeenCalled();

        mockPrisma.systemSettings.findUnique.mockResolvedValue(mockSystemSettings as any);
        await service.patchSettings({ dataAgent: { valueIndex: { maxValuesPerField: 50 } } } as any, mockUserId);
        expect(mockPrisma.ontologyFieldValue.deleteMany).not.toHaveBeenCalled();
      });

      it('also deletes when a PUT turns it off', async () => {
        (mockPrisma.systemSettings.upsert as jest.Mock).mockImplementation(async ({ update }: any) => ({
          ...mockSystemSettings,
          value: update.value,
        }));
        await service.replaceSettings(
          { ...DEFAULT_SYSTEM_SETTINGS, dataAgent: { valueIndex: { enabled: false } } } as any,
          mockUserId,
        );
        expect(mockPrisma.ontologyFieldValue.deleteMany).toHaveBeenCalledWith({});
      });

      it('rejects an invalid deny pattern', async () => {
        await expect(
          service.patchSettings({ dataAgent: { valueIndex: { denyPatterns: ['(unclosed'] } } } as any, mockUserId),
        ).rejects.toThrow();
      });
    });

    it('should merge a partial dataAgent.conversation block over the resolved defaults (DA2.16)', async () => {
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.patchSettings({ dataAgent: { conversation: { contextBudgetTokens: 3000 } } } as any, mockUserId);

      const written = (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;
      expect(written.dataAgent).toMatchObject({
        grounding: { maxDatasets: 12, schemaTokenBudget: 30000 },
        conversation: { contextBudgetTokens: 3000 },
      });
    });

    it('should handle features object merge', async () => {
      const existingWithFeatures = {
        ...mockSystemSettings,
        value: {
          ...DEFAULT_SYSTEM_SETTINGS,
          features: { existingFeature: true },
        } as any,
      };

      mockPrisma.systemSettings.findUnique.mockResolvedValue(
        existingWithFeatures as any,
      );

      const partialUpdate = {
        features: { newFeature: true },
      };

      mockPrisma.systemSettings.update.mockResolvedValue({
        ...mockSystemSettings,
        value: {
          ui: DEFAULT_SYSTEM_SETTINGS.ui,
          features: { existingFeature: true, newFeature: true },
        } as any,
        version: 2,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.patchSettings(partialUpdate, mockUserId);

      expect(result.features).toEqual({
        existingFeature: true,
        newFeature: true,
      });
    });

    it('should throw ConflictException when If-Match version mismatch', async () => {
      const partialUpdate = {
        ui: { allowUserThemeOverride: false },
      };

      // Current version is 1, but expected version is 2
      await expect(
        service.patchSettings(partialUpdate, mockUserId, 2),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.patchSettings(partialUpdate, mockUserId, 2),
      ).rejects.toThrow(
        'Settings version mismatch. Expected 2, found 1',
      );

      // Should not call update when version mismatch
      expect(mockPrisma.systemSettings.update).not.toHaveBeenCalled();
    });

    it('should succeed when If-Match version matches', async () => {
      const partialUpdate = {
        ui: { allowUserThemeOverride: false },
      };

      mockPrisma.systemSettings.update.mockResolvedValue({
        ...mockSystemSettings,
        value: {
          ui: { allowUserThemeOverride: false },
          features: DEFAULT_SYSTEM_SETTINGS.features,
        } as any,
        version: 2,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      // Current version is 1, expected version is 1
      const result = await service.patchSettings(
        partialUpdate,
        mockUserId,
        1,
      );

      expect(result).toBeDefined();
      expect(result.version).toBe(2);
      expect(mockPrisma.systemSettings.update).toHaveBeenCalled();
    });

    it('should increment version on patch', async () => {
      const partialUpdate = {
        ui: { allowUserThemeOverride: false },
      };

      mockPrisma.systemSettings.update.mockResolvedValue({
        ...mockSystemSettings,
        value: {
          ui: { allowUserThemeOverride: false },
          features: DEFAULT_SYSTEM_SETTINGS.features,
        } as any,
        version: 2,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.patchSettings(partialUpdate, mockUserId);

      expect(result.version).toBe(2);
      expect(mockPrisma.systemSettings.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            version: { increment: 1 },
          }),
        }),
      );
    });

    it('should create audit event on patch', async () => {
      const partialUpdate = {
        ui: { allowUserThemeOverride: false },
      };

      mockPrisma.systemSettings.update.mockResolvedValue({
        ...mockSystemSettings,
        value: {
          ui: { allowUserThemeOverride: false },
          features: DEFAULT_SYSTEM_SETTINGS.features,
        } as any,
        version: 2,
      } as any);

      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.patchSettings(partialUpdate, mockUserId);

      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: {
          actorUserId: mockUserId,
          action: 'system_settings:patch',
          targetType: 'system_settings',
          targetId: mockSystemSettings.id,
          meta: expect.objectContaining({
            changes: partialUpdate,
            resultingValue: expect.any(Object),
          }) as any,
        },
      });
    });
  });

  describe('ontologyDoctor block (OD.2, #570)', () => {
    const stored = (ontologyDoctor?: unknown) => ({
      ...mockSystemSettings,
      value: {
        ...DEFAULT_SYSTEM_SETTINGS,
        ...(ontologyDoctor === undefined ? {} : { ontologyDoctor }),
      } as any,
    });
    const custom = {
      enabled: false,
      schedule: {
        enabled: false,
        quickTime: '07:15',
        quickTimeZone: 'UTC',
        fullWeekday: 3,
        fullTime: '03:30',
        fullTimeZone: 'UTC',
      },
      quick: { timeoutSeconds: 60, maxQueryDatasets: 25 },
      full: {
        timeoutSeconds: 1200,
        maxRelationships: 10,
        maxMetrics: 20,
        maxVerifiedQueries: 30,
        concurrency: 5,
        orphanWarnPercent: 2.5,
      },
      retention: { runsPerOntology: 50 },
      renameSuggestion: { enabled: false },
    };
    const defaults = DEFAULT_ONTOLOGY_DOCTOR_SETTINGS;
    const written = (): any => (mockPrisma.systemSettings.update.mock.calls[0][0] as any).data.value;

    beforeEach(() => {
      (mockPrisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
        ...mockSystemSettings,
        value: data.value,
        version: 2,
      }));
      (mockPrisma.systemSettings.upsert as jest.Mock).mockImplementation(async ({ update }: any) => ({
        ...mockSystemSettings,
        value: update.value,
        version: 2,
      }));
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
    });

    it('get returns the defaults when nothing is stored', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored() as any);

      const result = await service.getSettings();

      expect(result.ontologyDoctor).toEqual(defaults);
    });

    it('get returns the stored block, and the defaults for an invalid one', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored(custom) as any);
      expect((await service.getSettings()).ontologyDoctor).toEqual(custom);

      mockPrisma.systemSettings.findUnique.mockResolvedValue(
        stored({ ...custom, quick: { timeoutSeconds: 1 } }) as any,
      );
      expect((await service.getSettings()).ontologyDoctor).toEqual(defaults);
    });

    it('get fills maxQueryDatasets for a block stored without it (#675)', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(
        stored({ ...custom, quick: { timeoutSeconds: 60 } }) as any,
      );

      expect((await service.getSettings()).ontologyDoctor).toEqual({
        ...custom,
        quick: { timeoutSeconds: 60, maxQueryDatasets: 50 },
      });
    });

    it('patch of one nested key keeps the other stored keys', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored(custom) as any);

      const result = await service.patchSettings(
        { ontologyDoctor: { full: { concurrency: 3 } } } as any,
        mockUserId,
      );

      const expected = { ...custom, full: { ...custom.full, concurrency: 3 } };
      expect(written().ontologyDoctor).toEqual(expected);
      expect(result.ontologyDoctor).toEqual(expected);
    });

    it('patch over an absent block merges over the defaults', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored() as any);

      await service.patchSettings({ ontologyDoctor: { schedule: { fullWeekday: 5 } } } as any, mockUserId);

      expect(written().ontologyDoctor).toEqual({
        ...defaults,
        schedule: {
          ...defaults.schedule,
          fullWeekday: 5,
          fullChangedByUserId: mockUserId,
          fullChangedAt: expect.any(String),
        },
      });
    });

    it('patch of another block keeps the stored ontologyDoctor block', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored(custom) as any);

      await service.patchSettings({ ui: { allowUserThemeOverride: false } } as any, mockUserId);

      expect(written().ontologyDoctor).toEqual(custom);
    });

    it('patch with a value out of range writes nothing', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored(custom) as any);

      await expect(
        service.patchSettings({ ontologyDoctor: { full: { concurrency: 9 } } } as any, mockUserId),
      ).rejects.toThrow();
      expect(mockPrisma.systemSettings.update).not.toHaveBeenCalled();
    });

    it('put stores the block with its defaults filled and returns it', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored(custom) as any);

      const result = await service.replaceSettings(
        {
          ui: { allowUserThemeOverride: true },
          features: {},
          ontologyDoctor: { retention: { runsPerOntology: 20 } },
        } as any,
        mockUserId,
      );

      // The stored times were others: the reset to the defaults is a change
      const expected = {
        ...defaults,
        schedule: {
          ...defaults.schedule,
          quickChangedByUserId: mockUserId,
          quickChangedAt: expect.any(String),
          fullChangedByUserId: mockUserId,
          fullChangedAt: expect.any(String),
        },
        retention: { runsPerOntology: 20 },
      };
      const upsert = (mockPrisma.systemSettings.upsert as jest.Mock).mock.calls[0][0];
      expect(upsert.update.value.ontologyDoctor).toEqual(expected);
      expect(result.ontologyDoctor).toEqual(expected);
    });

    it('put without the block returns the defaults', async () => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(stored(custom) as any);

      const result = await service.replaceSettings(
        { ui: { allowUserThemeOverride: true }, features: {} } as any,
        mockUserId,
      );

      const upsert = (mockPrisma.systemSettings.upsert as jest.Mock).mock.calls[0][0];
      expect(upsert.update.value.ontologyDoctor).toBeUndefined();
      expect(result.ontologyDoctor).toEqual(defaults);
    });
  });

  describe('getSettingValue', () => {
    beforeEach(() => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue(
        mockSystemSettings as any,
      );
    });

    it('should get nested setting value by path', async () => {
      const value = await service.getSettingValue<boolean>(
        'ui.allowUserThemeOverride',
      );

      expect(value).toBe(DEFAULT_SYSTEM_SETTINGS.ui.allowUserThemeOverride);
    });

    it('should return undefined for non-existent path', async () => {
      const value = await service.getSettingValue<any>('ui.nonExistent');

      expect(value).toBeUndefined();
    });
  });

  describe('isFeatureEnabled', () => {
    beforeEach(() => {
      mockPrisma.systemSettings.findUnique.mockResolvedValue({
        ...mockSystemSettings,
        value: {
          ...DEFAULT_SYSTEM_SETTINGS,
          features: { featureA: true, featureB: false },
        } as any,
      } as any);
    });

    it('should return true for enabled feature', async () => {
      const result = await service.isFeatureEnabled('featureA');

      expect(result).toBe(true);
    });

    it('should return false for disabled feature', async () => {
      const result = await service.isFeatureEnabled('featureB');

      expect(result).toBe(false);
    });

    it('should return false for non-existent feature', async () => {
      const result = await service.isFeatureEnabled('featureC');

      expect(result).toBe(false);
    });
  });
});
