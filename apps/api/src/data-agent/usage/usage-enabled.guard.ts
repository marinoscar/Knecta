import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { AnswerUsageRecorder } from './answer-usage.recorder';

/**
 * 404 while `dataAgent.usage.enabled` is off (epic #1051), as
 * `DiagnosticsEnabledGuard` does for its switch. Name it after that guard in
 * `@Auth({ guards: [...] })`.
 */
@Injectable()
export class UsageEnabledGuard implements CanActivate {
  constructor(private readonly recorder: AnswerUsageRecorder) {}

  async canActivate(): Promise<boolean> {
    if (!(await this.recorder.isEnabled())) throw new NotFoundException();
    return true;
  }
}
