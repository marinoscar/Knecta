import { Injectable, Logger } from '@nestjs/common';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { isClarificationReply, questionsOfAnswers } from '../answer-question';
import { saveAnswerUsage } from './answer-usage.store';
import { deriveAnswerUsage } from './derive-usage';
import { UsageModelFactsReader } from './usage-model-facts';
import type { UsageModelFacts } from './usage.types';

/** An answer that has ended, as it is stored. */
export interface EndedAnswer {
  messageId: string;
  chatId: string;
  ontologyId: string;
  /** The chat owner. */
  ownerId: string;
  status: string;
  metadata: unknown;
  /** The message's `createdAt`. */
  answeredAt: Date;
}

/**
 * Records what an answer used (QU.3, #1054). The agent does not know it is
 * recorded. Logs hold the message id and the error class only.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "Recording".
 */
@Injectable()
export class AnswerUsageRecorder {
  private readonly logger = new Logger(AnswerUsageRecorder.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly modelFacts: UsageModelFactsReader,
  ) {}

  /**
   * Records an answer that just ended, unless the switch is off or it is a
   * benchmark trial. Best effort: never throws and never rejects, so callers
   * do not await it. What cannot be read of the question or the model is a gap
   * of the record.
   */
  async record(answer: EndedAnswer & { benchmarkId: string | null }): Promise<void> {
    try {
      if (answer.benchmarkId || !(await this.isEnabled())) return;
      const [question, model] = await Promise.all([
        this.questionOf(answer).catch(() => null),
        this.modelFacts.factsOf(answer.ontologyId).catch(() => null),
      ]);
      await this.save(answer, question, model);
    } catch (error) {
      this.logger.warn(`Usage of answer ${answer.messageId} not recorded (${errorKind(error)})`);
    }
  }

  /**
   * Derives and stores the record of one stored answer, over an earlier one.
   * False when the ontology is being deleted. Throws when a read or the write
   * fails. The caller checks the switch and leaves benchmark chats out.
   */
  async recordStored(answer: EndedAnswer): Promise<boolean> {
    const [question, model] = await Promise.all([this.questionOf(answer), this.modelFacts.factsOf(answer.ontologyId)]);
    return this.save(answer, question, model);
  }

  /** `dataAgent.usage.enabled`. Throws when the settings cannot be read. */
  async isEnabled(): Promise<boolean> {
    const { dataAgent } = await this.systemSettings.getSettings();
    return resolveDataAgentSettings(dataAgent).usage.enabled;
  }

  /** Read for `periodKind` only. */
  private async questionOf({ messageId, chatId, answeredAt, metadata }: EndedAnswer): Promise<string | null> {
    const questions = await questionsOfAnswers(this.prisma, [{ messageId, chatId, createdAt: answeredAt, isReply: isClarificationReply(metadata) }]);
    return questions.get(messageId)?.question ?? null;
  }

  private save(answer: EndedAnswer, question: string | null, model: UsageModelFacts | null): Promise<boolean> {
    const { messageId, chatId, ontologyId, ownerId, status, metadata, answeredAt } = answer;
    const usage = deriveAnswerUsage({ metadata, status, question, model });
    return saveAnswerUsage(this.prisma, { messageId, chatId, ontologyId, userId: ownerId, answeredAt }, usage);
  }
}
