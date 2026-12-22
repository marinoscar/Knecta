/**
 * Pure view model of the business graph (epic #202, BO.9).
 *
 * Turns a neighbourhood response (BO.7) into renderer elements: concept
 * cards, relationship nodes (three or more roles), group cards (large
 * fan-outs) and KPI pills, joined by link, role, loop and kpi edges. It sits
 * beside `graph/graphModel.ts` (the dataset graph) and shares nothing with it
 * but the element shape.
 *
 * No React, MUI or graph library here: types only, so every rule is unit
 * tested without a canvas.
 */
import type {
  MappingStatus,
  Multiplicity,
  Neighbourhood,
  NeighbourhoodConcept,
  NeighbourhoodRelationship,
  NeighbourhoodRole,
} from '../../../services/businessOntology';
import type { OntologyGraph } from '../../../types';

export type BusinessView = 'business' | 'mapping';
export type BusinessNodeKind = 'concept' | 'relationshipNode' | 'group' | 'kpi';
export type BusinessEdgeKind = 'link' | 'role' | 'loop' | 'kpi';

export interface BusinessElement {
  group: 'nodes' | 'edges';
  data: Record<string, unknown>;
  classes?: string;
}

export interface BusinessGraphOptions {
  view: BusinessView;
  /** KPI names per concept name (see `attachKpis`). */
  kpis?: Record<string, string[]>;
}

/** Label of each data status: colour is never the only signal. */
export const STATUS_LABELS: Record<MappingStatus, string> = {
  mapped: 'Mapped',
  partial: 'Partly mapped',
  conflicting: 'Sources disagree',
  none: 'No data yet',
};

/**
 * What a concept's status means, where its label alone misleads (#508): "No
 * data yet" is about the mapping, not about whether the tables hold rows.
 */
export const STATUS_HELP: Partial<Record<MappingStatus, string>> = {
  none: 'No dataset is mapped to this concept',
};

/** Built-in value types of Ossie: a role played by one is a value, never a card. */
export const BUILTIN_VALUE_TYPES = new Set(['String', 'Integer', 'Decimal', 'Float', 'Boolean', 'Date', 'DateTime']);

/** Flags shown on a card before "+N". */
export const MAX_FLAG_CHIPS = 2;

export const conceptId = (name: string) => `c:${name}`;
export const relationshipNodeId = (key: string) => `r:${key}`;
export const groupId = (id: string) => `g:${id}`;
export const kpiId = (concept: string, metric: string) => `k:${concept}:${metric}`;

const PLACEHOLDER = /\{([^}:]+)(?::([^}]+))?\}/g;
const ELLIPSIS = '\u2026';

/**
 * The words of a sentence pattern with every placeholder as "…", trimmed at
 * both ends: "{Well} belongs to {Field}" → "belongs to";
 * "{Operator} drilled {Well} with {Rig}" → "drilled … with …".
 */
export function verbPhrase(pattern: string): string {
  const placeholders = pattern.match(PLACEHOLDER)?.length ?? 0;
  let text = pattern.replace(PLACEHOLDER, ELLIPSIS).replace(/\s+/g, ' ').trim();
  text = text.replace(new RegExp(`^${ELLIPSIS}\\s*`), '');
  // A binary sentence reads as its verb alone; a longer one keeps "…" for the roles after it.
  if (placeholders <= 2) text = text.replace(new RegExp(`\\s*${ELLIPSIS}$`), '');
  return text.trim();
}

