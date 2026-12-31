/**
 * The treatment of a finding as numbered steps (OD.9): the recommended action
 * first, then what has to follow it, derived in code from the action. A
 * change of the semantic model reaches the Data Agent only after a rebuild,
 * and a finding closes only when a check-up no longer sees it. No step runs by
 * itself: each has its own button, and `treatmentTarget` decides what it does.
 */
import type { DoctorFinding, TreatmentAction, TreatmentOption } from '../../../services/ontologyDoctor';
import { needsFullExamination, sameResultText } from './doctorFeatures';
import { evidenceText, joinNames, metricName, paramList, paramText, plural, treatmentText } from './findingText';
import { kindWord } from '../../shell/flowText';

export interface TreatmentStep {
  id: 'treat' | 'prove' | 'rebuild' | 'confirm';
  title: string;
  body: string;
  /** The button of the step comes from this action. */
  option: TreatmentOption;
}

/** The semantic model is another one afterwards, so the ontology built from it is out of date. */
const CHANGES_MODEL: ReadonlySet<TreatmentAction> = new Set<TreatmentAction>([
  'remap_field',
  'remove_field',
  'remove_dataset',
  'edit_field',
  'edit_metric',
  'edit_model',
  'edit_query',
  'choose_key',
  'regenerate_datasets',
  'add_tables',
  'open_model_validation',
]);

/** The relationships that use the treated fields stay, on other data. */
const KEEPS_RELATIONSHIPS: ReadonlySet<TreatmentAction> = new Set<TreatmentAction>(['remap_field', 'regenerate_datasets']);

/** "the field region", "the fields a and b"; the fallback when the treatment names none. */
function named(o: TreatmentOption, one: string, many: string, fallback: string | null | undefined): string {
  const list = paramList(o, many);
  const names = list.length > 0 ? list : [paramText(o, one) ?? fallback].filter((n): n is string => !!n);
  return names.length === 0 ? `the ${kindWord(one)}` : `the ${kindWord(names.length === 1 ? one : many)} ${joinNames(names)}`;
}

const dependents = (o: TreatmentOption) => Number(paramText(o, 'dependents') ?? 0) || 0;

/**
 * A stored check that ended without a result: checking again helps after a lost
 * connection, a timeout or a denied permission, and not for the reasons here.
 */
const PROOF_REPEATS: ReadonlySet<string> = new Set(['no_rows', 'target_not_unique', 'dense_integer_keys', 'no_decoy_columns', 'unsupported_engine', 'column_missing', 'sample_too_small', 'unsupported_type', 'unknown_source']);
const FORMULA_REPEATS: ReadonlySet<string> = new Set(['dry_run_not_built', 'no_expression', 'parse_error']);

function storedProofBody(f: DoctorFinding): string {
  const again = PROOF_REPEATS.has(String(f.evidence.reason))
    ? 'Its proof gives the same result until the data or its columns change. Correct its columns, or keep it if you know the join is right.'
    : 'Run its proof again, or keep it if you know the join is right.';
  return `${again} If you keep it, the finding stays open; you can acknowledge it. After a correction, rebuild the ontology.`;
}

function storedMetricBody(f: DoctorFinding): string {
  const reason = String(f.evidence.reason);
  if (reason === 'dry_run_disabled') return 'Checking it again helps only after an administrator switches the dry run on. A full examination tests it either way.';
  if (reason === 'cross_source_metric') return 'It uses tables of several connections, so its check gives the same result every time. Check by hand that its formula is right.';
  if (FORMULA_REPEATS.has(reason)) return 'Its check gives the same result until its formula, or a relationship it needs, is corrected. Then check it again on the same screen.';
  return 'Check it again on its screen, or correct its formula.';
}

