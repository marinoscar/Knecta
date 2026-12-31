import {
  BadRequestException,
  Injectable,
  Logger,
  ConflictException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateSystemSettingsDto } from '../dto/update-system-settings.dto';
import { PatchSystemSettingsDto } from '../dto/update-system-settings.dto';
import {
  DEFAULT_SYSTEM_SETTINGS,
  SystemSettingsValue,
} from '../../common/types/settings.types';
import {
  systemSettingsSchema,
  resolveMcpSettings,
  resolveDataAgentSettings,
  resolveBenchmarksSettings,
  resolveAuthSettings,
  resolveSemanticModelSettings,
  resolveOntologyDoctorSettings,
  resolveApiDocsSettings,
  resolveAiUsageSettings,
  resolveChangeHistorySettings,
  resolveAccessSettings,
  mergeAccessSettings,
  resolveLlmSettings,
  mergeLlmSettings,
  mergeGuardSettings,
  mergeOntologyDoctorSettings,
  mergeSemanticModelSettings,
  writeDoctorSchedule,
  contextSharesInOrder,
  CONTEXT_SHARES_MESSAGE,
  doctorScheduleInputSchema,
  type AccessSettings,
  type AiUsageSettings,
  type ChangeHistorySettings,
  type LlmSettings,
  type DoctorScheduleWriter,
} from '../../common/schemas/settings.schema';
import { isValidTimeZone } from '../../common/time/time-zone';
import { cancelValueRefreshes } from '../../ontologies/value-index/value-refresh';

const SETTINGS_KEY = 'global';

/** What the stored settings are read with: the client, or an open transaction. */
export type SettingsReader = Pick<Prisma.TransactionClient, 'systemSettings'>;

/**
 * Error code of a generic settings write that tries to change
 * `auth.password.enabled` (#477): only the first administrator switches it,
 * through `PUT /api/admin/auth/password-sign-in`.
 */
export const USE_SIGN_IN_METHOD_ROUTE = 'USE_SIGN_IN_METHOD_ROUTE';

/** Audit action of the password sign-in switch (#477). */
export const PASSWORD_SIGN_IN_SWITCHED = 'auth.password_sign_in_switched';

/** `auth.password.enabled` of a request body, or undefined when absent. */
function requestedPasswordSwitch(dto: unknown): boolean | undefined {
  const value = (dto as { auth?: { password?: { enabled?: unknown } } } | undefined)?.auth
    ?.password?.enabled;
  return typeof value === 'boolean' ? value : undefined;
}

function refusePasswordSwitchChange(requested: boolean | undefined, stored: boolean): void {
  if (requested !== undefined && requested !== stored) {
    throw new BadRequestException({
      code: USE_SIGN_IN_METHOD_ROUTE,
      message:
        'Email and password sign-in is switched in Administration → Authentication ' +
        '(PUT /api/admin/auth/password-sign-in), by the first administrator only.',
    });
  }
}

/** For the audit row: the change of `dataAgent.guards.partialAnswer.mode` (#1233), which can change what an answer says. */
function partialAnswerModeChange(before: unknown, after: unknown): { partialAnswerMode?: { from: string; to: string } } {
  const [from, to] = [before, after].map((value) => resolveDataAgentSettings(value).guards.partialAnswer.mode);
  return from === to ? {} : { partialAnswerMode: { from, to } };
}

/** For the audit row: the access switches a write changed, each with from and to (ACC.8, #1382). */
function accessSwitchChanges(before: unknown, after: unknown): Record<string, { from: boolean; to: boolean }> {
  const [from, to] = [before, after].map(resolveAccessSettings);
  const switches: Array<[string, boolean, boolean]> = [
    ['publicChatLinks', from.publicChatLinks.enabled, to.publicChatLinks.enabled],
    ['contributorsCreateConnections', from.contributorsCreateConnections, to.contributorsCreateConnections],
  ];
  return Object.fromEntries(switches.filter(([, was, is]) => was !== is).map(([key, was, is]) => [key, { from: was, to: is }]));
}

