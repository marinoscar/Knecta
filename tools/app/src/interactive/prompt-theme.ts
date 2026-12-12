import inquirer from 'inquirer';
import ListPrompt from 'inquirer/lib/prompts/list.js';
import ConfirmPrompt from 'inquirer/lib/prompts/confirm.js';
import InputPrompt from 'inquirer/lib/prompts/input.js';

import { GLYPHS, c } from '../utils/brand.js';
import { keyHints } from '../utils/output.js';

/**
 * Inquirer 9 in the Knecta look (the platform TUI menu): no "?" prefix, the
 * active choice as "❯ " in bold info colour and the others indented by two
 * spaces, dim separators, and the key hints under the list. Inquirer's own
 * list colours the whole selected row cyan and offers no theme option, so
 * the list prompt is replaced by a subclass that renders the rows itself.
 * Answers, keys and flows are inquirer's own.
 */

export const MENU_HINTS = ['↑↓ move', 'enter select', 'ctrl-c exit'] as const;

const CURSOR_HIDE = '\u001b[?25l';

interface Choice {
  type?: string;
  name?: unknown;
  short?: string;
  disabled?: unknown;
  line?: string;
  toString(): string;
}

interface Choices {
  forEach(fn: (choice: Choice, i: number) => void): void;
  getChoice(index: number): Choice;
  indexOf(choice: Choice): number;
  reduce<T>(fn: (acc: T, choice: Choice, i: number) => T, init: T): T;
}

/** The rows of a list prompt with the pointer on `pointer` (the index among selectable choices). */
export function renderListRows(choices: Choices, pointer: number): string {
  let output = '';
  let separatorOffset = 0;
  choices.forEach((choice, i) => {
    if (choice.type === 'separator') {
      separatorOffset++;
      output += `  ${c.dim(stripLine(choice))}\n`;
      return;
    }
    if (choice.disabled) {
      separatorOffset++;
      const reason = typeof choice.disabled === 'string' ? choice.disabled : 'Disabled';
      output += `  ${c.dim(`${String(choice.name)} (${reason})`)}\n`;
      return;
    }
    const selected = i - separatorOffset === pointer;
    output += selected
      ? `${c.infoBold(`${GLYPHS.pointer} ${String(choice.name)}`)}\n`
      : `  ${String(choice.name)}\n`;
  });
  return output.replace(/\n$/, '');
}

/** A separator's text: a dim rule instead of inquirer's own. */
function stripLine(choice: Choice): string {
  const text = String(choice.line ?? choice.toString()).replace(/\u001b\[[0-9;]*m/g, '');
  return /^[─\s-]*$/.test(text) ? GLYPHS.rule.repeat(14) : text;
}

type Ctor = new (...args: any[]) => any;

/**
 * Drops inquirer's green "?" unless the question sets its own prefix, and
 * applies other `defaults` the question leaves unset.
 */
function withoutPrefix<T extends Ctor>(Base: T, defaults: Record<string, unknown> = {}): T {
  return class extends Base {
    constructor(...args: any[]) {
      const [question, ...rest] = args;
      super({ prefix: '', ...defaults, ...question }, ...rest);
    }
  };
}

// A page of 12 rows shows every menu whole (inquirer's default is 7).
class BrandListPrompt extends withoutPrefix(ListPrompt as unknown as Ctor, { pageSize: 12 }) {
  render(): void {
    let message: string = this.getQuestion();
    if (this.status === 'answered') {
      message += c.info(this.opt.choices.getChoice(this.selected).short);
    } else {
      const choices = this.opt.choices as Choices;
      const rows = renderListRows(choices, this.selected);
      const index = choices.indexOf(choices.getChoice(this.selected));
      const position =
        choices.reduce((acc, choice, i) => {
          if (i > index) return acc;
          if (choice.type === 'separator' || typeof choice.name !== 'string') return acc + 1;
          return acc + choice.name.split('\n').length;
        }, 0) - 1;
      message += '\n' + this.paginator.paginate(rows, position, this.opt.pageSize);
      message += '\n\n' + keyHints(MENU_HINTS).join('\n');
    }
    message += CURSOR_HIDE;
    this.firstRender = false;
    this.screen.render(message);
  }
}

let installed = false;

/** Installs the themed prompts (once). */
export function installPromptTheme(): void {
  if (installed) return;
  installed = true;
  inquirer.registerPrompt('list', BrandListPrompt as never);
  inquirer.registerPrompt('confirm', withoutPrefix(ConfirmPrompt as unknown as Ctor) as never);
  inquirer.registerPrompt('input', withoutPrefix(InputPrompt as unknown as Ctor) as never);
}