/** A sentence pattern with names in place of the placeholders ("Facility feeds Facility (downstream)"). */
export function fillSentence(pattern: string, displayName: (concept: string) => string): string {
  return pattern
    .replace(PLACEHOLDER, (_m, concept: string, role?: string) => {
      const name = displayName(concept.trim());
      return role ? `${name} (${role.trim()})` : name;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** A flag as a chip: "{Well} is offshore" → "Offshore"; "{Well} operated by us" → "Operated by us". */
export function flagLabel(flag: { name: string; verbalizes: string[] }): string {
  const phrase = flag.verbalizes[0] ? verbPhrase(flag.verbalizes[0]).replace(/^(is|are|has been)\s+/i, '') : '';
  const text = phrase || flag.name.replace(/[_-]+/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function lower(text: string): string {
  return text.toLowerCase();
}

/** The multiplicity in words, from the first sentence's verb. */
export function multiplicityText(
  multiplicity: Multiplicity,
  conceptNames: string[],
  verb: string,
): string {
  if (conceptNames.length < 2) return '';
  if (conceptNames.length > 2) {
    const last = conceptNames[conceptNames.length - 1];
    const others = conceptNames.slice(0, -1).map(lower);
    if (multiplicity === 'ManyToOne') return `For each ${others.join(' and ')}, at most one ${lower(last)}.`;
    return `Any number of ${conceptNames.map(lower).join(', ')} combinations.`;
  }
  const [a, b] = conceptNames.map(lower);
  if (multiplicity === 'ManyToOne') return `Each ${a} ${verb} at most one ${b}.`;
  if (multiplicity === 'OneToOne') return `Each ${a} ${verb} at most one ${b}, and each ${b} has at most one ${a}.`;
  return `Each ${a} ${verb} any number of ${b} (no limit either way).`;
}

function isValueRole(role: NeighbourhoodRole): boolean {
  return role.valueType === true || BUILTIN_VALUE_TYPES.has(role.concept);
}

function statusClass(status: MappingStatus | null | undefined, calculated: boolean): string {
  if (calculated) return 'status-calculated';
  return status ? `status-${status}` : 'status-unknown';
}

function conceptNode(concept: NeighbourhoodConcept, center: string, view: BusinessView): BusinessElement {
  const flags = (concept.flags ?? []).map(flagLabel);
  const status = concept.calculated ? null : (concept.status ?? null);
  const classes = ['concept', statusClass(status, concept.calculated)];
  if (concept.calculated) classes.push('calculated');
  if (concept.name === center) classes.push('center');
  if (concept.linkCount === 0) classes.push('unconnected');
  if (view === 'mapping') classes.push('mapping');
  return {
    group: 'nodes',
    data: {
      id: conceptId(concept.name),
      kind: 'concept',
      name: concept.name,
      title: concept.displayName || concept.name,
      description: concept.summary ?? '',
      domain: concept.domain,
      status,
      statusLabel: concept.calculated ? 'Calculated' : status ? STATUS_LABELS[status] : '',
      calculated: concept.calculated,
      flags: flags.slice(0, MAX_FLAG_CHIPS),
      moreFlags: Math.max(0, flags.length - MAX_FLAG_CHIPS),
      sources: concept.sources ?? [],
      unconnected: concept.linkCount === 0,
      center: concept.name === center,
      view,
      concept,
    },
    classes: classes.join(' '),
  };
}

function edgeClasses(kind: BusinessEdgeKind, rel: NeighbourhoodRelationship): string {
  const classes: string[] = [kind];
  if (rel.calculated) classes.push('calculated');
  if (rel.inheritedFrom) classes.push('inherited');
  classes.push(statusClass(rel.status, rel.calculated));
  return classes.join(' ');
}

function relationshipLabel(base: string, rel: NeighbourhoodRelationship, view: BusinessView): string {
  if (view !== 'mapping') return base;
  const status = rel.calculated ? 'Calculated' : rel.status ? STATUS_LABELS[rel.status] : '';
  return status ? `${base} \u00b7 ${status}` : base;
}

/**
 * Build the elements of a neighbourhood for the Business or Mapping view.
 * Nodes come first (concepts in response order, then relationship nodes,
 * groups and KPIs), edges after, so the drawing is the same on every load.
 */
export function buildBusinessElements(hood: Neighbourhood, opts: BusinessGraphOptions): BusinessElement[] {
  const { view } = opts;
  const byName = new Map(hood.concepts.map((c) => [c.name, c]));
  const displayName = (name: string) => byName.get(name)?.displayName || name;

  const nodes: BusinessElement[] = hood.concepts.map((c) => conceptNode(c, hood.center, view));
  const relNodes: BusinessElement[] = [];
  const edges: BusinessElement[] = [];
  const seen = new Set<string>();

  for (const rel of hood.relationships) {
    if (rel.kind !== 'link' || seen.has(rel.key)) continue;
    seen.add(rel.key);
    const roles = [...rel.roles].sort((a, b) => a.position - b.position);
    if (roles.length < 2) continue;
    const entityRoles = roles.filter((r) => !isValueRole(r));
    const valueRoles = roles.filter(isValueRole);
    const firstSentence = rel.verbalizes[0] ?? '';
    const verb = verbPhrase(firstSentence) || rel.key.split('.').pop() || '';
    const sentences = rel.verbalizes.map((p) => fillSentence(p, displayName));
    const common = {
      relationshipKey: rel.key,
      verb,
      sentences,
      multiplicity: rel.multiplicity,
      multiplicityText: multiplicityText(rel.multiplicity, roles.map((r) => displayName(r.concept)), verb),
      status: rel.calculated ? null : rel.status,
      calculated: rel.calculated,
      inheritedFrom: rel.inheritedFrom ?? null,
      relationship: rel,
    };
    const inView = entityRoles.filter((r) => byName.has(r.concept));

    // The same concept twice: a loop with the verb and the role name.
    if (roles.length === 2 && entityRoles.length === 2 && roles[0].concept === roles[1].concept) {
      if (!byName.has(roles[0].concept)) continue;
      const roleName = roles[1].roleName;
      const base = roleName ? `${verb} (${roleName})` : verb;
      edges.push({
        group: 'edges',
        data: {
          ...common,
          id: `e:${rel.key}`,
          kind: 'loop',
          source: conceptId(roles[0].concept),
          target: conceptId(roles[0].concept),
          roleName,
          label: relationshipLabel(base, rel, view),
        },
        classes: edgeClasses('loop', rel),
      });
      continue;
    }

    // Two concepts, no value: a line from the first role, labelled with the verb.
    if (roles.length === 2 && entityRoles.length === 2) {
      if (inView.length < 2) continue;
      edges.push({
        group: 'edges',
        data: {
          ...common,
          id: `e:${rel.key}`,
          kind: 'link',
          source: conceptId(roles[0].concept),
          target: conceptId(roles[1].concept),
          label: relationshipLabel(verb, rel, view),
        },
        classes: edgeClasses('link', rel),
      });
      continue;
    }

    // Three or more roles (or values among them): a relationship node joined to each concept.
    if (inView.length === 0) continue;
    const pillId = relationshipNodeId(rel.key);
    const values = valueRoles.map((r) => r.roleName || displayName(r.concept));
    const second = [`${entityRoles.length} ${entityRoles.length === 1 ? 'concept' : 'concepts'}`, ...values].join(' \u00b7 ');
    relNodes.push({
      group: 'nodes',
      data: {
        ...common,
        id: pillId,
        kind: 'relationshipNode',
        title: relationshipLabel(verb, rel, view),
        subtitle: second,
        valueRoles: values,
      },
      classes: ['relationshipNode', rel.calculated ? 'calculated' : '', rel.inheritedFrom ? 'inherited' : '', statusClass(rel.status, rel.calculated)]
        .filter(Boolean)
        .join(' '),
    });
    for (const role of inView) {
      const owner = role.position === 0;
      edges.push({
        group: 'edges',
        data: {
          ...common,
          id: `e:${rel.key}:${role.position}`,
          kind: 'role',
          source: owner ? conceptId(role.concept) : pillId,
          target: owner ? pillId : conceptId(role.concept),
          roleName: role.roleName,
          owner,
          label: role.roleName ?? '',
        },
        classes: `${edgeClasses('role', rel)}${owner ? ' owner' : ''}`,
      });
    }
  }

  // Large fan-outs: one dashed group card, expanded on click.
  const groupNodes: BusinessElement[] = [];
  for (const group of hood.groups) {
    if (!byName.has(group.around)) continue;
    const id = groupId(group.id);
    groupNodes.push({
      group: 'nodes',
      data: { id, kind: 'group', groupId: group.id, title: group.label, count: group.count, around: group.around, relationshipKey: group.relationshipKey },
      classes: 'group',
    });
    edges.push({
      group: 'edges',
      data: { id: `e:${id}`, kind: 'link', source: conceptId(group.around), target: id, label: '', group: true },
      classes: 'link group-edge',
    });
  }

  // KPIs: accent pills attached to the concept they are measured on.
  const kpiNodes: BusinessElement[] = [];
  for (const concept of hood.concepts) {
    for (const metric of opts.kpis?.[concept.name] ?? []) {
      const id = kpiId(concept.name, metric);
      kpiNodes.push({ group: 'nodes', data: { id, kind: 'kpi', title: metric, concept: concept.name }, classes: 'kpi' });
      edges.push({ group: 'edges', data: { id: `e:${id}`, kind: 'kpi', source: conceptId(concept.name), target: id, label: '' }, classes: 'kpi' });
    }
  }

  return [...nodes, ...relNodes, ...groupNodes, ...kpiNodes, ...edges];
}

/**
 * KPIs per concept, through the mapping: metric → dataset (USES edges of the
 * physical graph) → concept (its mapped `sources`). A dataset mapped by
 * several concepts gives the KPI to the first of them that names the dataset
 * first among its sources, else to the first in order. A metric that uses
 * several datasets goes to the owner of the first one that has an owner, so
 * every KPI is drawn once.
 */
export function attachKpis(concepts: NeighbourhoodConcept[], graph: OntologyGraph | null | undefined): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  if (!graph) return result;
  const datasetName = new Map<string, string>();
  const metricName = new Map<string, string>();
  for (const node of graph.nodes ?? []) {
    if (node.label === 'Dataset') datasetName.set(node.id, node.name);
    if (node.label === 'Metric') metricName.set(node.id, String(node.properties?.label ?? '') || node.name);
  }
  const ownerOf = (dataset: string): string | undefined => {
    const primary = concepts.find((c) => c.sources?.[0] === dataset);
    return (primary ?? concepts.find((c) => c.sources?.includes(dataset)))?.name;
  };
  const added = new Set<string>();
  for (const edge of graph.edges ?? []) {
    if (edge.type !== 'USES') continue;
    const metric = metricName.get(edge.source);
    const dataset = datasetName.get(edge.target);
    if (!metric || !dataset) continue;
    const owner = ownerOf(dataset);
    if (!owner || added.has(edge.source)) continue;
    added.add(edge.source);
    (result[owner] ??= []).push(metric);
  }
  return result;
}

export interface BusinessCounts {
  concepts: number;
  relationships: number;
  kpis: number;
  status: Record<MappingStatus, number>;
  calculated: number;
}

/** Count what is drawn: concept cards, relationships (lines, loops and nodes), KPIs, statuses. */
export function countBusinessElements(elements: BusinessElement[]): BusinessCounts {
  const counts: BusinessCounts = { concepts: 0, relationships: 0, kpis: 0, status: { mapped: 0, partial: 0, conflicting: 0, none: 0 }, calculated: 0 };
  const relKeys = new Set<string>();
  for (const el of elements) {
    const kind = el.data.kind;
    if (kind === 'concept') {
      counts.concepts += 1;
      if (el.data.calculated) counts.calculated += 1;
      const status = el.data.status as MappingStatus | null;
      if (status) counts.status[status] += 1;
    } else if (kind === 'kpi' && el.group === 'nodes') {
      counts.kpis += 1;
    } else if (typeof el.data.relationshipKey === 'string' && (kind === 'link' || kind === 'loop' || kind === 'relationshipNode')) {
      relKeys.add(el.data.relationshipKey);
    }
  }
  counts.relationships = relKeys.size;
  return counts;
}

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

/** The toolbar count text of a view. */
export function businessCountText(counts: BusinessCounts, view: BusinessView, truncated = false): string {
  const parts =
    view === 'mapping'
      ? [
          `${counts.status.mapped} mapped`,
          `${counts.status.partial} partial`,
          `${counts.status.conflicting} conflicting`,
          `${counts.status.none} no data`,
        ]
      : [
          plural(counts.concepts, 'concept'),
          plural(counts.relationships, 'relationship'),
          ...(counts.kpis > 0 ? [plural(counts.kpis, 'KPI')] : []),
        ];
  if (truncated) parts.push('more not shown');
  return parts.join(' \u00b7 ');
}

export type BusinessLegendKey =
  | 'concept'
  | 'calculated'
  | 'kpi'
  | 'relationship'
  | 'calculatedLink'
  | 'inherited'
  | 'relationshipNode'
  | 'group'
  | `status-${MappingStatus}`;

export interface BusinessLegendEntry {
  key: BusinessLegendKey;
  label: string;
  /** What the entry means, shown as its tooltip. */
  help?: string;
}

const LEGEND_ORDER: BusinessLegendEntry[] = [
  { key: 'concept', label: 'Business concept' },
  { key: 'calculated', label: 'Calculated concept' },
  { key: 'kpi', label: 'KPI' },
  { key: 'relationship', label: 'Relationship' },
  { key: 'relationshipNode', label: 'Relationship of 3 or more' },
  { key: 'calculatedLink', label: 'Calculated relationship' },
  { key: 'inherited', label: 'Inherited relationship' },
  { key: 'group', label: 'Group' },
  { key: 'status-mapped', label: STATUS_LABELS.mapped },
  { key: 'status-partial', label: STATUS_LABELS.partial },
  { key: 'status-conflicting', label: STATUS_LABELS.conflicting },
  { key: 'status-none', label: STATUS_LABELS.none, help: STATUS_HELP.none },
];

/** Legend entries for what is drawn, in a fixed order. */
export function businessLegendEntries(elements: BusinessElement[]): BusinessLegendEntry[] {
  const present = new Set<string>();
  for (const el of elements) {
    const kind = el.data.kind;
    const classes = String(el.classes ?? '').split(' ');
    if (kind === 'concept') {
      present.add(el.data.calculated ? 'calculated' : 'concept');
      if (el.data.status) present.add(`status-${String(el.data.status)}`);
    } else if (kind === 'kpi') present.add('kpi');
    else if (kind === 'group') present.add('group');
    else if (kind === 'relationshipNode') present.add('relationshipNode');
    else if ((kind === 'link' || kind === 'loop' || kind === 'role') && !el.data.group) {
      if (classes.includes('calculated')) present.add('calculatedLink');
      else if (classes.includes('inherited')) present.add('inherited');
      else if (kind !== 'role') present.add('relationship');
    }
  }
  return LEGEND_ORDER.filter((entry) => present.has(entry.key));
}