/** For the audit row: the switches of the `llm` block a write changed (#1562, #1563), each with from and to. */
function llmSwitchChanges(before: unknown, after: unknown): Record<string, { from: boolean; to: boolean }> {
  const [from, to] = [before, after].map(resolveLlmSettings);
  const keys: Array<keyof LlmSettings> = ['openaiResponsesApi', 'azureOpenaiResponsesApi'];
  return Object.fromEntries(
    keys.filter((key) => from[key].enabled !== to[key].enabled).map((key) => [key, { from: from[key].enabled, to: to[key].enabled }]),
  );
}

@Injectable()
export class SystemSettingsService {
  private readonly logger = new Logger(SystemSettingsService.name);

  private readonly changeListeners: Array<() => void> = [];

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Calls `listener` after a replace or a patch in this process, so a service
   * that caches a setting can forget it at once.
   */
  onChange(listener: () => void): void {
    this.changeListeners.push(listener);
  }

  private announceChange(): void {
    for (const listener of this.changeListeners) listener();
  }

  /**
   * Get system settings
   * Creates default if not found (should exist from seed)
   */
  async getSettings() {
    let settings = await this.prisma.systemSettings.findUnique({
      where: { key: SETTINGS_KEY },
      include: {
        updatedByUser: {
          select: { id: true, email: true },
        },
      },
    });

    if (!settings) {
      // Should have been seeded, but create if missing
      settings = await this.prisma.systemSettings.create({
        data: {
          key: SETTINGS_KEY,
          value: DEFAULT_SYSTEM_SETTINGS as any,
        },
        include: {
          updatedByUser: {
            select: { id: true, email: true },
          },
        },
      });
      this.logger.warn('Created default system settings - seed may not have run');
    }

    const value = settings.value as unknown as SystemSettingsValue;

    return {
      ui: value.ui,
      features: value.features,
      agentConfigs: value.agentConfigs,
      notifications: value.notifications,
      mcp: resolveMcpSettings(value.mcp),
      dataAgent: resolveDataAgentSettings(value.dataAgent),
      benchmarks: resolveBenchmarksSettings(value.benchmarks),
      auth: resolveAuthSettings(value.auth),
      semanticModel: resolveSemanticModelSettings(value.semanticModel),
      ontologyDoctor: resolveOntologyDoctorSettings(value.ontologyDoctor),
      apiDocs: resolveApiDocsSettings(value.apiDocs),
      aiUsage: resolveAiUsageSettings(value.aiUsage),
      changeHistory: resolveChangeHistorySettings(value.changeHistory),
      access: resolveAccessSettings(value.access),
      llm: resolveLlmSettings(value.llm),
      updatedAt: settings.updatedAt,
      updatedBy: settings.updatedByUser,
      version: settings.version,
    };
  }

  /**
   * `dataAgent.diagnostics.retentionDays` as stored, before any resolving
   * (DIAG.5, #519). `getSettings()` turns an invalid stored `dataAgent` block
   * into all defaults, which would read a stored 0 (keep everything) as 90;
   * the retention job deletes rows, so it validates the stored value itself.
   * Undefined when nothing is stored.
   */
  async getStoredRetentionDays(): Promise<unknown> {
    return ((await this.readStoredValue()) as any)?.dataAgent?.diagnostics?.retentionDays;
  }

  /** `dataAgent.usage.retentionDays` as stored (#1055), unresolved for the same reason. */
  async getStoredUsageRetentionDays(): Promise<unknown> {
    return ((await this.readStoredValue()) as any)?.dataAgent?.usage?.retentionDays;
  }

  /** `semanticModel.traces.retentionDays` as stored (#741), unresolved for the same reason. */
  async getStoredSemanticModelTraceRetentionDays(): Promise<unknown> {
    return ((await this.readStoredValue()) as any)?.semanticModel?.traces?.retentionDays;
  }

