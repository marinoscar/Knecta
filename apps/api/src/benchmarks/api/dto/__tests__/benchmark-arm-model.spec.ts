import { benchmarkArmBodySchema } from '../benchmarks.dto';

const modelId = '7d3c4e8a-0b0e-4a43-9d3c-2f8a5a7c1e01';

describe('benchmarkArmBodySchema modelId (#1395)', () => {
  it('takes exactly one form of naming a model', () => {
    const ok = (arm: object) => benchmarkArmBodySchema.safeParse(arm).success;
    expect(ok({ modelId })).toBe(true);
    expect(ok({ modelId, mode: 'schema_only', label: 'Control' })).toBe(true);
    expect(ok({ provider: 'openai' })).toBe(true);
    expect(ok({ providerId: modelId, model: 'some-model' })).toBe(true);
    for (const extra of [{ provider: 'openai' }, { providerId: modelId }, { model: 'some-model' }]) expect(ok({ modelId, ...extra })).toBe(false);
    expect(ok({})).toBe(false);
    expect(ok({ model: 'some-model' })).toBe(false);
    expect(ok({ modelId: 'fast' })).toBe(false);
  });
});
