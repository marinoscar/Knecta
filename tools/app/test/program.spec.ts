import { describe, expect, it, jest } from '@jest/globals';
import { Command } from 'commander';

/** The program as `app` runs it (src/index.ts), with every command registered. */
describe('the real program (src/index.ts)', () => {
  it('lists ai-usage and history in its help, and ai-usage lists its three commands', async () => {
    let program: Command | undefined;
    jest.spyOn(Command.prototype, 'parse').mockImplementation(function (this: Command) {
      program = this;
      return this;
    });
    const argv = process.argv;
    // A command, so that the program parses instead of opening the menu
    process.argv = ['node', 'app', 'ai-usage'];
    try {
      await import('../src/index.js');
    } finally {
      process.argv = argv;
    }

    expect(program!.helpInformation()).toMatch(/^\s+ai-usage\s/m);
    const help = program!.commands.find((command: Command) => command.name() === 'ai-usage')!.helpInformation();
    for (const name of ['me', 'summary', 'export']) expect(help).toMatch(new RegExp(`^\\s+${name}\\s`, 'm'));

    expect(program!.helpInformation()).toMatch(/^\s+history\s/m);
  });
});
