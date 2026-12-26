import { Injectable, Logger } from '@nestjs/common';
import { errorKind } from '../common/utils/error-kind';
import { PrismaService } from '../prisma/prisma.service';
import { countsTowardCap, currentAiUsage, type AiUsageContext } from './ai-usage-context';

/** One model call that ended. Token counts, ids and codes only: never a prompt, an answer or a value. */
export interface AiUsageCall {
  kind: 'chat' | 'embedding';
  /** The provider type (`openai`, `azure_openai`, ...). */
  provider: string;
  model: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  embeddingTokens?: number;
  estimated?: boolean;
  /** Left out: the context the call runs in. */
  context?: AiUsageContext;
}

/** Longest `ai_usage_events.provider` and `.model`. */
const PROVIDER_LENGTH = 30;
const MODEL_LENGTH = 100;

/** The only writer of `ai_usage_events` (#989). */
@Injectable()
export class AiUsageRecorder {
  private readonly logger = new Logger(AiUsageRecorder.name);
  /** The models already warned about: called with no context. */
  private readonly warned = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  /** Writes the row of one call. Never throws: a usage row that cannot be written never fails the call. */
  async record(call: AiUsageCall): Promise<void> {
    try {
      const context = call.context ?? currentAiUsage();
      if (!context) this.warnWithoutContext(call);
      const { inputTokens = 0, cachedInputTokens = 0, outputTokens = 0, reasoningTokens = 0, embeddingTokens = 0 } = call;
      const occurredAt = new Date();
      await this.prisma.aiUsageEvent.create({
        data: {
          occurredAt,
          usageDate: new Date(occurredAt.toISOString().slice(0, 10)),
          userId: context?.userId ?? null,
          feature: context?.feature ?? 'unattributed',
          kind: call.kind,
          provider: call.provider.slice(0, PROVIDER_LENGTH),
          model: call.model.slice(0, MODEL_LENGTH),
          inputTokens,
          cachedInputTokens,
          outputTokens,
          reasoningTokens,
          embeddingTokens,
          totalTokens: inputTokens + cachedInputTokens + outputTokens + reasoningTokens + embeddingTokens,
          countsTowardCap: countsTowardCap(context),
          estimated: call.estimated ?? false,
          sourceType: context?.sourceType ?? null,
          sourceId: context?.sourceId ?? null,
        },
        select: { id: true },
      });
    } catch (error) {
      this.logger.warn(`Could not record the usage of a model call (${errorKind(error)})`);
    }
  }

  private warnWithoutContext({ kind, provider, model }: AiUsageCall): void {
    const key = `${kind} ${provider}/${model}`;
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.logger.warn(`A model call has no usage context and is recorded as unattributed (${key})`);
  }
}
