/**
 * The path of one concept's data (#1509): the concept, the table of the
 * semantic model that holds it, and the connection the table is in, each a
 * link. One path for each table. A concept without data shows the way to
 * connect it. Read when the Data tab is opened.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Paper, Typography } from '@mui/material';
import { ArrowDownward as DownIcon, ArrowForward as RightIcon, LinkOutlined as ConnectIcon } from '@mui/icons-material';
import { getOntologyDataLink } from '../../../services/api';
import type { ConceptDetail } from '../../../services/businessOntology';
import type { OntologyDataLink } from '../../../types';
import { usePermissions } from '../../../hooks/usePermissions';
import { FlowLink } from '../../shell/DataFlow';
import { conceptLabel } from './conceptDetailModel';

const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${n === 1 ? word : `${word}s`}`;

function Part({ label, arrow, children }: { label: string; arrow: boolean; children: ReactNode }) {
  return (
    <Box component="li" sx={{ position: 'relative', flex: { sm: '1 1 0' }, minWidth: 0 }}>
      {arrow && (
        <Box
          aria-hidden
          sx={{
            position: 'absolute',
            display: 'flex',
            color: 'secondary.main',
            top: { xs: -22, sm: '50%' },
            left: { xs: '50%', sm: -26 },
            transform: { xs: 'translateX(-50%)', sm: 'translateY(-50%)' },
          }}
        >
          <DownIcon sx={{ display: { sm: 'none' }, fontSize: 20 }} />
          <RightIcon sx={{ display: { xs: 'none', sm: 'block' }, fontSize: 20 }} />
        </Box>
      )}
      <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, overflowWrap: 'anywhere' }}>
        {label}
      </Typography>
      {children}
    </Box>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
    {children}
  </Typography>
);

export interface ConceptDataPathProps {
  ontologyId: string;
  detail: ConceptDetail;
  semanticModelId?: string | null;
  semanticModelName?: string | null;
  canWrite: boolean;
}

export function ConceptDataPath({ ontologyId, detail, semanticModelId, semanticModelName, canWrite }: ConceptDataPathProps) {
  const { hasPermission } = usePermissions();
  const tables = [...new Set((detail.sources ?? []).filter((s) => s.known).map((s) => s.dataset))];
  const hasTables = tables.length > 0;
  const [link, setLink] = useState<OntologyDataLink | null>(null);

  useEffect(() => {
    let current = true;
    if (!hasTables) return undefined;
    // Without it the path still names the tables, without their fields and connection.
    getOntologyDataLink(ontologyId).then(
      (l) => current && setLink(l),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [ontologyId, hasTables, detail.updatedAt]);

  if (!hasTables) {
    const canConnect = canWrite && hasPermission('semantic_models:read');
    return (
      <Box sx={{ mb: 2 }} data-testid="concept-no-data">
        <Typography variant="body2" sx={{ mb: canConnect ? 1 : 0 }}>
          No table gives this concept its data yet.
        </Typography>
        {canConnect && (
          <Button
            variant="outlined"
            startIcon={<ConnectIcon />}
            component={RouterLink}
            to={`/ontologies/${ontologyId}/connect`}
            sx={{ minHeight: { xs: 44, sm: 36 } }}
          >
            Connect concepts to data
          </Button>
        )}
      </Box>
    );
  }

  const hidden = !!link?.semanticModel?.hidden;
  const model = link?.semanticModel && !link.semanticModel.hidden ? link.semanticModel : null;
  const modelId = model?.id ?? semanticModelId;
  const modelName = hidden ? null : (model?.name ?? semanticModelName);
  const attributes = detail.attributes ?? [];
  const withData = attributes.filter((a) => a.status === 'mapped').length;
  const canOpenModel = !hidden && !!modelId && hasPermission('semantic_models:read');

  return (
    <Box sx={{ mb: 2 }} data-testid="concept-data-path">
      <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 600, mb: 1 }}>
        Where its data comes from
      </Typography>
      {tables.map((name) => {
        const table = link?.tables.find((t) => t.name === name);
        const connection = link?.sources.find((s) => s.key === table?.sourceKey)?.connectionName;
        return (
          <Paper variant="outlined" key={name} sx={{ p: 1.5, mb: 1 }}>
            <Box
              component="ol"
              aria-label={`Path of the data in ${name}`}
              sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 4, listStyle: 'none', m: 0, p: 0, typography: 'body2', overflowWrap: 'anywhere' }}
            >
              <Part label="Concept" arrow={false}>
                <FlowLink to={`/ontologies/${ontologyId}?concept=${encodeURIComponent(detail.name)}`}>{conceptLabel(detail)}</FlowLink>
                <Note>
                  {count(attributes.length, 'attribute')}, {withData.toLocaleString('en-US')} with data
                </Note>
              </Part>
              <Part label={modelName ? `Table in ${modelName}` : 'Table'} arrow>
                <Box sx={{ fontFamily: 'monospace' }}>
                  <FlowLink to={canOpenModel ? `/semantic-models/${modelId}/datasets?dataset=${encodeURIComponent(name)}` : undefined}>{name}</FlowLink>
                </Box>
                {table && <Note>{count(table.fieldCount, 'field')}</Note>}
              </Part>
              <Part label="Connection" arrow>
                {hidden ? (
                  <Note>You have no access to it</Note>
                ) : (
                  link && (
                    <FlowLink to={connection && hasPermission('connections:read') ? '/connections' : undefined}>
                      {connection ?? 'Not known'}
                    </FlowLink>
                  )
                )}
              </Part>
            </Box>
          </Paper>
        );
      })}
    </Box>
  );
}
