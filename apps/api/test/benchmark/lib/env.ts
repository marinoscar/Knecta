/** Environment checks for the benchmark runner. Pure, so it is unit tested. */

export interface EnvCheck {
  ok: boolean;
  missing: string[];
  messages: string[];
}

const LLM_KEYS: Record<string, string[]> = {
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  azure: ['AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_DEPLOYMENT'],
  azure_openai: ['AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_DEPLOYMENT'],
};

export function benchmarkProvider(env: NodeJS.ProcessEnv): string {
  return env.BENCHMARK_LLM_PROVIDER || env.LLM_DEFAULT_PROVIDER || 'openai';
}

/**
 * The runner needs a PostgreSQL server (app metadata and the fixture warehouse),
 * Neo4j (the ontology), an encryption key, and an LLM provider. It does not
 * start without all of them, and says exactly which are missing.
 */
export function checkEnvironment(env: NodeJS.ProcessEnv): EnvCheck {
  const missing: string[] = [];
  const messages: string[] = [];
  const need = (name: string, why: string) => {
    if (!env[name]) {
      missing.push(name);
      messages.push(`${name} is not set (${why})`);
    }
  };

  need('POSTGRES_HOST', 'PostgreSQL server for the app database and the fixture warehouse');
  need('NEO4J_HOST', 'Neo4j server that stores the ontology');
  need('NEO4J_PASSWORD', 'Neo4j password');
  need('ENCRYPTION_KEY', '32-byte key used to store the warehouse connection');
  need('JWT_SECRET', 'required to start the application context');

  const provider = benchmarkProvider(env);
  const keys = LLM_KEYS[provider];
  if (!keys) {
    messages.push(
      `LLM provider "${provider}" has no environment-variable configuration; the benchmark supports ${Object.keys(LLM_KEYS).join(', ')}`,
    );
    missing.push('BENCHMARK_LLM_PROVIDER');
  } else {
    for (const key of keys) need(key, `API settings for the "${provider}" LLM provider`);
  }
  // Embeddings (ontology vector index and dataset retrieval) always use OpenAI.
  if (!missing.includes('OPENAI_API_KEY')) need('OPENAI_API_KEY', 'embeddings for the ontology and dataset retrieval');

  return { ok: missing.length === 0, missing, messages };
}
