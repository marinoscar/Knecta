/**
 * From a recommended treatment to the one button that carries it out: a link
 * to the screen that has the action, an action of this page (rebuild, refresh
 * the stored values, run the check-up), the remap dialog or a copied text. The Doctor itself
 * changes nothing: each target keeps its own confirmation and its own
 * permission, and a reader without that permission gets no button.
 */
import type { ModelSources } from '../../../hooks/useModelSources';
import type { DoctorFinding, TreatmentOption } from '../../../services/ontologyDoctor';
import { addTablesLink, regenerateLink, type LinkedPlace } from '../../semantic-models/regeneration/regenerationLinks';
import { needsFullExamination, sameResultText } from './doctorFeatures';
import { evidenceText, joinNames, metricName, paramList, paramText } from './findingText';

export type DoctorAction = 'rebuild_ontology' | 'refresh_value_index' | 'rerun_checkup' | 'full_examination';

/** What the remap dialog opens with. */
export interface RemapRequest {
  /** The field's key in the semantic model (`orders.region`). */
  fieldKey: string;
  /** The source column that is gone. */
  column: string;
  /** The Doctor's rename candidate. */
  toColumn?: string;
}

export type TreatmentButton =
  | { kind: 'link'; label: string; to: string }
  | { kind: 'action'; label: string; action: DoctorAction }
  | { kind: 'remap'; label: string; remap: RemapRequest }
  | { kind: 'copy'; label: string; text: string };

export interface TreatmentTarget {
  /** null: there is nothing to press, or the reader may not. */
  button: TreatmentButton | null;
  /** The permission the reader lacks for it, in words; null when none is missing. */
  missing: string | null;
}

export interface TreatmentContext {
  ontologyId: string;
  /** Absent when the reader has no access to the semantic model: nothing then leads to it. */
  semanticModelId?: string;
  hasPermission: (permission: string) => boolean;
  /** The severity filter of the list, kept in the address so that Back returns to it. */
  severity?: string | null;
  /** The check-up on screen, when it is not the latest: links keep it, and no action is offered. */
  runId?: string | null;
  /** On the finding's own page: a link back to it would go nowhere. */
  onFindingPage?: boolean;
  /** The connection the finding names, in a model with several (#648); null or absent when it names none or it is not known. */
  connection?: { id: string; name: string; sourceKey: string } | null;
  /** The connections of the model, read once for all findings on the page and only when one names a connection. */
  sources?: ModelSources;
}

const PERMISSION_WORDS: Record<string, string> = {
  'semantic_models:write': 'edit semantic models',
  'semantic_models:generate': 'generate semantic models',
  'ontologies:write': 'edit ontologies',
  'connections:test': 'test connections',
};

/** The address of the Doctor tab, with its state. */
export function doctorPath(ontologyId: string, params: Record<string, string | null | undefined> = {}): string {
  const q = new URLSearchParams({ section: 'doctor' });
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return `/ontologies/${ontologyId}?${q.toString()}`;
}

/** A metric or relationship in the semantic model's review tab, with its panel open. */
export const elementPath = (modelId: string, tab: 'metrics' | 'relationships', key: string) =>
  `/semantic-models/${modelId}/${tab}?element=${encodeURIComponent(key)}`;

/** A dataset, or one of its fields, in the Datasets tab. */
export function datasetPath(modelId: string, dataset: string | null, field: string | null): string {
  if (!dataset) return `/semantic-models/${modelId}/datasets`;
  const q = new URLSearchParams({ dataset });
  if (field) q.set('field', field.startsWith(`${dataset}.`) ? field : `${dataset}.${field}`);
  return `/semantic-models/${modelId}/datasets?${q.toString()}`;
}

/**
 * Where the new tables of a finding are. The check names the source in the
 * evidence; the database is only in the subject's key
 * (`<source>/<database>:<schema>.*`), and only when the source has several.
 */
