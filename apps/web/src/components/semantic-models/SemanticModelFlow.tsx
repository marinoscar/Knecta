/**
 * Where a semantic model stands on the path to an answer (#1509): the strip
 * under its header, how many ontologies use it with "Rebuild <name>" for one
 * that is out of date, and which concepts each table gives data to. Read after
 * the page is drawn, from the ontologies of the model; never the model document.
 */
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Link } from '@mui/material';
import { getSemanticModelOntologies, rebuildOntology } from '../../services/api';
import type { SemanticModel, SemanticModelOntologies } from '../../types';
import { usePermissions } from '../../hooks/usePermissions';
import { useConfirm } from '../../ui';
import { DataFlow, FlowLink } from '../shell/DataFlow';
import { buildStartError } from '../ontologies/build/buildText';
import { sourcesOfModel } from './ModelSourcesLine';

export function useModelOntologies(modelId: string | undefined, reloadKey: string | number) {
  const [data, setData] = useState<{ modelId: string; value: SemanticModelOntologies } | null>(null);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!modelId) return;
    const mine = ++seq.current;
    try {
      const value = await getSemanticModelOntologies(modelId);
      if (mine === seq.current && Array.isArray(value?.items)) setData({ modelId, value });
    } catch {
      // The strip then says nothing about ontologies.
    }
  }, [modelId]);
  useEffect(() => {
    void reload();
    return () => {
      seq.current += 1;
    };
  }, [reload, reloadKey]);
  return { ontologies: data && data.modelId === modelId ? data.value : null, reload };
}

/** What the list of tables says of one table; null when it cannot be told. */
export function tableUseText(data: SemanticModelOntologies | null, table: string): string | null {
  if (!data) return null;
  const concepts = data.tables.find((t) => t.dataset === table)?.concepts ?? [];
  const names = [...new Set(concepts.map((c) => c.displayName || c.name))].sort((a, b) => a.localeCompare(b));
  if (names.length > 0) return `gives data to ${names.join(', ')}`;
  if (data.hidden === 0) return 'no concept uses it yet';
  return data.items.length > 0 ? 'no concept you can see uses it' : null;
}

const joined = (parts: React.ReactNode[]) =>
  parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && ', '}
      {part}
    </Fragment>
  ));

export interface SemanticModelFlowProps {
  model: SemanticModel;
  ontologies: SemanticModelOntologies | null;
  /** Reads the ontologies of the model again, after a rebuild started. */
  onChanged: () => void;
}

export function SemanticModelFlow({ model, ontologies, onChanged }: SemanticModelFlowProps) {
  const { hasPermission } = usePermissions();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ id: string; name: string; error?: string } | null>(null);

  const sources = sourcesOfModel(model);
  const names = [...new Set(sources.map((s) => s.connectionName).filter((n): n is string => !!n))];
  const unnamed = sources.filter((s) => !s.connectionName).length;
  const items = ontologies?.items ?? [];
  const hidden = ontologies?.hidden ?? 0;
  const total = items.length + hidden;
  const hiddenText = hidden > 0 ? `${items.length > 0 ? 'and ' : ''}${hidden.toLocaleString('en-US')} you cannot see` : null;
  const askable = items.some((o) => o.dataAgentEnabled && o.status === 'ready');
  const stale = items.filter((o) => o.graph === 'out_of_date' && o.canEdit && o.status !== 'creating' && o.status !== 'deleting' && hasPermission('ontologies:write'));

  const rebuild = async (id: string, name: string) => {
    const ok = await confirm({
      title: 'Rebuild ontology graph?',
      body: `The graph of "${name}" is deleted and loaded again from the semantic model "${model.name}", with its metrics and model context. Chats and preferences are kept. Questions asked while it rebuilds may fail.`,
      confirmLabel: 'Rebuild',
    });
    if (!ok) return;
    setBusy(id);
    setResult(null);
    try {
      await rebuildOntology(id);
      setResult({ id, name });
    } catch (err) {
      setResult({ id, name, error: buildStartError(err).message });
    }
    setBusy(null);
    onChanged();
  };

  return (
    <Box sx={{ mb: 3 }} data-testid="semantic-model-flow">
      <DataFlow
        size="strip"
        current="semanticModel"
        steps={{
          connection: {
            detail: (
              <>
                {joined(
                  names.map((n) => (
                    <FlowLink key={n} to={hasPermission('connections:read') ? '/connections' : undefined}>
                      {n}
                    </FlowLink>
                  )),
                )}
                {unnamed > 0 && `${names.length > 0 ? ' and ' : ''}${unnamed} you have no access to`}
              </>
            ),
          },
          semanticModel: { detail: model.name },
          ontology: {
            detail: ontologies && (
              <>
                {joined(
                  items.map((o) => (
                    <FlowLink key={o.id} to={`/ontologies/${o.id}`}>
                      {o.name}
                    </FlowLink>
                  )),
                )}
                {hiddenText && ` ${hiddenText}`}
                {total === 0 && 'None uses it yet'}
              </>
            ),
          },
          dataAgent: {
            detail:
              askable && hasPermission('data_agent:write') ? (
                <FlowLink to="/agent">Ask a question</FlowLink>
              ) : ontologies && total === 0 ? (
                'Needs an ontology first'
              ) : undefined,
          },
        }}
      />

      {total > 0 && (
        <Alert severity="info" variant="outlined" role="status" sx={{ mt: 2, '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}>
          {total === 1 ? '1 ontology uses' : `${total.toLocaleString('en-US')} ontologies use`} this semantic model. After you change tables here, rebuild{' '}
          {total === 1 ? 'it' : 'them'} so that the Data Agent sees the change.
          {hidden > 0 && items.length > 0 && ` You cannot see ${hidden.toLocaleString('en-US')} of them.`}
          {stale.length > 0 && (
            <Box component="ul" aria-label="Out of date" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {stale.map((o) => (
                <li key={o.id}>
                  <Button variant="outlined" size="small" disabled={busy !== null} onClick={() => void rebuild(o.id, o.name)} sx={{ minHeight: { xs: 44, sm: 32 }, textAlign: 'left' }}>
                    Rebuild {o.name}
                  </Button>
                </li>
              ))}
            </Box>
          )}
        </Alert>
      )}

      {result && (
        <Alert severity={result.error ? 'error' : 'success'} sx={{ mt: 1 }} onClose={() => setResult(null)}>
          {result.error ?? `The rebuild of ${result.name} started. `}
          {!result.error && (
            <Link component={RouterLink} to={`/ontologies/${result.id}`}>
              Follow it on its page
            </Link>
          )}
        </Alert>
      )}
    </Box>
  );
}
