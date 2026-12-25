import { deriveLastAnswer } from './derive-last-answer';

const msg = (status: string | null | undefined, metadata: unknown = null) => ({ status, metadata });

describe('deriveLastAnswer', () => {
  it('returns null when there is no message', () => {
    expect(deriveLastAnswer(null)).toBeNull();
    expect(deriveLastAnswer(undefined)).toBeNull();
  });

  describe('status mapping', () => {
    it.each(['generating', 'pending', 'streaming'])('%s is running', (status) => {
      expect(deriveLastAnswer(msg(status))?.status).toBe('running');
    });

    it('failed is failed', () => {
      expect(deriveLastAnswer(msg('failed', { error: 'boom' }))?.status).toBe('failed');
    });

    it('cancelled is stopped, not failed or answered (#817)', () => {
      expect(deriveLastAnswer(msg('cancelled', { mode: 'deep_research', verifiedQueryUsed: { id: 'vq-1' } }))).toMatchObject({
        status: 'stopped',
        mode: 'deep_research',
        verified: false,
      });
    });

    it('clarification_needed is clarification', () => {
      expect(deriveLastAnswer(msg('clarification_needed', { clarificationQuestions: ['which year?'] }))?.status).toBe(
        'clarification',
      );
    });

    it('complete with no error is answered', () => {
      expect(deriveLastAnswer(msg('complete', {}))?.status).toBe('answered');
      expect(deriveLastAnswer(msg('complete', null))?.status).toBe('answered');
    });

    it('complete with a cannotAnswer object is cannot_answer', () => {
      expect(deriveLastAnswer(msg('complete', { cannotAnswer: { reason: 'no_matching_data' } }))?.status).toBe(
        'cannot_answer',
      );
    });

    it('complete with error no_datasets is cannot_answer', () => {
      expect(deriveLastAnswer(msg('complete', { error: 'no_datasets' }))?.status).toBe('cannot_answer');
    });

    it('complete with any other error string is failed', () => {
      expect(deriveLastAnswer(msg('complete', { error: 'planner_failed' }))?.status).toBe('failed');
    });

    it('an unknown, null or missing status is failed, never answered', () => {
      expect(deriveLastAnswer(msg('weird', {}))?.status).toBe('failed');
      expect(deriveLastAnswer(msg(null, {}))?.status).toBe('failed');
      expect(deriveLastAnswer(msg(undefined, {}))?.status).toBe('failed');
    });

    it('a non-object cannotAnswer does not count', () => {
      expect(deriveLastAnswer(msg('complete', { cannotAnswer: 'yes' }))?.status).toBe('answered');
    });

    it('array or string metadata is treated as empty', () => {
      expect(deriveLastAnswer(msg('complete', ['x']))).toMatchObject({ status: 'answered', caveatCount: 0 });
      expect(deriveLastAnswer(msg('complete', 'text'))).toMatchObject({ status: 'answered', mode: 'standard' });
    });
  });

  describe('verified', () => {
    it('is true when answered and verifiedQueryUsed.id is a string', () => {
      expect(deriveLastAnswer(msg('complete', { verifiedQueryUsed: { id: 'vq-1' } }))?.verified).toBe(true);
    });

    it.each([
      ['no marker', {}],
      ['a null marker', { verifiedQueryUsed: null }],
      ['a marker without an id', { verifiedQueryUsed: {} }],
      ['a non-string id', { verifiedQueryUsed: { id: 7 } }],
      ['a boolean marker', { verifiedQueryUsed: true }],
    ])('is false with %s', (_l, metadata) => {
      expect(deriveLastAnswer(msg('complete', metadata))?.verified).toBe(false);
    });

    it('is false when the answer is not an answered one', () => {
      const metadata = { verifiedQueryUsed: { id: 'vq-1' } };
      expect(deriveLastAnswer(msg('failed', metadata))?.verified).toBe(false);
      expect(deriveLastAnswer(msg('generating', metadata))?.verified).toBe(false);
      expect(deriveLastAnswer(msg('complete', { ...metadata, cannotAnswer: { reason: 'x' } }))?.verified).toBe(false);
    });
  });

  describe('caveatCount', () => {
    it('is the length of metadata.caveats', () => {
      expect(deriveLastAnswer(msg('complete', { caveats: [{}, {}, {}] }))?.caveatCount).toBe(3);
    });

    it('is 0 when caveats is absent or not an array', () => {
      expect(deriveLastAnswer(msg('complete', {}))?.caveatCount).toBe(0);
      expect(deriveLastAnswer(msg('complete', { caveats: 'two' }))?.caveatCount).toBe(0);
    });
  });

  describe('mode', () => {
    it('is standard by default', () => {
      expect(deriveLastAnswer(msg('complete', {}))?.mode).toBe('standard');
      expect(deriveLastAnswer(msg('complete', { mode: 'standard' }))?.mode).toBe('standard');
    });

    it('is deep_research when metadata.mode says so', () => {
      expect(deriveLastAnswer(msg('complete', { mode: 'deep_research' }))?.mode).toBe('deep_research');
    });

    it('is deep_research when metadata.research is an object', () => {
      expect(deriveLastAnswer(msg('complete', { research: { steps: 3 } }))?.mode).toBe('deep_research');
    });

    it('is standard when metadata.research is not an object', () => {
      expect(deriveLastAnswer(msg('complete', { research: 'yes' }))?.mode).toBe('standard');
    });
  });

  // The metadata a Deep research message carries at each stage (#348, HOME.10)
  describe('a Deep research run, as #348 records it', () => {
    it('is a running research while pending ({ mode }) and once claimed by the stream', () => {
      expect(deriveLastAnswer(msg('generating', { mode: 'deep_research' }))).toEqual({
        status: 'running',
        mode: 'deep_research',
        verified: false,
        caveatCount: 0,
      });
      expect(deriveLastAnswer(msg('generating', { claimed: true, mode: 'deep_research' }))).toEqual({
        status: 'running',
        mode: 'deep_research',
        verified: false,
        caveatCount: 0,
      });
    });

    it('is an answered research with its caveats once the report is written', () => {
      expect(
        deriveLastAnswer(
          msg('complete', { mode: 'deep_research', research: { report: {}, brief: {} }, caveats: [{ kind: 'limits' }] }),
        ),
      ).toEqual({ status: 'answered', mode: 'deep_research', verified: false, caveatCount: 1 });
    });

    it('keeps the research mode on a refusal, a clarification and a failure', () => {
      expect(
        deriveLastAnswer(msg('complete', { mode: 'deep_research', cannotAnswer: { reason: 'no_matching_data' } })),
      ).toMatchObject({ status: 'cannot_answer', mode: 'deep_research' });
      expect(deriveLastAnswer(msg('clarification_needed', { mode: 'deep_research', clarificationQuestions: [] }))).toMatchObject({
        status: 'clarification',
        mode: 'deep_research',
      });
      expect(deriveLastAnswer(msg('failed', { error: 'research_unavailable', mode: 'deep_research' }))).toMatchObject({
        status: 'failed',
        mode: 'deep_research',
      });
    });

    it('is standard for a Standard message, whose metadata has no mode', () => {
      expect(deriveLastAnswer(msg('generating', {}))).toMatchObject({ status: 'running', mode: 'standard' });
      expect(deriveLastAnswer(msg('generating', { claimed: true }))).toMatchObject({ status: 'running', mode: 'standard' });
    });
  });

  it('reads only status and metadata, never the message text', () => {
    const message: any = { status: 'complete', metadata: { caveats: [1] } };
    for (const field of ['content', 'text', 'sql', 'question']) {
      Object.defineProperty(message, field, {
        enumerable: true,
        get() {
          throw new Error(`deriveLastAnswer read ${field}`);
        },
      });
    }
    expect(deriveLastAnswer(message)).toEqual({ status: 'answered', mode: 'standard', verified: false, caveatCount: 1 });
  });

  it('reads no property other than status and metadata (Proxy)', () => {
    const read: Array<string | symbol> = [];
    const proxy = new Proxy({ status: 'complete', metadata: {}, content: 'secret question' } as any, {
      get(target, prop) {
        read.push(prop);
        return target[prop];
      },
    });
    deriveLastAnswer(proxy);
    expect(new Set(read)).toEqual(new Set(['status', 'metadata']));
  });
});
