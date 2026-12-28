/**
 * Editing the domains of an ontology (SMQ.21, #1292): Add domain, the
 * menu of a domain (Rename, Describe, Merge into, Remove), "Suggest domains" with its
 * review, and "Use the semantic model's domains".
 *
 * Every write sends the layer version as If-Match. When the layer changed
 * under the screen (409) the domains are read again and the person is told to
 * try again. After a write the view's slices are refreshed (`onChanged`).
 * Needs `ontologies:write`: without it the hook reads nothing and offers
 * nothing.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, ListItemIcon, ListItemText, Menu, MenuItem, Snackbar } from '@mui/material';
import {
  Add as AddIcon,
  AutoAwesome as SuggestIcon,
  CallMerge as MergeIcon,
  DeleteOutline as RemoveIcon,
  DriveFileRenameOutline as RenameIcon,
  EditOutlined as EditIcon,
  NotesOutlined as DescribeIcon,
  SchemaOutlined as ModelIcon,
} from '@mui/icons-material';
import {
  UNASSIGNED_DOMAIN,
  addBusinessDomain,
  assignConceptDomain,
  describeBusinessDomain,
  domainSuggestError,
  domainWriteError,
  fillDomainsFromSemanticModel,
  isStaleLayer,
  removeBusinessDomain,
  renameBusinessDomain,
  suggestBusinessDomains,
} from '../../../../services/businessOntology';
import type { BusinessDomainSuggestion, BusinessSummary, DomainFillResult, DomainSuggestionScope, DomainWriteResult } from '../../../../services/businessOntology';
import { getDomains as getSemanticModelDomains } from '../../../../services/semanticModelDomains';
import { useConfirm } from '../../../../ui';
import { PickDomainDialog } from '../../../semantic-models/domains/PickDomainDialog';
import type { ToolbarAction } from '../GraphToolbar';
import { DomainDialog } from './DomainDialog';
import type { DomainFormValues } from './DomainDialog';
import { ManageDomainsDialog } from './ManageDomainsDialog';
import { RenameDomainDialog } from './RenameDomainDialog';
import { SuggestConceptDomainsDialog, SuggestScopeDialog } from './SuggestDomainsDialogs';
import { planConceptSuggestion, suggestionBatches } from './conceptDomainSuggestions';
import type { ConceptSuggestionPlan } from './conceptDomainSuggestions';
import { DOMAINS_NOT_LOADED_MESSAGE, useBusinessDomains } from './useBusinessDomains';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The sentence after "Use the semantic model's domains": filled, already assigned, no dataset domain. */
export function fillSentence(result: Pick<DomainFillResult, 'filled' | 'alreadyAssigned' | 'noDatasetDomain'>): string {
  const filled =
    result.filled === 0
      ? 'No concept took a domain from the semantic model.'
      : `${plural(result.filled, 'concept', 'concepts')} took the domain of ${result.filled === 1 ? 'its' : 'their'} dataset.`;
  return `${filled} ${plural(result.alreadyAssigned, 'concept', 'concepts')} already had a domain. ${plural(result.noDatasetDomain, 'concept has', 'concepts have')} no dataset domain.`;
}

export interface DomainEditingOptions {
  ontologyId?: string;
  /** `ontologies:write`. */
  canWrite?: boolean;
  /** The ontology's semantic model: "Use the semantic model's domains" is offered when it has domains. */
  semanticModelId?: string | null;
  /** Without one (an ontology with no concept and no domain yet) the domains are read from the API alone. */
  summary?: BusinessSummary;
  /** After a write: read the slices the view shows again. */
  onChanged?: () => void;
  /** Offer "Edit domains" in the header (where the domains are not a list with menus). */
  manageAction?: boolean;
}

export interface DomainEditing {
  /** False for a reader: nothing below does anything. */
  canEdit: boolean;
  /** A write or the AI is running. */
  busy: boolean;
  /** Open "Add domain". */
  add: () => void;
  /** The header actions of the Domains view. */
  actions: ToolbarAction[];
  /** Open the menu of a domain at a button. */
  openMenu: (domain: string, anchor: HTMLElement) => void;
  suggest: () => void;
  /** Undefined when the semantic model has no domains (or cannot be read). */
  fillFromModel?: () => void;
  /** The menu, the dialogs and the notice: render once in the view. */
  overlays: ReactNode;
}

