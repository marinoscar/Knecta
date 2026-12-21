import { Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { WORDLIST_TEXT } from './data/wordlist';
import { PasswordSettingsService } from './password-settings.service';
import { checkPasswordPolicy, PASSWORD_MAX_LENGTH } from './password-policy';

let words: string[] | null = null;

function wordlist(): string[] {
  if (!words) words = WORDLIST_TEXT.split('\n').filter(Boolean);
  return words;
}

/** Words in a generated password (more are added only to reach minLength). */
export const GENERATED_WORDS = 4;
/** The number appended to the words: 0-9999, written with four digits. */
export const GENERATED_NUMBER_RANGE = 10_000;

/** Entropy of a generated password in bits (about 65 with the EFF list). */
export function generatedPasswordEntropyBits(wordCount = GENERATED_WORDS): number {
  return wordCount * Math.log2(wordlist().length) + Math.log2(GENERATED_NUMBER_RANGE);
}

/**
 * Builds "word-word-word-word-1234" from the server's cryptographic random
 * source (`crypto.randomInt`): four words of the EFF large list (about 12.9
 * bits each) and a four-digit number, about 65 bits. When the policy's
 * minimum length is longer, words are added until it is met.
 */
export function generatePassword(minLength = 0): string {
  const list = wordlist();
  const parts: string[] = [];
  const number = String(randomInt(GENERATED_NUMBER_RANGE)).padStart(4, '0');
  const build = () => [...parts, number].join('-');
  while (parts.length < GENERATED_WORDS || build().length < minLength) {
    parts.push(list[randomInt(list.length)]);
  }
  const result = build();
  if (result.length <= PASSWORD_MAX_LENGTH) return result;
  // Only with minLength close to 128: cut the words, keep the number.
  return `${parts.join('-').slice(0, PASSWORD_MAX_LENGTH - number.length - 1)}-${number}`;
}

/**
 * Generates a password that passes the current policy. Nothing is stored and
 * the value is never logged.
 */
@Injectable()
export class PasswordGenerator {
  constructor(private readonly settings: PasswordSettingsService) {}

  async generate(): Promise<string> {
    const settings = await this.settings.get();
    const minLength = Math.min(settings.minLength, PASSWORD_MAX_LENGTH);
    for (let i = 0; i < 10; i++) {
      const candidate = generatePassword(minLength);
      if (checkPasswordPolicy(candidate, settings).ok) return candidate;
    }
    // Unreachable in practice: a generated phrase is never on the list.
    throw new Error('Could not generate a password that passes the policy');
  }
}
