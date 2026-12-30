import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { MeasureContextDto } from '../dto/generation-context.dto';
import { ContextMeasureService } from './context-measure.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ContextMeasureSchema } from '../semantic-models.responses';

/** SMC.7 (#642): the size of a context before it is saved or a run is started. */
@ApiTag('MODEL_CONTEXT')
@Controller('semantic-models/context')
export class ContextMeasureController {
  constructor(private readonly service: ContextMeasureService) {}

  @Post('measure')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Measure a generation context',
    description:
      'Body { parts: [{ kind: text|file|sql, title, text }] } or { text }, with provider? (default: the default provider), tables? and columns? (of the ' +
      'run to be started). Counts the joined text the AI would read. Tokens are an estimate: characters divided by 4. `modelWindowTokens` is the ' +
      'smallest known context window among the models of the phases that are on; it, `share` and `fitsOneCall` are null when it is not known, and ' +
      'nothing is blocked then. `mode` says whether every call reads the whole context or a part of it (null when no window is known), and `limits` has the ' +
      'sizes behind that choice, for a caller that adds files to the measured size itself. `perRunCalls` (describe calls plus one per other phase that is on) and `perRunTokensEstimate` (the context part of ' +
      `a run) are answered only with tables and columns. Stores nothing, calls no model and is not audited. ${LARGE_BODY_DESCRIPTION}`,
  })
  @ApiData(ContextMeasureSchema, { description: '{ characters, tokensEstimate, estimateMethod: "characters_per_4", modelWindowTokens, share, fitsOneCall, mode, limits: { windowTokens, windowKnown, wholeTokens, callTokens }, perRunCalls, perRunTokensEstimate }' })
  @ApiResponse({ status: 400, description: 'Neither or both of parts and text, or an invalid number' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  async measure(@Body() body: MeasureContextDto) {
    return this.service.measure(body);
  }
}
