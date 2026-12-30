// The path from a connection to an answer (#1508), in one table: what each part is
// called, the question it answers and one sentence about it. The page headers, the
// empty lists and home read it, so that the parts are told apart the same way.
// And the one word a person reads for a dataset of a semantic model: "table".

export interface FlowPart {
  name: string;
  /** The question the part answers. */
  question: string;
  /** What it holds, in one sentence. */
  sentence: string;
  /** The step after it, for an empty list. */
  next: string;
}

export const FLOW = {
  connection: {
    name: 'Connections',
    question: 'Where is the data?',
    sentence: 'The databases and file stores Knecta may read.',
    next: 'Then make a semantic model of what is in a connection.',
  },
  semanticModel: {
    name: 'Semantic models',
    question: 'What is in the data?',
    sentence: 'The tables, fields, joins and metrics Knecta can query.',
    next: 'Make one from a connection, then build an ontology on it.',
  },
  ontology: {
    name: 'Ontologies',
    question: 'What does the business mean?',
    sentence: 'The concepts people talk about, and the data that holds them.',
    next: 'Create one from a semantic model or from the business, then ask it a question.',
  },
  dataAgent: {
    name: 'Data Agent',
    question: 'What do you want to know?',
    sentence: 'Ask in plain words and get an answer from your data.',
    next: 'Ask a question.',
  },
} as const satisfies Record<string, FlowPart>;

/** The subtitle of a part's page: its question and its sentence. */
export const flowSubtitle = (part: FlowPart): string => `${part.question} ${part.sentence}`;

const WORDS: Record<string, string> = { dataset: 'table', datasets: 'tables' };

/** A kind of element as a person reads it: the code `dataset` is a "table". */
export const kindWord = (kind: string): string => WORDS[kind] ?? kind;