/** Title and explanation of an action as a step; the button follows them. */
function actionText(o: TreatmentOption, f: DoctorFinding, connectionName?: string): Pick<TreatmentStep, 'title' | 'body'> {
  const field = named(o, 'field', 'fields', f.affects.fields[0]?.name ?? (f.subject.kind === 'field' ? f.subject.field : null));
  const dataset = named(o, 'dataset', 'datasets', f.subject.dataset);
  const source = connectionName ?? evidenceText(f.evidence, 'sourceKey');
  switch (o.action) {
    case 'remap_field':
      return {
        title: `Point ${field} at ${paramText(o, 'toColumn') ?? 'its new column'}`,
        body: 'Do this if the column was renamed. The name and meaning of the field stay as they are.',
      };
    case 'remove_field': {
      const n = dependents(o);
      return {
        title: `Remove ${field}`,
        body: `Or change the column behind ${paramList(o, 'fields').length > 1 ? 'them' : 'it'}.${n > 0 ? ` ${plural(n, 'element depends', 'elements depend')} on it: change ${n === 1 ? 'it' : 'them'} first.` : ''}`,
      };
    }
    case 'remove_dataset':
      return { title: `Remove ${dataset}`, body: 'Or restore the table in the warehouse.' };
    case 'edit_field':
      return { title: `Correct ${field}`, body: 'Its formula has to name columns that exist.' };
    case 'edit_metric': {
      const key = paramText(o, 'metric') ?? (f.subject.kind === 'metric' ? f.subject.key : null);
      if (f.code === 'metric_check_inconclusive') return { title: key ? `Check the metric ${metricName(key)} again` : 'Check the metric again', body: storedMetricBody(f) };
      // Whether 0 is right there is for a person to say, so it may well end here (#883)
      if (f.code === 'metric_null_for_groups') {
        return { title: `Decide what ${key ? `the metric ${metricName(key)}` : 'the metric'} shows for an empty group`, body: `${treatmentText(o, f)} The next steps are only for a changed formula.` };
      }
      return { title: key ? `Correct the metric ${metricName(key)}` : 'Correct the metric', body: 'Change its formula, then check it again on the same screen.' };
    }
    case 'edit_query':
      return { title: `Edit the query of ${dataset}`, body: 'Change the query so that it is read-only and runs, test it, then save.' };
    case 'choose_key':
      return { title: `Choose a primary key for ${dataset}`, body: 'The key has to be unique and never empty in the result of the query. Or change the query so that it returns one row per key.' };
    case 'edit_model':
      if (f.code === 'query_new_column') return { title: 'Add a field', body: 'Do this if the business needs questions about the new column.' };
      if (f.code === 'query_column_type_changed') return { title: 'Correct the type of the field', body: 'Or change the query so that the column has the type it had.' };
      if (f.code === 'table_unreadable') {
        return { title: `State the connection of ${dataset}`, body: 'The semantic model reads several connections and does not say which one holds this table.' };
      }
      return { title: 'Correct the semantic model', body: 'A relationship or key names something that does not exist.' };
    case 'regenerate_datasets':
      return {
        title: `Regenerate ${dataset}`,
        body: f.code === 'new_column' ? 'Do this if the business needs questions about it. What you accepted or edited is kept.' : 'Its fields, and what uses them, are described and checked again. What you accepted or edited is kept.',
      };
    case 'add_tables':
      return { title: paramList(o, 'tables').length === 1 ? 'Add the new table' : 'Add the new tables', body: 'Do this if the business needs questions about it.' };
    case 'review_relationship': {
      const key = paramText(o, 'relationship') ?? (f.subject.kind === 'relationship' ? f.subject.key : null);
      return {
        title: key ? `Review the relationship ${key}` : 'Review the relationship',
        body:
          f.code === 'relationship_check_inconclusive'
            ? storedProofBody(f)
            : 'Keep it and accept the caveat, correct its columns, or ask the data owner about the rows. After a correction, rebuild the ontology.',
      };
    }
    case 'rebuild_ontology':
      return { title: 'Rebuild the ontology', body: 'It is built again from the semantic model. Chats, preferences and business concepts are kept.' };
    case 'open_concept_mapping': {
      const concept = named(o, 'concept', 'concepts', f.subject.kind === 'concept' ? f.subject.key : f.concepts[0]);
      return { title: `Map ${concept} to other data`, body: 'Or leave it until the data returns. The definition is kept.' };
    }
    case 'edit_verified_query':
      return { title: 'Correct the verified query', body: 'Change its SQL, or delete the query.' };
    case 'revalidate_verified_query':
      return { title: 'Validate the verified query again', body: 'Change its SQL if it still fails.' };
    case 'refresh_value_index':
      return { title: 'Refresh the stored values', body: 'It runs in the background and can take a few minutes.' };
    case 'grant_read_access': {
      const statement = paramText(o, 'statement');
      return {
        title: 'Ask for read access',
        body: `Send the request to the warehouse administrator. Knecta never runs it.${statement?.includes('<role>') ? ' Replace <role> with the role Knecta uses.' : ''}`,
      };
    }
    case 'test_connection':
      return { title: `Test the connection${source ? ` ${source}` : ''}`, body: 'Correct its settings if the test fails.' };
    case 'open_model_validation':
      return { title: 'Validate the semantic model', body: 'Choose “Validate against Ossie” to see each problem, and correct it.' };
    default:
      return { title: 'What to do', body: treatmentText(o, f) };
  }
}

