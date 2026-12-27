import { Injectable, Logger } from '@nestjs/common';
import { resolveDataAgentSettings, type DataAgentSettings } from '../../common/schemas/settings.schema';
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
   * of the record. `dataGaps`: what of the question has no data, still being
   * looked up (BF.6, #1233); the record waits for it and reads it in the metadata.
   */
  async record({ dataGaps, ...ended }: EndedAnswer & { benchmarkId: string | null; dataGaps?: Promise<readonly unknown[]> }): Promise<void> {
    let answer = ended;
    try {
      const gaps = dataGaps ? await dataGaps : [];
      if (gaps.length > 0) answer = { ...ended, metadata: { ...(ended.metadata as object), dataGaps: gaps } };
      if (answer.benchmarkId || !(await this.isEnabled())) return;
      const [question, model] = await Promise.all([
        this.questionsOf([answer]).then((found) => found.get(answer.messageId) ?? null).catch(() => null),
        this.modelFacts.factsOf(answer.ontologyId).catch(() => null),
      ]);
      await this.save(answer, question, model);
    } catch (error) {
      this.logger.warn(`Usage of answer ${answer.messageId} not recorded (${errorKind(error)})`);
    }
  }

  /**
   * Derives and stores the record of one stored answer, over an earlier one.
   * False when the ontology is being deleted. Throws when the write fails. The
   * caller reads the question and the model, checks the switch and leaves
   * benchmark chats out.
   */
  async recordStored(answer: EndedAnswer, question: string | null, model: UsageModelFacts | null): Promise<boolean> {
    return this.save(answer, question, model);
  }

  /** `dataAgent.usage`. Throws when the settings cannot be read. */
  async settings(): Promise<DataAgentSettings['usage']> {
    const { dataAgent } = await this.systemSettings.getSettings();
    return resolveDataAgentSettings(dataAgent).usage;
  }

  /** `dataAgent.usage.enabled`. Throws when the settings cannot be read. */
  async isEnabled(): Promise<boolean> {
    return (await this.settings()).enabled;
  }

  /** The question of each answer by message id, in one or two reads. Read for `periodKind` only. */
  async questionsOf(answers: readonly EndedAnswer[]): Promise<Map<string, string | null>> {
    const questions = await questionsOfAnswers(
      this.prisma,
      answers.map(({ messageId, chatId, answeredAt, metadata }) => ({ messageId, chatId, createdAt: answeredAt, isReply: isClarificationReply(metadata) })),
    );
    return new Map([...questions].map(([messageId, { question }]) => [messageId, question]));
  }

  private save(answer: EndedAnswer, question: string | null, model: UsageModelFacts | null): Promise<boolean> {
    const { messageId, chatId, ontologyId, ownerId, status, metadata, answeredAt } = answer;
    const usage = deriveAnswerUsage({ metadata, status, question, model });
    return saveAnswerUsage(this.prisma, { messageId, chatId, ontologyId, userId: ownerId, answeredAt }, usage);
  }
}