function placeOfNewTables({ evidence, subject }: DoctorFinding): LinkedPlace {
  const sourceKey = evidenceText(evidence, 'sourceKey') ?? undefined;
  const start = `${sourceKey}/`;
  const end = `:${subject.source}`;
  const named = sourceKey && subject.source && subject.key.startsWith(start) && subject.key.endsWith(end);
  return { sourceKey, database: named ? subject.key.slice(start.length, -end.length) || undefined : undefined };
}

export function treatmentTarget(option: TreatmentOption, finding: DoctorFinding, ctx: TreatmentContext): TreatmentTarget {
  const { ontologyId, semanticModelId: modelId = '' } = ctx;
  const { subject } = finding;
  const needs = (permission: string, button: TreatmentButton): TreatmentTarget => {
    if (modelId === '' && permission.startsWith('semantic_models:')) return { button: null, missing: null };
    return ctx.hasPermission(permission) ? { button, missing: null } : { button: null, missing: PERMISSION_WORDS[permission] ?? permission };
  };
  const free = (button: TreatmentButton | null): TreatmentTarget => ({ button, missing: null });
  // A past check-up is a record: nothing is run or changed from it, whoever reads it.
  const act = (label: string, action: DoctorAction): TreatmentTarget => (ctx.runId ? free(null) : needs('ontologies:write', { kind: 'action', label, action }));

  const dataset = paramText(option, 'dataset') ?? subject.dataset ?? null;
  // A column subject names the source column, which can differ from the field that reads it.
  const field = paramText(option, 'field') ?? finding.affects.fields[0]?.key ?? (subject.kind === 'field' ? subject.key : null);
  const concept = paramText(option, 'concept') ?? (subject.kind === 'concept' ? subject.key : (finding.concepts[0] ?? null));

  switch (option.action) {
    case 'remap_field': {
      // The finding's page shows the impact first; its button opens the remap dialog (OD.16).
      if (!ctx.onFindingPage) {
        return free({ kind: 'link', label: 'See impact and treatment', to: doctorPath(ontologyId, { severity: ctx.severity, run: ctx.runId, finding: finding.id }) });
      }
      // Several fields read the column, and a remap refuses a column that another field already uses, so
      // the dialog cannot treat them all: the person decides on the dataset's page, field by field.
      if (paramList(option, 'fields').length > 1) {
        return needs('semantic_models:write', { kind: 'link', label: 'Open the dataset', to: datasetPath(modelId, dataset, null) });
      }
      if (!dataset || !field) return needs('semantic_models:write', { kind: 'link', label: 'Open the datasets', to: datasetPath(modelId, dataset, null) });
      // A past check-up changes nothing: its button only leads to the field.
      if (ctx.runId) return needs('semantic_models:write', { kind: 'link', label: 'Open the field', to: datasetPath(modelId, dataset, field) });
      const fieldKey = field.startsWith(`${dataset}.`) ? field : `${dataset}.${field}`;
      return needs('semantic_models:write', {
        kind: 'remap',
        label: 'Review and apply remap',
        remap: { fieldKey, column: subject.field ?? fieldKey.slice(dataset.length + 1), toColumn: paramText(option, 'toColumn') ?? undefined },
      });
    }
    case 'remove_field':
    case 'edit_field':
      return needs('semantic_models:write', { kind: 'link', label: 'Open the field', to: datasetPath(modelId, dataset, field) });
    case 'remove_dataset':
    // #675: the query and the key of a dataset are edited on the dataset
    case 'edit_query':
    case 'choose_key':
      return needs('semantic_models:write', { kind: 'link', label: 'Open the dataset', to: datasetPath(modelId, dataset, null) });
    case 'edit_metric': {
      const key = paramText(option, 'metric') ?? (subject.kind === 'metric' ? subject.key : finding.affects.metrics[0]?.key);
      return needs('semantic_models:write', {
        kind: 'link',
        label: key ? `Edit ${metricName(key)}` : 'Open the metrics',
        to: key ? elementPath(modelId, 'metrics', key) : `/semantic-models/${modelId}/metrics`,
      });
    }
    case 'edit_model':
      return needs('semantic_models:write', { kind: 'link', label: 'Edit the semantic model', to: `/semantic-models/${modelId}/yaml` });
    case 'regenerate_datasets': {
      const datasets = paramList(option, 'datasets');
      const names = datasets.length > 0 ? datasets : dataset ? [dataset] : [];
      return needs('semantic_models:generate', {
        kind: 'link',
        label: names.length > 0 ? `Regenerate ${joinNames(names)}` : 'Open the datasets',
        to: regenerateLink(modelId, names),
      });
    }
    case 'add_tables': {
      const tables = paramList(option, 'tables');
      return needs('semantic_models:generate', { kind: 'link', label: tables.length === 1 ? 'Add the new table' : 'Add the new tables', to: addTablesLink(modelId, tables, placeOfNewTables(finding)) });
    }
    case 'review_relationship': {
      const affected = finding.affects.relationships;
      const key = paramText(option, 'relationship') ?? (subject.kind === 'relationship' ? subject.key : affected.length === 1 ? affected[0].key : null);
      return needs('semantic_models:write', {
        kind: 'link',
        label: key ? 'Review relationship' : 'Open the relationships',
        to: key ? elementPath(modelId, 'relationships', key) : `/semantic-models/${modelId}/relationships`,
      });
    }
    case 'rebuild_ontology':
      return act('Rebuild ontology', 'rebuild_ontology');
    case 'open_concept_mapping':
      return needs('ontologies:write', {
        kind: 'link',
        label: 'Open concept mapping',
        to: concept ? `/ontologies/${ontologyId}?${new URLSearchParams({ concept, tab: 'data' }).toString()}` : `/ontologies/${ontologyId}`,
      });
    case 'edit_verified_query':
    case 'revalidate_verified_query': {
      const id = paramText(option, 'queryId') ?? paramText(option, 'verifiedQueryId') ?? (subject.kind === 'verified_query' ? subject.key : null);
      const edit = option.action === 'edit_verified_query';
      const q = new URLSearchParams({ section: 'verified', ...(id ? { query: id, ...(edit ? { edit: '1' } : {}) } : {}) });
      return needs('ontologies:write', { kind: 'link', label: edit ? 'Edit verified query' : 'Open verified query', to: `/ontologies/${ontologyId}?${q.toString()}` });
    }
    case 'refresh_value_index':
      return act('Refresh stored values', 'refresh_value_index');
    case 'grant_read_access': {
      const text = paramText(option, 'statement');
      // A data lake has no GRANT: the text is then a sentence for its administrator.
      return free(text ? { kind: 'copy', label: /^\s*grant\s/i.test(text) ? 'Copy the grant statement' : 'Copy the request', text } : null);
    }
    case 'change_query_input': {
      // #677: the change is made in the warehouse or in the query; when the treatment names the dataset, its query is one click away
      const named = paramText(option, 'dataset');
      return named ? needs('semantic_models:write', { kind: 'link', label: 'Open the dataset', to: datasetPath(modelId, named, null) }) : free(null);
    }
    case 'test_connection':
      return needs('connections:test', {
        kind: 'link',
        label: ctx.connection ? `Open connection ${ctx.connection.name}` : 'Open connections',
        to: ctx.connection ? `/connections?${new URLSearchParams({ connection: ctx.connection.id }).toString()}` : '/connections',
      });
    case 'open_model_validation':
      return needs('semantic_models:write', { kind: 'link', label: 'Open the semantic model', to: `/semantic-models/${modelId}` });
    case 'rerun_checkup':
      if (sameResultText(finding)) return free(null);
      // A quick check-up repeats what only the full examination tests, so it is not offered for it.
      if (needsFullExamination(finding.code)) {
        return act('Run full examination', 'full_examination');
      }
      return act('Run check-up', 'rerun_checkup');
    default:
      return free(null);
  }
}
