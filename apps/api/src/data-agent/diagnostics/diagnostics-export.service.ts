import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { AccessService } from '../../access/access.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { DiagnosticsService } from './diagnostics.service';
import { contextWithoutModelId } from './without-model-id';
import { renderBundleMarkdown, renderBundlesJsonl } from './render-markdown';
import type { DiagnosticBundle, DiagnosticBundleLevel } from './bundle.types';
import type { DiagnosticRunContext } from './types';
import type { ChatDiagnosticsFormat, MessageDiagnosticsFormat } from './dto/diagnostics-query.dto';

import { DIAGNOSTICS_CONTENT_TYPES as CONTENT_TYPES, DIAGNOSTICS_MARKDOWN_SEPARATOR, type DiagnosticsFile } from './diagnostics-http';

export { DIAGNOSTICS_MARKDOWN_SEPARATOR, type DiagnosticsFile } from './diagnostics-http';

/**
 * The chat owner's diagnostics downloads (DIAG.3, #517; epic #514).
 *
 * This is where access is decided for the owner routes: the switch
 * (`dataAgent.diagnostics.enabled`) first, then the chat must be the
 * caller's and not a benchmark trial chat. Everything else answers 404, as
 * the traces route does, so the routes never say whether a chat exists.
 * `DiagnosticsService` is called only after that check.
 *
 * Audit and logs hold ids, the level, the format and counts: never a
 * question, SQL, a prompt, a value or a bundle.
 */
@Injectable()
export class DiagnosticsExportService {
  private readonly logger = new Logger(DiagnosticsExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly diagnostics: DiagnosticsService,
    private readonly access: AccessService,
    @Optional() private readonly systemSettings?: SystemSettingsService,
  ) {}

  /** Whether the downloads are on. The default (on) when the settings cannot be read. */
  async isEnabled(): Promise<boolean> {
    try {
      const settings: any = this.systemSettings ? await this.systemSettings.getSettings() : null;
      return resolveDataAgentSettings(settings?.dataAgent).diagnostics.enabled;
    } catch (error) {
      this.logger.warn(`Could not read dataAgent.diagnostics.enabled, using the default: ${(error as Error).message}`);
      return resolveDataAgentSettings(undefined).diagnostics.enabled;
    }
  }

  /** 404 while `dataAgent.diagnostics.enabled` is off. Called before anything is loaded. */
  async assertEnabled(): Promise<void> {
    if (!(await this.isEnabled())) throw new NotFoundException('Not found');
  }

  /** The diagnostics of one assistant message of the caller's own chat. */
  async exportMessage(
    chatId: string,
    messageId: string,
    person: PersonActor,
    format: MessageDiagnosticsFormat,
    level: DiagnosticBundleLevel,
  ): Promise<DiagnosticsFile> {
    await this.assertEnabled();
    await this.assertOwnChat(chatId, person.id);
    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: messageId, chatId, role: 'assistant' },
      select: { id: true },
    });
    if (!message) throw new NotFoundException('Message not found');

    const [bundle] = await this.asSeenBy(person, [await this.diagnostics.getMessageBundle({ chatId, authorisedAs: 'chat_owner', messageId, level })]);
    const body = format === 'md' ? renderBundleMarkdown(bundle) : JSON.stringify(bundle, null, 2);
    await this.audit(person.id, { chatId, messageId, level, format, messageCount: 1, scope: 'message' });
    return { filename: `diagnostics-${messageId}-${level}.${format}`, contentType: CONTENT_TYPES[format], body };
  }

  /** The diagnostics of every finished assistant message of the caller's own chat, oldest first. */
  async exportChat(
    chatId: string,
    person: PersonActor,
    format: ChatDiagnosticsFormat,
    level: DiagnosticBundleLevel,
  ): Promise<DiagnosticsFile> {
    await this.assertEnabled();
    await this.assertOwnChat(chatId, person.id);

    const bundles = await this.asSeenBy(person, await this.diagnostics.getChatBundles({ chatId, authorisedAs: 'chat_owner', level }));
    await this.audit(person.id, { chatId, level, format, messageCount: bundles.length, scope: 'chat' });
    return {
      filename: `diagnostics-chat-${chatId}-${level}.${format}`,
      contentType: CONTENT_TYPES[format],
      body: renderChat(bundles, format),
    };
  }

  /** The bundles without the id of a semantic model the owner has no access to (ACC.7, #1381). At most one query. */
  private async asSeenBy(owner: PersonActor, bundles: DiagnosticBundle[]): Promise<DiagnosticBundle[]> {
    const modelOf = ({ header }: DiagnosticBundle) => (header.context as Partial<DiagnosticRunContext> | null)?.versions?.semanticModelId?.toLowerCase();
    const ids = [...new Set(bundles.flatMap((bundle) => modelOf(bundle) ?? []))];
    if (ids.length === 0) return bundles;
    const visible = await this.access.levelsOf(owner, 'semantic_model', ids);
    return bundles.map((bundle) => (visible.has(modelOf(bundle) ?? '') ? bundle : { ...bundle, header: { ...bundle.header, context: contextWithoutModelId(bundle.header.context) } }));
  }

  /** The chat is the caller's and is not a benchmark trial chat; otherwise 404. */
  private async assertOwnChat(chatId: string, userId: string): Promise<void> {
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId, benchmarkId: null },
      select: { id: true },
    });
    if (!chat) throw new NotFoundException('Chat not found');
  }

  /** `data_agent.diagnostics_exported`: ids and counts only. A failed audit write never fails the download. */
  private async audit(
    userId: string,
    meta: {
      chatId: string;
      messageId?: string;
      level: DiagnosticBundleLevel;
      format: ChatDiagnosticsFormat;
      messageCount: number;
      scope: 'message' | 'chat';
    },
  ): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'data_agent.diagnostics_exported',
          targetType: meta.scope === 'message' ? 'data_chat_message' : 'data_chat',
          targetId: meta.messageId ?? meta.chatId,
          meta: meta as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Audit data_agent.diagnostics_exported for chat ${meta.chatId} not written: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

function renderChat(bundles: readonly DiagnosticBundle[], format: ChatDiagnosticsFormat): string {
  if (format === 'jsonl') return renderBundlesJsonl(bundles);
  if (format === 'md') return bundles.map((b) => renderBundleMarkdown(b)).join(DIAGNOSTICS_MARKDOWN_SEPARATOR);
  return JSON.stringify(bundles, null, 2);
}