function proveStep(f: DoctorFinding): TreatmentStep {
  const keys = f.affects.relationships.map((r) => r.key);
  const single = keys.length === 1;
  return {
    id: 'prove',
    title: single ? 'Prove the relationship again' : `Prove the ${keys.length} relationships again`,
    body: `Open ${single ? keys[0] : 'each one'} and choose “Run the proof again”. It confirms that the join still matches.`,
    option: { action: 'review_relationship', params: single ? { relationship: keys[0] } : {} },
  };
}

function rebuildStep(f: DoctorFinding): TreatmentStep {
  const queries = f.affects.verifiedQueries.length;
  return {
    id: 'rebuild',
    title: 'Rebuild the ontology',
    body: `Brings the graph up to date with the model.${
      queries > 0 ? ` It also tests the verified queries and disables any that fail, so correct the SQL of the ${queries === 1 ? 'affected one' : `${queries} affected ones`} first.` : ''
    }`,
    option: { action: 'rebuild_ontology', params: {} },
  };
}

function confirmStep(f: DoctorFinding, first: TreatmentAction): TreatmentStep {
  const option: TreatmentOption = { action: 'rerun_checkup', params: {} };
  if (needsFullExamination(f.code)) {
    return {
      id: 'confirm',
      title: 'Run a full examination to confirm',
      body: 'Only a full examination tests this again. It runs read-only queries on your warehouse.',
      option,
    };
  }
  const dataset = f.subject.dataset;
  const stays = f.code === 'table_removed' && first === 'open_concept_mapping';
  return {
    id: 'confirm',
    title: 'Run a check-up to confirm',
    body: `The finding closes only when a check-up no longer sees it.${
      stays ? ` It stays open while ${dataset ? `the table ${dataset}` : 'the table'} is in the model and its table is not in the warehouse.` : ''
    }`,
    option,
  };
}

/** The steps of the recommended treatment; [] when there is nothing to do. `connectionName`: of the connection the finding names, when it is known. */
export function treatmentSteps(f: DoctorFinding, connectionName?: string): TreatmentStep[] {
  const { action, params } = f.treatment;
  if (action === 'none') return [];
  const option: TreatmentOption = { action, params };
  // The check-up is the treatment: nothing follows it.
  if (action === 'rerun_checkup') {
    const instead = sameResultText(f);
    if (instead) return [{ id: 'treat', title: 'What to do', body: instead, option }];
    const full = needsFullExamination(f.code);
    return [{ id: 'treat', title: full ? 'Run the full examination again' : 'Run the check-up again', body: full ? confirmStep(f, action).body : 'This part could not be checked last time.', option }];
  }
  return [
    { id: 'treat', ...actionText(option, f, connectionName), option },
    ...(KEEPS_RELATIONSHIPS.has(action) && f.affects.relationships.length > 0 ? [proveStep(f)] : []),
    ...(CHANGES_MODEL.has(action) ? [rebuildStep(f)] : []),
    confirmStep(f, action),
  ];
}

/** What to do after one of the other options, when it changes the model; null when nothing follows. */
export function afterOptionsText(f: DoctorFinding): string | null {
  return f.treatment.alternatives.some((o) => CHANGES_MODEL.has(o.action)) ? 'After another option, also rebuild the ontology and run a check-up.' : null;
}
