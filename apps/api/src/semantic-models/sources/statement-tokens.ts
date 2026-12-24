/**
 * The tokens of a statement under every lexical reading its text allows: what
 * the second reading of a statement (`relation-tokens.ts`) starts from. Pure:
 * no I/O, no logging. In a file of its own because the SQL analysis of the
 * Data Agent reads statements this way too (#736).
 */
import { ruleVariants, tokenizeSqlSpans, type SqlDialect, type SqlTokenSpan } from '../../connections/drivers/read-only-sql';

/** A token of a statement with its place in the text (`end` exclusive). */
export type StatementToken = SqlTokenSpan;

/** The statement reads differently under two of the lexical rules its text could depend on. */
export class LexicalDisagreementError extends Error {
  constructor() {
    super('the statement reads differently depending on how its strings and comments are taken');
    this.name = 'LexicalDisagreementError';
  }
}

/**
 * The tokens of a statement, without its comments: a string or a quoted name
 * is one token, whatever it holds. For the second reading of a statement.
 *
 * The statement is read under every combination of lexical rules the
 * read-only validator tries (`ruleVariants`: backslash escapes in strings,
 * and the rules a dialect leaves open). The tokens are returned only when
 * every reading gives the same ones; else `LexicalDisagreementError` is
 * thrown, because what one reading takes for a string another takes for SQL.
 * Throws the tokenizer's error when no reading tokenizes it.
 */
export function statementTokens(sql: string, dialect: SqlDialect): StatementToken[] {
  let first: StatementToken[] | null = null;
  let shape = '';
  for (const rules of ruleVariants(sql, dialect)) {
    let tokens: StatementToken[];
    try {
      tokens = tokenizeSqlSpans(sql, rules).filter((t) => t.type !== 'comment');
    } catch (error) {
      if (first) throw new LexicalDisagreementError();
      // The first reading failed: another that succeeds disagrees with it
      for (const other of ruleVariants(sql, dialect).slice(1)) {
        try {
          tokenizeSqlSpans(sql, other);
        } catch {
          continue;
        }
        throw new LexicalDisagreementError();
      }
      throw error;
    }
    const own = tokens.map((t) => `${t.type}:${t.start}:${t.end}`).join(' ');
    if (!first) {
      first = tokens;
      shape = own;
    } else if (own !== shape) {
      throw new LexicalDisagreementError();
    }
  }
  return first ?? [];
}