  /** `aiUsage.retentionDays` as stored (#994), unresolved for the same reason. */
  async getStoredAiUsageRetentionDays(): Promise<unknown> {
    return ((await this.readStoredValue()) as any)?.aiUsage?.retentionDays;
  }

  /** `changeHistory.retentionDays` as stored (#1171), unresolved for the same reason. */
  async getStoredHistoryRetentionDays(): Promise<unknown> {
    return ((await this.readStoredValue()) as any)?.changeHistory?.retentionDays;
  }

  /**
   * Replace system settings (PUT)
   */
  async replaceSettings(dto: UpdateSystemSettingsDto, userId: string) {
    const stored = await this.readStoredValue();
    // The password sign-in switch has its own route (#477): a different value
    // is refused, an absent or equal one keeps the stored value.
    const storedPasswordSwitch = resolveAuthSettings(stored?.auth).password.enabled;
    refusePasswordSwitchChange(requestedPasswordSwitch(dto), storedPasswordSwitch);

    // The schedule of the Ontology Doctor: what the body says, over the
    // defaults; zones and who changed it follow from the stored one (#1158)
    let body: unknown = dto;
    if (dto.ontologyDoctor) {
      const schedule = writeDoctorSchedule(
        resolveOntologyDoctorSettings(stored?.ontologyDoctor).schedule,
        doctorScheduleInputSchema.parse(dto.ontologyDoctor.schedule ?? {}),
        await this.scheduleWriter(userId),
        'replace',
      );
      body = { ...dto, ontologyDoctor: { ...dto.ontologyDoctor, schedule } };
    }

    // Validate against schema
    const validated = systemSettingsSchema.parse(body);
    if (validated.auth || storedPasswordSwitch) {
      const auth = validated.auth ?? resolveAuthSettings(undefined);
      validated.auth = { ...auth, password: { ...auth.password, enabled: storedPasswordSwitch } };
    }
    // An access switch the body leaves out keeps its stored value (ACC.8, #1382)
    if (stored?.access || dto.access) {
      validated.access = mergeAccessSettings(resolveAccessSettings(stored?.access), dto.access);
    }
    // The same for the API OpenAI is called through (#1562)
    if (stored?.llm || dto.llm) {
      validated.llm = mergeLlmSettings(resolveLlmSettings(stored?.llm), dto.llm);
    }
    const wasValueIndexEnabled = resolveDataAgentSettings(stored?.dataAgent).valueIndex.enabled;

    const settings = await this.prisma.systemSettings.upsert({
      where: { key: SETTINGS_KEY },
      update: {
        value: validated as any,
        updatedByUserId: userId,
        version: { increment: 1 },
      },
      create: {
        key: SETTINGS_KEY,
        value: validated as any,
        updatedByUserId: userId,
      },
      include: {
        updatedByUser: {
          select: { id: true, email: true },
        },
      },
    });

    this.announceChange();

    // Create audit event
    await this.createAuditEvent(userId, 'system_settings:replace', settings.id, {
      newValue: validated,
      ...partialAnswerModeChange(stored?.dataAgent, validated.dataAgent),
      ...accessSwitchChanges(stored?.access, validated.access),
      ...llmSwitchChanges(stored?.llm, validated.llm),
    });

    this.logger.log(`System settings replaced by user: ${userId}`);
    await this.purgeValueIndexIfSwitchedOff(wasValueIndexEnabled, validated.dataAgent);

    const value = settings.value as unknown as SystemSettingsValue;

    return {
      ui: value.ui,
      features: value.features,
      agentConfigs: value.agentConfigs,
      notifications: value.notifications,
      mcp: resolveMcpSettings(value.mcp),
      dataAgent: resolveDataAgentSettings(value.dataAgent),
      benchmarks: resolveBenchmarksSettings(value.benchmarks),
      auth: resolveAuthSettings(value.auth),
      semanticModel: resolveSemanticModelSettings(value.semanticModel),
      ontologyDoctor: resolveOntologyDoctorSettings(value.ontologyDoctor),
      apiDocs: resolveApiDocsSettings(value.apiDocs),
      aiUsage: resolveAiUsageSettings(value.aiUsage),
      changeHistory: resolveChangeHistorySettings(value.changeHistory),
      access: resolveAccessSettings(value.access),
      llm: resolveLlmSettings(value.llm),
      updatedAt: settings.updatedAt,
      updatedBy: settings.updatedByUser,
      version: settings.version,
    };
  }

