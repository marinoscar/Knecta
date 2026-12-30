#!/usr/bin/env node

import { Command } from 'commander';
import { registerDockerCommands } from './commands/docker.js';
import { registerTestCommands } from './commands/test.js';
import { registerPrismaCommands } from './commands/prisma.js';
import { registerAuthCommands } from './commands/auth.js';
import { registerUserCommands } from './commands/users.js';
import { registerAllowlistCommands } from './commands/allowlist.js';
import { registerSettingsCommands } from './commands/settings.js';
import { registerHealthCommands } from './commands/health.js';
import { registerConfigCommands } from './commands/config.js';
import { registerStorageCommands } from './commands/storage.js';
import { registerSyncCommands } from './commands/sync.js';
import { registerBenchmarkCommands } from './commands/benchmarks.js';
import { registerDataAgentCommands } from './commands/data-agent.js';
import { registerDoctorCommands } from './commands/doctor.js';
import { registerAiUsageCommands } from './commands/ai-usage.js';
import { registerHistoryCommands } from './commands/history.js';
import { showMainMenu } from './interactive/main-menu.js';
import { helpBanner, isColorEnabled, isTopLevelHelp } from './utils/brand.js';
import { cliVersion } from './utils/output.js';
import { setUtc } from './utils/time.js';

// The reader went away (`app … | head`, `| grep -q`): stop quietly, as Unix
// tools do, instead of crashing on EPIPE.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw error;
  });
}

// Decide colour once (TTY, NO_COLOR, TERM=dumb, --no-color, FORCE_COLOR) for every helper and chalk.
isColorEnabled();

const program = new Command();

program
  .name('app')
  .description('Knecta CLI — development and API management')
  .version(cliVersion())
  .option('-i, --interactive', 'Force interactive mode')
  .option('--no-color', 'Turn colour off (also NO_COLOR=1 or TERM=dumb)')
  .option('--utc', 'Show times in UTC instead of your time zone')
  .hook('preAction', () => setUtc(program.opts().utc === true));

// Register all command groups
registerDockerCommands(program);
registerTestCommands(program);
registerPrismaCommands(program);
registerAuthCommands(program);
registerUserCommands(program);
registerAllowlistCommands(program);
registerSettingsCommands(program);
registerHealthCommands(program);
registerConfigCommands(program);
registerStorageCommands(program);
registerSyncCommands(program);
registerBenchmarkCommands(program);
registerDataAgentCommands(program);
registerDoctorCommands(program);
registerAiUsageCommands(program);
registerHistoryCommands(program);

// Add help examples
program.addHelpText(
  'after',
  `
Examples:
  Development:
    $ app start              # Start all services
    $ app start --otel       # Start with observability
    $ app stop               # Stop all services
    $ app rebuild api        # Rebuild API service
    $ app logs api           # Follow API logs
    $ app status             # Show service status

  Testing:
    $ app test               # Run all tests
    $ app test api watch     # API tests in watch mode
    $ app test web ui        # Open Vitest UI

  Database:
    $ app prisma migrate     # Apply migrations
    $ app prisma seed        # Seed database
    $ app prisma studio      # Open Prisma Studio

  Authentication:
    $ app auth login         # Login via browser
    $ app auth whoami        # Show current user

  API:
    $ app health             # Check API health
    $ app users list         # List users
    $ app allowlist add      # Add to allowlist

  Configuration:
    $ app config show        # Show current config
    $ app config set-url     # Set API URL
    $ app config reset       # Reset to defaults

  Storage:
    $ app storage list       # List storage objects
    $ app storage upload     # Upload a file
    $ app storage download   # Get download URL
    $ app storage delete     # Delete an object

  Sync:
    $ app sync init ./folder # Initialize sync folder
    $ app sync run ./folder  # Sync files to cloud
    $ app sync status ./folder # Check sync status
    $ app sync reset ./folder  # Reset sync state

  Benchmarks:
    $ app benchmarks suites  # List suites and their state
    $ app benchmarks install --wait          # Install the built-in suite
    $ app benchmarks checks --wait           # Component checks (no chat model)
    $ app benchmarks run --arm model:<name> --control --estimate
    $ app benchmarks run --arm openai --category join_2 --wait
    $ app benchmarks show <id>               # Status and scorecard
    $ app benchmarks compare <id> --baseline <id>
    $ app benchmarks export <id> --format csv

  Data Agent diagnostics:
    $ app data-agent diagnostics show <chatId> <messageId>
    $ app data-agent diagnostics chat <chatId> --out chat.jsonl
    $ app data-agent diagnostics list --ontology <id> --outcome error
    $ app data-agent diagnostics export --ontology <id> --from 2026-01-01

  Ontology Doctor:
    $ app doctor run --ontology <id> --wait  # Check-up; exit 1 on a breaking finding
    $ app doctor run --ontology <id> --full --wait --fail-on degraded
    $ app doctor status --ontology <id>      # Latest verdict, next check-up
    $ app doctor history --ontology <id>
    $ app doctor report --ontology <id> --format md --out report.md

  AI usage:
    $ app ai-usage me                        # Your tokens today, your cap, the last 30 days
    $ app ai-usage summary --from 2026-12-01 # Everyone's tokens (administrator)
    $ app ai-usage export --detail calls --format json --out calls.json

  Change history:
    $ app history list --model <id>          # Versions, newest first (or --ontology <id>)
    $ app history show 48 --model <id>       # One version: changed and affected elements

  Interactive:
    $ app                    # Launch interactive menu
    $ app -i                 # Force interactive mode

Output:
  Colour is on in a terminal and off when piped, with NO_COLOR=1,
  TERM=dumb or --no-color. 24-bit colour needs COLORTERM=truecolor.

Documentation:
  See README.md for full documentation
`
);

// Parse arguments
const args = process.argv.slice(2);

// The brand banner above the top-level help only (not a command's).
if (isTopLevelHelp(args)) process.stdout.write(helpBanner(process.stdout, process.env, args));

// If no arguments or -i flag, show interactive menu
const menuArgs = args.filter((arg) => arg !== '--no-color' && arg !== '--utc');
if (menuArgs.length === 0 || menuArgs[0] === '-i' || menuArgs[0] === '--interactive') {
  // No command runs, so no hook does.
  setUtc(args.includes('--utc'));
  showMainMenu().catch((error) => {
    console.error('Error:', error.message);
    process.exit(1);
  });
} else {
  // Parse and execute command
  program.parse();
}
