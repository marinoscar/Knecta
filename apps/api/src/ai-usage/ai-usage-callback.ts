import { Logger } from '@nestjs/common';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { errorKind } from '../common/utils/error-kind';
import { assertAiBudgetForCall, currentAiUsage, type AiUsageContext } from './ai-usage-context';
import type { AiUsageRecorder } from './ai-usage-recorder';
import { messageCharacters, reportedTokenUsage, splitTokenUsage, type ChatTokenUsage } from './token-usage';

/** What is kept of a call while it runs: never its prompt. */
interface OpenCall {
  promptCharacters: number;
  context?: AiUsageContext;
  /** What a streamed reply reported so far, added up as LangChain does it. */
  streamed?: any;
}

/**
 * Writes one usage row per call of the chat model it is attached to (#989).
 * One model may serve several phases, people and features at once, so nothing
 * of a call is kept beyond its run id.
 */
export class AiUsageCallbackHandler extends BaseCallbackHandler {
  name = 'AiUsageCallbackHandler';
  /** The row is written before the call returns: in its context, and never as a promise nobody waits for. */
  awaitHandlers = true;
  /**
   * What a handler throws reaches the caller, and the request is not sent: so a
   * background job stops at the daily cap (#991). Only the start handlers may throw.
   */
  raiseError = true;
  private readonly logger = new Logger(AiUsageCallbackHandler.name);
  private readonly open = new Map<string, OpenCall>();

  constructor(
    private readonly provider: string,
    private readonly model: string,
    private readonly recorder: AiUsageRecorder,
  ) {
    super();
  }

  async handleChatModelStart(_llm: unknown, messages: any[][], runId: string): Promise<void> {
    await assertAiBudgetForCall();
    this.begin(runId, this.quietly(() => (messages?.[0] ?? []).reduce((sum, message) => sum + messageCharacters(message), 0)) ?? 0);
  }

  async handleLLMStart(_llm: unknown, prompts: string[], runId: string): Promise<void> {
    await assertAiBudgetForCall();
    this.begin(runId, prompts?.[0]?.length ?? 0);
  }

  handleLLMNewToken(_token: string, _idx: unknown, runId: string, _parent?: string, _tags?: string[], fields?: any): void {
    this.quietly(() => {
      const chunk = fields?.chunk?.message;
      const call = this.open.get(runId);
      if (call && chunk?.usage_metadata) call.streamed = call.streamed?.concat(chunk) ?? chunk;
    });
  }

  async handleLLMEnd(output: any, runId: string): Promise<void> {
    const call = this.close(runId);
    const usage = this.quietly(() => splitTokenUsage(output, call?.promptCharacters));
    if (usage) await this.record(usage, call);
  }

  /** A failed attempt is a row only when the provider reported what it used. */
  async handleLLMError(error: any, runId: string): Promise<void> {
    const call = this.close(runId);
    const message = call?.streamed ?? error?.partialOutput;
    const usage = this.quietly(() => reportedTokenUsage({ generations: [[{ message }]] }));
    if (usage) await this.record(usage, call);
  }

  /**
   * Adds this handler to `model`. The OpenAI clients build a new model from
   * their constructor fields for `bindTools`, `withStructuredOutput` and
   * `withConfig`, so the fields get it as well.
   */
  attachTo<M extends BaseChatModel>(model: M): M {
    const target = model as any;
    target.callbacks = [...(target.callbacks ?? []), this];
    if (target.fields) target.fields.callbacks = [...(target.fields.callbacks ?? []), this];
    return model;
  }

  /** Reading what a call used never fails the call. */
  private quietly<T>(read: () => T): T | null {
    try {
      return read();
    } catch (error) {
      this.warn(error);
      return null;
    }
  }

  private warn(error: unknown): void {
    this.logger.warn(`Could not read or record the token usage of a ${this.provider} call (${errorKind(error)})`);
  }

  private begin(runId: string, promptCharacters: number): void {
    this.open.set(runId, { promptCharacters, context: currentAiUsage() });
  }

  private close(runId: string): OpenCall | undefined {
    const call = this.open.get(runId);
    this.open.delete(runId);
    return call;
  }

  /** In the context the call ends in; a stream read outside any context, in the one it started in. */
  private async record(usage: ChatTokenUsage, call: OpenCall | undefined): Promise<void> {
    try {
      await this.recorder.record({
        kind: 'chat',
        provider: this.provider,
        model: this.model,
        ...usage,
        context: currentAiUsage() ?? call?.context,
      });
    } catch (error) {
      // `raiseError` would fail a call that was answered
      this.warn(error);
    }
  }
}