  /**
   * Partial update system settings (PATCH)
   */
  async patchSettings(
    dto: PatchSystemSettingsDto,
    userId: string,
    expectedVersion?: number,
  ) {
    // Get current settings
    const current = await this.getSettings();

    // Optimistic concurrency check
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ConflictException(
        `Settings version mismatch. Expected ${expectedVersion}, found ${current.version}`,
      );
    }

    // The password sign-in switch has its own route (#477)
    refusePasswordSwitchChange(requestedPasswordSwitch(dto), current.auth.password.enabled);

    // Deep merge with existing settings
    const merged: SystemSettingsValue = {
      ui: {
        allowUserThemeOverride:
          dto.ui?.allowUserThemeOverride ?? current.ui.allowUserThemeOverride,
      },
      features: {
        ...current.features,
        ...(dto.features || {}),
      },
    };

    // Deep merge agentConfigs: agent key → provider key → config object
    if (current.agentConfigs || dto.agentConfigs) {
      merged.agentConfigs = merged.agentConfigs || {};
      const baseConfigs = current.agentConfigs || {};
      const patchConfigs = dto.agentConfigs || {};
      const allAgentKeys = new Set([
        ...Object.keys(baseConfigs),
        ...Object.keys(patchConfigs),
      ]);
      for (const agentKey of allAgentKeys) {
        const currentAgent = (baseConfigs as any)[agentKey] || {};
        const dtoAgent = (patchConfigs as any)[agentKey] || {};
        const allProviders = new Set([
          ...Object.keys(currentAgent),
          ...Object.keys(dtoAgent),
        ]);
        (merged.agentConfigs as any)[agentKey] = {};
        for (const provider of allProviders) {
          (merged.agentConfigs as any)[agentKey][provider] = {
            ...currentAgent[provider],
            ...dtoAgent[provider],
          };
        }
      }
    }

    // Only include notifications if it exists in current or dto
    if (current.notifications || dto.notifications) {
      const emailConfig = dto.notifications?.email ?? current.notifications?.email;
      const smsConfig = dto.notifications?.sms ?? current.notifications?.sms;
      merged.notifications = {
        ...(emailConfig ? { email: emailConfig } : {}),
        ...(smsConfig ? { sms: smsConfig } : {}),
      };
    }

    // MCP block: shallow merge over the current (resolved) values
    if (dto.mcp) {
      merged.mcp = { ...current.mcp, ...dto.mcp };
    } else if (current.mcp) {
      merged.mcp = current.mcp;
    }

