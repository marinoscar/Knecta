import inquirer from 'inquirer';
import {
  prismaGenerate,
  prismaMigrate,
  prismaPush,
  prismaStudio,
  prismaSeed,
  prismaReset,
  isContainerRunning,
  getConnectionSummary,
} from '../commands/prisma.js';
import * as output from '../utils/output.js';

/**
 * Show the Prisma menu
 */
export async function showPrismaMenu(): Promise<void> {
  // Show connection target summary
  output.blank();
  output.dim(`  Target: ${getConnectionSummary()}`);

  // Check if container is running
  const running = await isContainerRunning();
  if (running) {
    output.success('  API container is running');
  } else {
    output.blank();
    output.warn('API container is not running.');
    output.info('Most Prisma commands require the API container to be running.');
    output.info('Start services with: app start');
  }

  while (true) {
    output.blank();

    const { action } = await inquirer.prompt([
      {
        type: 'list',
        name: 'action',
        message: output.frameHeader('Database'),
        choices: [
          {
            name: 'Generate Prisma client',
            value: 'generate',
          },
          {
            name: 'Apply migrations',
            value: 'migrate',
          },
          {
            name: 'Check migration status',
            value: 'status',
          },
          {
            name: 'Push schema (no migration)',
            value: 'push',
          },
          {
            name: 'Seed database',
            value: 'seed',
          },
          {
            name: 'Open Prisma Studio',
            value: 'studio',
          },
          {
            name: 'Reset database',
            value: 'reset',
          },
          new inquirer.Separator(),
          {
            name: 'Back',
            value: 'back',
          },
        ],
      },
    ]);

    if (action === 'back') {
      return;
    }

    switch (action) {
      case 'generate':
        await prismaGenerate();
        break;
      case 'migrate':
        await prismaMigrate();
        break;
      case 'status':
        await prismaMigrate('status');
        break;
      case 'push':
        await prismaPush();
        break;
      case 'seed':
        await prismaSeed();
        break;
      case 'studio':
        await prismaStudio();
        break;
      case 'reset':
        await prismaReset();
        break;
    }

    // Wait for user to press enter before showing menu again
    // (except for studio which is a long-running process)
    if (action !== 'studio') {
      await inquirer.prompt([
        {
          type: 'input',
          name: 'continue',
          message: 'Press Enter to continue...',
        },
      ]);
    }
  }
}
