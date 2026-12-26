/**
 * The links of one relationship in a concept mapping (CH.19, #1214): where they
 * are, and putting one back without touching the rest. Pure.
 *
 * Link mappings are a tree: the top level finds the objects of the mapped
 * concept (the subject), and a deeper one those of a role. So a link is kept as
 * its branch: the object mappings above it, and itself.
 */
import { canonicalJson } from './business-edit';
import type { ConceptMapping, LinkMapping, ObjectMapping } from './business.types';

export interface RelationshipLink {
  /** From the subject down, one child per level. Only the last one names the relationship. */
  branch: LinkMapping;
  /** Its place in the list of each level. */
  at: number[];
}

/** A mapping names a relationship bare or as `Concept.relationship`. */
const names = (ref: string | undefined, concept: string, relationship: string) => ref === relationship || ref === `${concept}.${relationship}`;

export function linksOf(mapping: ConceptMapping, relationship: string): RelationshipLink[] {
  const found: RelationshipLink[] = [];
  const visit = (nodes: LinkMapping[], above: ObjectMapping[], at: number[]): void =>
    nodes.forEach((node, i) => {
      if (names(node.relationship, mapping.concept, relationship)) {
        const own: LinkMapping = { relationship: node.relationship, object_mapping: node.object_mapping };
        found.push({ branch: above.reduceRight((child, object_mapping) => ({ object_mapping, children: [child] }), own), at: [...at, i] });
      }
      visit(node.children ?? [], [...above, node.object_mapping], [...at, i]);
    });
  visit(mapping.link_mappings ?? [], [], []);
  return found;
}

/** Whether the objects of the concept are found with the relationship: such a use is no link of its own. */
const identifiesWith = (mapping: ConceptMapping, relationship: string): boolean =>
  [...(mapping.object_mappings ?? []), ...(mapping.link_mappings ?? []).map((l) => l.object_mapping)].some((om) =>
    (om.referent_mappings ?? []).some((r) => names(r.relationship, mapping.concept, relationship)),
  );

/** Whether the mapping ties the relationship to data, as `deriveStatus` sees it. */
export const usesRelationship = (mapping: ConceptMapping, relationship: string): boolean =>
  identifiesWith(mapping, relationship) || linksOf(mapping, relationship).length > 0;

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/**
 * `mapping` with a link that `before` had, in its old place; what the branch
 * needs above it is added when it is gone. Null when the subject of the link was
 * changed since: how the concept is found now is not how it was found then.
 */
export function withLink(mapping: ConceptMapping, { branch, at }: RelationshipLink, before: ConceptMapping): ConceptMapping | null {
  const now = mapping.link_mappings ?? [];
  const known = (node: LinkMapping) => (before.link_mappings ?? []).some((b) => same(b.object_mapping, node.object_mapping));
  if (!now.some((node) => same(node.object_mapping, branch.object_mapping)) && !now.every(known)) return null;
  return { ...mapping, link_mappings: put(now, branch, at) };
}

function put(nodes: LinkMapping[], branch: LinkMapping, [index, ...deeper]: number[]): LinkMapping[] {
  const child = branch.children?.[0];
  const isSame = (i: number) => i < nodes.length && same(nodes[i].object_mapping, branch.object_mapping);
  // The link itself takes only its own old place, where its name alone was removed
  const found = child ? [index, ...nodes.keys()].find(isSame) : isSame(index) && nodes[index].relationship === undefined ? index : undefined;
  if (found !== undefined) {
    const node = nodes[found];
    const next = child ? { ...node, children: put(node.children ?? [], child, deeper) } : { ...node, relationship: branch.relationship };
    return nodes.map((n, i) => (i === found ? next : n));
  }
  const added = [...nodes];
  added.splice(index, 0, branch);
  return added;
}
