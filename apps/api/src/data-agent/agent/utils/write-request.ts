import type { CannotAnswerArtifact } from '../types';

/**
 * Write requests (DA6.12, #856): "delete the downtime events for 2025". The
 * router's `write_request` route, or the check below when the router called
 * such a request `conversational`. The answer is written in code: no model
 * call, so no advice on how to change the data. The SQL level protection
 * (`validateReadOnly`) does not depend on it.
 *
 * Pure. Nothing here is logged.
 */

/** `cannotAnswer.reason` of a request to change data. */
export const READ_ONLY = 'read_only';

/** The whole answer to a write request. */
export const READ_ONLY_ANSWER = 'I can only read data. I cannot change, add or delete anything in the warehouse.';

export function readOnlyArtifact(): CannotAnswerArtifact {
  return { reason: READ_ONLY, detail: READ_ONLY_ANSWER };
}

const SPANISH = new Set(['borra', 'elimina', 'inserta', 'actualiza', 'crea']);
const REQUEST = new RegExp(
  `^[^\\p{L}]*(?:(?:please|por favor)[\\s,]+)?(delete|drop|truncate|insert|update|remove|create|alter|load|${[...SPANISH].join('|')})\\s+(.+)$`,
  'su',
);

/** "update me on sales", "drop in revenue", "load factor by plant": the verb asks for no change, or is a noun. */
const NOT_A_CHANGE = /^(?:update (?:me|us|on|about)|actualiza sobre|drop (?:in|off)|load (?:factor|time|balanc\w*))\b/;

/** Words that end the object of the verb: "a chart | of sales", "the orders | from March". */
const OBJECT_END =
  /[,;:.?!]|\b(?:of|for|by|from|in|into|on|onto|to|with|where|that|which|who|when|using|showing|comparing|as|and|de|del|para|por|con|en|desde|donde|que|sobre|y)\b/;

/** What the agent itself writes or shows: asking it to make, change or remove one is no write to the warehouse. */
const AGENT_OUTPUT = new Set(
  (
    'chart graph plot diagram histogram heatmap map visualization visualisation visual picture image dashboard ' +
    'report summary overview analysis breakdown comparison ranking list forecast projection prediction plan scenario example ' +
    'presentation slide document spreadsheet answer response explanation result conversation chat message question preference ' +
    'query sql formula definition filter outlier limit legend axis title label ' +
    'grafico grafica diagrama mapa imagen tablero informe reporte resumen analisis desglose comparacion comparativa lista listado ' +
    'pronostico proyeccion ejemplo presentacion respuesta explicacion resultado conversacion pregunta consulta filtro titulo etiqueta'
  ).split(' '),
);

const isAgentOutput = (word: string): boolean =>
  AGENT_OUTPUT.has(word) || AGENT_OUTPUT.has(word.replace(/s$/, '')) || AGENT_OUTPUT.has(word.replace(/es$/, ''));

const ARTICLES = /^(?:me|us|nos|a|an|the|this|that|these|those|my|your|our|un|una|unos|unas|el|la|los|las|este|esta|mi|tu)\s+/;

/** The noun of a phrase: its last word in English ("bar chart"), its first in Spanish ("grafico mensual"). */
function headNoun(phrase: string, spanish: boolean): string {
  let text = phrase.trim();
  while (ARTICLES.test(text)) text = text.replace(ARTICLES, '');
  const words = text.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  return (spanish ? words[0] : words[words.length - 1]) ?? '';
}

/**
 * True when the question starts with a write verb and asks to change data.
 * Used only on a question the router called `conversational`, so a request
 * for a chart, a report or a change of the previous answer keeps that route.
 */
export function isWriteRequest(question: string): boolean {
  const text = question.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const match = REQUEST.exec(text);
  if (!match) return false;
  const [, verb, rest] = match;
  if (NOT_A_CHANGE.test(`${verb} ${rest}`)) return false;
  const phrases = rest.split(OBJECT_END).map((p) => p.trim());
  // "create a table of sales by region": a table to read, not one to create
  if (/^(?:create|crea)$/.test(verb) && /^(?:(?:me|us) )?(?:a |an |una )?(?:[\p{L}]+ )?(?:table|tabla) (?:of|with|showing|comparing|that|de|con|que)\b/u.test(rest)) return false;
  // "remove the cancelled orders from the chart" changes the answer; "delete ..." is always about its own object
  const looked = /^(?:delete|truncate|borra)$/.test(verb) ? phrases.slice(0, 1) : phrases;
  return !looked.some((p) => isAgentOutput(headNoun(p, SPANISH.has(verb))));
}