    // Data Agent block: merge grounding over the current (resolved) values
    if (dto.dataAgent) {
      merged.dataAgent = {
        ...current.dataAgent,
        ...dto.dataAgent,
        grounding: { ...current.dataAgent.grounding, ...(dto.dataAgent.grounding ?? {}) },
        conversation: { ...current.dataAgent.conversation, ...(dto.dataAgent.conversation ?? {}) },
        valueIndex: { ...current.dataAgent.valueIndex, ...(dto.dataAgent.valueIndex ?? {}) },
        verifiedQueries: { ...current.dataAgent.verifiedQueries, ...(dto.dataAgent.verifiedQueries ?? {}) },
        // Evidence receipt (DA4.4)
        evidence: { ...current.dataAgent.evidence, ...(dto.dataAgent.evidence ?? {}) },
        // Suggested questions (DA4.22)
        suggestions: { ...current.dataAgent.suggestions, ...(dto.dataAgent.suggestions ?? {}) },
        fastPath: { ...current.dataAgent.fastPath, ...(dto.dataAgent.fastPath ?? {}) },
        // Guards (epic #166): merged per guard, so a patch of one key keeps the others
        guards: mergeGuardSettings(current.dataAgent.guards, dto.dataAgent.guards),
        // Deep research (epic #333, DA4.8): a patch of one cap keeps the others
        research: {
          ...current.dataAgent.research,
          ...(dto.dataAgent.research ?? {}),
          investigation: { ...current.dataAgent.research.investigation, ...(dto.dataAgent.research?.investigation ?? {}) },
        },
        // Live activity and the model call time limit (DA5.1): a patch of one key keeps the others
        activity: {
          ...current.dataAgent.activity,
          ...(dto.dataAgent.activity ?? {}),
          reasoningSummary: {
            ...current.dataAgent.activity.reasoningSummary,
            ...(dto.dataAgent.activity?.reasoningSummary ?? {}),
          },
        },
        llm: { ...current.dataAgent.llm, ...(dto.dataAgent.llm ?? {}) },
        // Diagnostics downloads (DIAG.3, #517)
        diagnostics: { ...current.dataAgent.diagnostics, ...(dto.dataAgent.diagnostics ?? {}) },
        // Rating an answer (ANS.4, #975)
        feedback: { ...current.dataAgent.feedback, ...(dto.dataAgent.feedback ?? {}) },
        // Question usage (QU.3, #1054)
        usage: { ...current.dataAgent.usage, ...(dto.dataAgent.usage ?? {}) },
      };
    } else if (current.dataAgent) {
      merged.dataAgent = current.dataAgent;
    }

    // Benchmarks block: shallow merge over the current (resolved) values
    if (dto.benchmarks) {
      merged.benchmarks = { ...current.benchmarks, ...dto.benchmarks };
    } else if (current.benchmarks) {
      merged.benchmarks = current.benchmarks;
    }

    // Auth block (AUTH.8): merge the password keys over the current (resolved) values
    if (dto.auth) {
      merged.auth = {
        ...current.auth,
        password: {
          ...current.auth.password,
          ...(dto.auth.password ?? {}),
          // Never changed here (#477): refused above when it differs
          enabled: current.auth.password.enabled,
        },
      };
    } else if (current.auth) {
      merged.auth = current.auth;
    }

    // Semantic model generation block (SMQ.6): merged per sub-block
    if (dto.semanticModel) {
      merged.semanticModel = mergeSemanticModelSettings(current.semanticModel, dto.semanticModel);
      // A patch can name one of the two shares only: they are compared once merged
      if (!contextSharesInOrder(merged.semanticModel.context)) throw new BadRequestException(CONTEXT_SHARES_MESSAGE);
    } else if (current.semanticModel) {
      merged.semanticModel = current.semanticModel;
    }

    // Ontology Doctor block (OD.2): merged per sub-block
    if (dto.ontologyDoctor) {
      merged.ontologyDoctor = mergeOntologyDoctorSettings(
        current.ontologyDoctor,
        dto.ontologyDoctor,
        dto.ontologyDoctor.schedule ? await this.scheduleWriter(userId) : undefined,
      );
    } else if (current.ontologyDoctor) {
      merged.ontologyDoctor = current.ontologyDoctor;
    }

    // API reference block (#808): shallow merge over the current (resolved) values
    if (dto.apiDocs) {
      merged.apiDocs = { ...current.apiDocs, ...dto.apiDocs };
    } else if (current.apiDocs) {
      merged.apiDocs = current.apiDocs;
    }

    // AI usage block (#991): shallow merge over the current (resolved) values
    merged.aiUsage = { ...current.aiUsage, ...(dto.aiUsage ?? {}) };

    // Change history block (#1171): the same
    merged.changeHistory = { ...current.changeHistory, ...(dto.changeHistory ?? {}) };

    // Access switches (ACC.8, #1382): a patch of one keeps the other
    merged.access = mergeAccessSettings(current.access, dto.access);

    // LLM block (#1562)
    merged.llm = mergeLlmSettings(current.llm, dto.llm);

