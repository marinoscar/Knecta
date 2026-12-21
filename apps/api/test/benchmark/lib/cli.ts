/** Command line parsing for `npm run benchmark:data-agent`. */

export interface CliOptions {
  runs: number;
  category: string | null;
  ids: string[];
  limit: number | null;
  outDir: string;
  compare: string | null;
  /** with --compare: an existing report to compare against, instead of running */
  current: string | null;
  skipFixture: boolean;
  /** DA2.15: a verified queries file to load into the benchmark ontology; null removes them all. */
  verifiedQueries: string | null;
  help: boolean;
}

export const USAGE = `Usage: npm run benchmark:data-agent -- [options]

  --runs N            runs per question (default 3)
  --category NAME     only questions of one category
  --id ID[,ID...]     only these questions (their follow-up parents run too)
  --limit N           only the first N matching questions
  --out DIR           output directory (default ./benchmark-results)
  --compare FILE      print the difference against an earlier benchmark-report.json
  --current FILE      with --compare: compare two existing reports, run nothing
  --skip-fixture      do not reload the fixture warehouse before running
  --verified-queries [FILE]
                      load verified queries (default src/benchmarks/packs/knecta-fixture/verified-queries.yaml)
                      into the benchmark ontology; without it they are removed
  -h, --help          show this help
`;

export function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    runs: 3,
    category: null,
    ids: [],
    limit: null,
    outDir: 'benchmark-results',
    compare: null,
    current: null,
    skipFixture: false,
    verifiedQueries: null,
    help: false,
  };

  const positiveInt = (flag: string, value: string | undefined): number => {
    const n = Number(value);
    if (!value || !Number.isInteger(n) || n < 1) throw new Error(`${flag} needs a positive integer`);
    return n;
  };
  const text = (flag: string, value: string | undefined): string => {
    if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    return value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = (): string | undefined => (inline !== undefined ? inline : argv[++i]);
    switch (flag) {
      case '--runs':
        opts.runs = positiveInt(flag, value());
        break;
      case '--category':
        opts.category = text(flag, value());
        break;
      case '--id':
        opts.ids.push(...text(flag, value()).split(',').map((s) => s.trim()).filter(Boolean));
        break;
      case '--limit':
        opts.limit = positiveInt(flag, value());
        break;
      case '--out':
        opts.outDir = text(flag, value());
        break;
      case '--compare':
        opts.compare = text(flag, value());
        break;
      case '--current':
        opts.current = text(flag, value());
        break;
      case '--skip-fixture':
        opts.skipFixture = true;
        break;
      case '--verified-queries': {
        const next = inline !== undefined ? inline : argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          opts.verifiedQueries = next;
          if (inline === undefined) i++;
        } else {
          opts.verifiedQueries = 'default';
        }
        break;
      }
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}\n\n${USAGE}`);
    }
  }
  if (opts.current && !opts.compare) throw new Error('--current needs --compare');
  return opts;
}