interface Notice {
  severity: 'success' | 'info' | 'warning' | 'error';
  text: string;
}

export function useDomainEditing({ ontologyId, canWrite = false, semanticModelId, summary, onChanged, manageAction = false }: DomainEditingOptions): DomainEditing {
  const canEdit = canWrite && !!ontologyId;
  const id = ontologyId ?? '';
  const confirm = useConfirm();
  // The summary is read again after every write to the layer, so the version follows it.
  const domains = useBusinessDomains(id, canEdit, summary);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [menu, setMenu] = useState<{ domain: string; anchor: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [merging, setMerging] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [review, setReview] = useState<{ suggestion: BusinessDomainSuggestion; plan: ConceptSuggestionPlan } | null>(null);
  const [modelHasDomains, setModelHasDomains] = useState(false);
  /** "Add domain", or the description of one. */
  const [form, setForm] = useState<{ describe: string | null } | null>(null);
  /** The form wrote: the screen follows when it closes, so that it is not swapped under the dialog. */
  const formWrote = useRef(false);

  // Does the semantic model have domains to take? A reader of the ontology may not read the model: then the action is not offered.
  useEffect(() => {
    if (!canEdit || !semanticModelId) {
      setModelHasDomains(false);
      return undefined;
    }
    let cancelled = false;
    getSemanticModelDomains(semanticModelId)
      .then((view) => !cancelled && setModelHasDomains(view.domains.length > 0))
      .catch(() => !cancelled && setModelHasDomains(false));
    return () => {
      cancelled = true;
    };
  }, [canEdit, semanticModelId]);

  /** The domains with counts: the fresh read, else the summary's. */
  const list = useMemo(
    () =>
      domains.data?.domains ??
      (summary?.domains ?? []).filter((d) => d.name !== UNASSIGNED_DOMAIN).map((d) => ({ name: d.name, description: null, concepts: d.concepts })),
    [domains.data, summary],
  );
  const countOf = (name: string) => list.find((d) => d.name === name)?.concepts ?? 0;

  /** One write: the version, the call, the notice, the refresh. Resolves true when it was saved. */
  const write = async (call: (layerVersion: number) => Promise<DomainWriteResult>, done: (result: DomainWriteResult) => string): Promise<boolean> => {
    setBusy(true);
    setNotice(null);
    try {
      const held = await domains.current();
      if (!held) {
        setNotice({ severity: 'error', text: DOMAINS_NOT_LOADED_MESSAGE });
        return false;
      }
      const result = await call(held.layerVersion);
      domains.accept(result);
      setNotice({ severity: 'success', text: done(result) });
      onChanged?.();
      return true;
    } catch (err) {
      if (isStaleLayer(err)) {
        await domains.reload();
        onChanged?.();
      }
      setNotice({ severity: 'error', text: domainWriteError(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** Save the form; resolves with why it failed, which the dialog says, or null. */
  const saveForm = async ({ name, description }: DomainFormValues, another: boolean): Promise<string | null> => {
    const describing = form?.describe ?? null;
    setBusy(true);
    setNotice(null);
    try {
      const held = await domains.current();
      if (!held) return DOMAINS_NOT_LOADED_MESSAGE;
      const result =
        describing === null
          ? await addBusinessDomain(id, { name, description }, held.layerVersion)
          : await describeBusinessDomain(id, describing, description, held.layerVersion);
      domains.accept(result);
      formWrote.current = true;
      setNotice({ severity: 'success', text: describing === null ? `${name} added.` : `Description of ${describing} saved.` });
      if (!another) closeForm();
      return null;
    } catch (err) {
      if (isStaleLayer(err)) {
        await domains.reload();
        formWrote.current = true;
      }
      return domainWriteError(err);
    } finally {
      setBusy(false);
    }
  };

  const closeForm = () => {
    setForm(null);
    if (!formWrote.current) return;
    formWrote.current = false;
    onChanged?.();
  };

  const rename = async (from: string, to: string) => {
    const merged = list.some((d) => d.name === to);
    const ok = await write(
      (v) => renameBusinessDomain(id, from, to, v),
      (r) => (merged ? `${from} merged into ${to}. ${plural(r.changed, 'concept', 'concepts')} moved.` : `${from} renamed to ${to}.`),
    );
    if (ok) {
      setRenaming(null);
      setMerging(null);
    }
  };

  const remove = async (domain: string) => {
    const n = countOf(domain);
    const ok = await confirm({
      title: `Remove ${domain}?`,
      body: `${n === 1 ? 'Its 1 concept becomes' : `Its ${n.toLocaleString('en-US')} concepts become`} ${UNASSIGNED_DOMAIN}. No concept is deleted.`,
      confirmLabel: 'Remove domain',
      destructive: true,
    });
    if (!ok) return;
    await write(
      (v) => removeBusinessDomain(id, domain, v),
      (r) => `${domain} removed. ${plural(r.changed, 'concept is', 'concepts are')} now ${UNASSIGNED_DOMAIN}.`,
    );
  };

  const fillFromModel = async () => {
    const ok = await confirm({
      title: "Use the semantic model's domains?",
      body: 'Each concept without a domain takes the domain of its dataset in the semantic model. A concept that has a domain does not change. No AI is used.',
      confirmLabel: 'Use these domains',
    });
    if (!ok) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await fillDomainsFromSemanticModel(id);
      setNotice({ severity: result.filled > 0 ? 'success' : 'info', text: fillSentence(result) });
      await domains.reload();
      onChanged?.();
    } catch (err) {
      setNotice({ severity: 'error', text: domainWriteError(err) });
    } finally {
      setBusy(false);
    }
  };

  const runSuggestion = async (scope: DomainSuggestionScope) => {
    setBusy(true);
    setNotice(null);
    try {
      const suggestion = await suggestBusinessDomains(id, scope);
      setScopeOpen(false);
      setReview({ suggestion, plan: planConceptSuggestion(suggestion) });
    } catch (err) {
      setScopeOpen(false);
      setNotice({ severity: 'error', text: domainSuggestError(err) });
    } finally {
      setBusy(false);
    }
  };

  /** One `domains/assign` per proposed domain, in order, each with the version the one before returned. */
  const applySuggestion = async (selected: Set<string>) => {
    if (!review) return;
    const batches = suggestionBatches(review.plan, selected);
    let version = review.suggestion.layerVersion;
    let moved = 0;
    let done = 0;
    setBusy(true);
    setNotice(null);
    try {
      for (const batch of batches) {
        const result = await assignConceptDomain(id, batch.concepts, batch.domain, version);
        version = result.layerVersion;
        moved += result.changed;
        done += 1;
        domains.accept(result);
      }
      const names = new Set(batches.map((b) => b.domain));
      setNotice({ severity: 'success', text: `${plural(moved, 'concept', 'concepts')} placed in ${plural(names.size, 'domain', 'domains')}.` });
    } catch (err) {
      // A domain counts as applied only when every one of its writes went through.
      const pending = [...new Set(batches.slice(done).map((b) => b.domain))];
      const applied = [...new Set(batches.slice(0, done).map((b) => b.domain))].filter((d) => !pending.includes(d));
      if (isStaleLayer(err)) await domains.reload();
      setNotice({
        severity: 'error',
        text: `${domainWriteError(err)} ${applied.length > 0 ? `Applied: ${applied.join(', ')}.` : 'Nothing was applied.'} Not applied: ${pending.join(', ')}.`,
      });
    } finally {
      setReview(null);
      setBusy(false);
      onChanged?.();
    }
  };

  const actions: ToolbarAction[] = canEdit
    ? [
        // Without a concept there is nothing to place in a domain.
        ...(summary?.concepts === 0
          ? []
          : [
              { key: 'suggest-domains', label: 'Suggest domains', Icon: SuggestIcon, onClick: () => setScopeOpen(true), disabled: busy },
              ...(modelHasDomains ? [{ key: 'model-domains', label: "Use the semantic model's domains", Icon: ModelIcon, onClick: () => void fillFromModel(), disabled: busy }] : []),
            ]),
        { key: 'add-domain', label: 'Add domain', Icon: AddIcon, onClick: () => setForm({ describe: null }), disabled: busy, prominent: true },
        ...(manageAction && list.length > 0 ? [{ key: 'edit-domains', label: 'Edit domains', Icon: EditIcon, onClick: () => setManaging(true), disabled: busy, prominent: true }] : []),
      ]
    : [];

  const menuDomain = menu?.domain ?? null;
  const pick = (run: (domain: string) => void) => () => {
    const domain = menuDomain;
    setMenu(null);
    if (domain) run(domain);
  };

  const overlays = canEdit ? (
    <>
      <Menu anchorEl={menu?.anchor ?? null} open={menu !== null} onClose={() => setMenu(null)} MenuListProps={{ 'aria-label': menuDomain ? `Actions for ${menuDomain}` : undefined }}>
        <MenuItem onClick={pick(setRenaming)} sx={{ minHeight: 44 }}>
          <ListItemIcon>
            <RenameIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Rename…</ListItemText>
        </MenuItem>
        <MenuItem onClick={pick((d) => setForm({ describe: d }))} sx={{ minHeight: 44 }}>
          <ListItemIcon>
            <DescribeIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Describe…</ListItemText>
        </MenuItem>
        <MenuItem onClick={pick(setMerging)} disabled={list.length < 2} sx={{ minHeight: 44 }}>
          <ListItemIcon>
            <MergeIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Merge into…</ListItemText>
        </MenuItem>
        <MenuItem onClick={pick((d) => void remove(d))} sx={{ minHeight: 44 }}>
          <ListItemIcon>
            <RemoveIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Remove domain…</ListItemText>
        </MenuItem>
      </Menu>
      <ManageDomainsDialog
        open={managing}
        domains={list}
        busy={busy}
        onClose={() => setManaging(false)}
        onOpenMenu={(domain, anchor) => setMenu({ domain, anchor })}
        onAdd={() => setForm({ describe: null })}
        onDescribe={(domain) => setForm({ describe: domain })}
      />
      <DomainDialog
        open={form !== null}
        describe={form?.describe ?? null}
        domains={list}
        busy={busy}
        onClose={closeForm}
        onSave={saveForm}
      />
      <RenameDomainDialog domain={renaming} domains={list.map((d) => d.name)} busy={busy} onClose={() => setRenaming(null)} onRename={(to) => renaming && void rename(renaming, to)} />
      <PickDomainDialog
        open={merging !== null}
        title={`Merge ${merging ?? ''} into another domain`}
        body={`${plural(merging ? countOf(merging) : 0, 'concept moves', 'concepts move')} to the domain you pick, and ${merging ?? 'the domain'} is removed. No concept is deleted.`}
        domains={list.map((d) => d.name).filter((d) => d !== merging)}
        confirmLabel="Merge"
        busy={busy}
        onClose={() => setMerging(null)}
        onPick={(to) => merging && to && void rename(merging, to)}
      />
      <SuggestScopeDialog open={scopeOpen} busy={busy} onClose={() => setScopeOpen(false)} onSuggest={(scope) => void runSuggestion(scope)} />
      <SuggestConceptDomainsDialog review={review} busy={busy} onClose={() => setReview(null)} onApply={(selected) => void applySuggestion(selected)} />
      <Snackbar
        open={notice !== null}
        autoHideDuration={notice?.severity === 'success' ? 8000 : null}
        onClose={(_e, reason) => reason !== 'clickaway' && setNotice(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity={notice?.severity ?? 'info'} variant="filled" onClose={() => setNotice(null)} sx={{ width: '100%', maxWidth: 640 }}>
          {notice?.text}
        </Alert>
      </Snackbar>
    </>
  ) : null;

  return {
    canEdit,
    busy,
    add: () => setForm({ describe: null }),
    actions,
    openMenu: (domain, anchor) => setMenu({ domain, anchor }),
    suggest: () => setScopeOpen(true),
    fillFromModel: modelHasDomains ? () => void fillFromModel() : undefined,
    overlays,
  };
}