    // Validate merged result
    const validated = systemSettingsSchema.parse(merged);

    const settings = await this.prisma.systemSettings.update({
      where: { key: SETTINGS_KEY },
      data: {
        value: validated as any,
        updatedByUserId: userId,
        version: { increment: 1 },
      },
      include: {
        updatedByUser: {
          select: { id: true, email: true },
        },
      },
    });

    this.announceChange();

    // Create audit event
    await this.createAuditEvent(userId, 'system_settings:patch', settings.id, {
      changes: dto,
      resultingValue: validated,
      ...partialAnswerModeChange(current.dataAgent, validated.dataAgent),
      ...accessSwitchChanges(current.access, validated.access),
      ...llmSwitchChanges(current.llm, validated.llm),
    });

    this.logger.log(`System settings patched by user: ${userId}`);
    await this.purgeValueIndexIfSwitchedOff(current.dataAgent.valueIndex.enabled, validated.dataAgent);

    const value = settings.value as unknown as SystemSettingsValue;

    return {
      ui: value.ui,
      features: value.features,
      agentConfigs: value.agentConfigs,
      notifications: value.notifications,
      mcp: resolveMcpSettings(value.mcp),
      dataAgent: resolveDataAgentSettings(value.dataAgent),
      benchmarks: resolveBenchmarksSettings(value.benchmarks),
      auth: resolveAuthSettings(value.auth),
      semanticModel: resolveSemanticModelSettings(value.semanticModel),
      ontologyDoctor: resolveOntologyDoctorSettings(value.ontologyDoctor),
      apiDocs: resolveApiDocsSettings(value.apiDocs),
      aiUsage: resolveAiUsageSettings(value.aiUsage),
      changeHistory: resolveChangeHistorySettings(value.changeHistory),
      access: resolveAccessSettings(value.access),
      llm: resolveLlmSettings(value.llm),
      updatedAt: settings.updatedAt,
      updatedBy: settings.updatedByUser,
      version: settings.version,
    };
  }

  /** Who writes a schedule: the id and the profile time zone, if one is saved. */
  private async scheduleWriter(userId: string): Promise<DoctorScheduleWriter> {
    const row = await this.prisma.userSettings.findUnique({ where: { userId }, select: { value: true } });
    const zone = (row?.value as { timeZone?: unknown } | null | undefined)?.timeZone;
    return { userId, timeZone: typeof zone === 'string' && isValidTimeZone(zone) ? zone : null, now: new Date() };
  }

  /** The stored settings value, or undefined when no row exists yet. */
  private async readStoredValue(client: SettingsReader = this.prisma): Promise<SystemSettingsValue | undefined> {
    const stored = await client.systemSettings.findUnique({ where: { key: SETTINGS_KEY } });
    return stored?.value as unknown as SystemSettingsValue | undefined;
  }

  /** The stored `apiDocs.enabled` switch (#808), true when unset. */
  async getApiDocsSetting(): Promise<boolean> {
    const value = await this.readStoredValue();
    return resolveApiDocsSettings(value?.apiDocs).enabled;
  }

  /** The stored `aiUsage` block (#991), with its defaults: read before model work, so nothing else is resolved. */
  async getAiUsageSettings(): Promise<AiUsageSettings> {
    const value = await this.readStoredValue();
    return resolveAiUsageSettings(value?.aiUsage);
  }

  /** The stored `changeHistory` block (#1171), with its defaults. */
  async getChangeHistorySettings(): Promise<ChangeHistorySettings> {
    const value = await this.readStoredValue();
    return resolveChangeHistorySettings(value?.changeHistory);
  }

  /**
   * The access switches (ACC.8, #1382), off when unset. Read from PostgreSQL on
   * every call and never kept, so a switch turned off holds at once on every
   * API server: do not put a cache in front of this. `client`: the open
   * transaction of the caller, so that the read needs no second connection.
   */
  async getAccessSettings(client?: SettingsReader): Promise<AccessSettings> {
    const value = await this.readStoredValue(client);
    return resolveAccessSettings(value?.access);
  }

  /**
   * How the LLM providers are called (#1562), with the defaults. Read from
   * PostgreSQL for each client that is built and never kept, so that a switch
   * holds on every API server.
   */
  async getLlmSettings(): Promise<LlmSettings> {
    const value = await this.readStoredValue();
    return resolveLlmSettings(value?.llm);
  }

  /** The stored `auth.password.enabled` switch (#477), false when unset. */
  async getPasswordSignInSetting(): Promise<boolean> {
    const value = await this.readStoredValue();
    return resolveAuthSettings(value?.auth).password.enabled;
  }

  /**
   * Writes `auth.password.enabled` (#477). Called only by the password
   * sign-in switch (first administrator) and the first-administrator
   * bootstrap (actor null = system); the generic routes refuse it. Audited
   * as `auth.password_sign_in_switched` with `{ enabled, previous }` when the
   * value changes; an unchanged value writes nothing.
   */
  async setPasswordSignInSetting(
    enabled: boolean,
    actorUserId: string | null,
  ): Promise<{ previous: boolean; changed: boolean }> {
    const stored = await this.prisma.systemSettings.findUnique({ where: { key: SETTINGS_KEY } });
    const value = (stored?.value ?? DEFAULT_SYSTEM_SETTINGS) as unknown as SystemSettingsValue;
    const auth = resolveAuthSettings(value.auth);
    const previous = auth.password.enabled;
    if (stored && previous === enabled) return { previous, changed: false };

    const next = { ...value, auth: { ...auth, password: { ...auth.password, enabled } } };
    const row = await this.prisma.systemSettings.upsert({
      where: { key: SETTINGS_KEY },
      update: {
        value: next as any,
        updatedByUserId: actorUserId,
        version: { increment: 1 },
      },
      create: { key: SETTINGS_KEY, value: next as any, updatedByUserId: actorUserId },
    });
    if (previous !== enabled) {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId,
          action: PASSWORD_SIGN_IN_SWITCHED,
          targetType: 'system_settings',
          targetId: row.id,
          meta: { enabled, previous },
        },
      });
      this.logger.log(
        `Email and password sign-in setting switched ${enabled ? 'on' : 'off'} by ${actorUserId ?? 'system'}`,
      );
    }
    return { previous, changed: previous !== enabled };
  }

  /**
   * Turning the value index off deletes every stored value and field
   * statistic (DA2.14): values are warehouse data copied into Knecta. It
   * also ends the live refreshes (#825).
   */
  private async purgeValueIndexIfSwitchedOff(wasEnabled: boolean, dataAgent: unknown): Promise<void> {
    if (!wasEnabled || resolveDataAgentSettings(dataAgent).valueIndex.enabled) return;
    // First: afterwards no refresh, in any process, stores another value
    await cancelValueRefreshes(this.prisma);
    const [values, stats] = await this.prisma.$transaction([
      this.prisma.ontologyFieldValue.deleteMany({}),
      this.prisma.ontologyFieldValueStat.deleteMany({}),
    ]);
    this.logger.log(
      `Value index switched off: deleted ${values.count} stored values and ${stats.count} field statistics`,
    );
  }

  /**
   * Get a specific setting value
   */
  async getSettingValue<T>(path: string): Promise<T | undefined> {
    const settings = await this.getSettings();
    const parts = path.split('.');

    let value: any = settings;
    for (const part of parts) {
      value = value?.[part];
      if (value === undefined) break;
    }

    return value as T;
  }

  /**
   * Check if a feature flag is enabled
   */
  async isFeatureEnabled(featureName: string): Promise<boolean> {
    const settings = await this.getSettings();
    return settings.features[featureName] ?? false;
  }

  /**
   * Create audit event
   */
  private async createAuditEvent(
    actorUserId: string,
    action: string,
    targetId: string,
    meta: Record<string, unknown>,
  ) {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId,
        action,
        targetType: 'system_settings',
        targetId,
        meta: meta as any,
      },
    });
  }
}
