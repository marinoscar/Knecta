import { Box, Card, Typography } from '@mui/material';
import {
  CheckCircleOutlined as OkIcon,
  ErrorOutline as IssuesIcon,
  HelpOutline as UnknownIcon,
  RemoveCircleOutline as SkippedIcon,
} from '@mui/icons-material';
import {
  DOCTOR_LAYERS,
  type DoctorFinding,
  type DoctorLayer,
  type DoctorLayerStatus,
  type DoctorLayerSummary,
  type DoctorSeverity,
} from '../../../services/ontologyDoctor';
import { LAYER_LABEL, checkedText, countsText, layerNoteText, plural } from './findingText';

/** Findings per layer and severity, from the loaded findings: only for a run without `openFindings`, and only while every finding is loaded. */
export type LayerTally = Partial<Record<DoctorLayer, Partial<Record<DoctorSeverity, number>>>>;

export function tallyLayers(findings: Pick<DoctorFinding, 'layer' | 'severity'>[]): LayerTally {
  const out: LayerTally = {};
  for (const f of findings) {
    const layer = (out[f.layer] ??= {});
    layer[f.severity] = (layer[f.severity] ?? 0) + 1;
  }
  return out;
}

const STATUS: Record<DoctorLayerStatus, { label: string; color: string; Icon: typeof OkIcon }> = {
  ok: { label: 'No problems', color: 'success.main', Icon: OkIcon },
  issues: { label: 'Findings', color: 'warning.main', Icon: IssuesIcon },
  inconclusive: { label: 'Not fully checked', color: 'text.primary', Icon: UnknownIcon },
  skipped: { label: 'Not examined', color: 'text.secondary', Icon: SkippedIcon },
};

function headline(status: DoctorLayerStatus, tally: Partial<Record<DoctorSeverity, number>> | undefined) {
  const base = STATUS[status];
  const total = Object.values(tally ?? {}).reduce((a, b) => a + b, 0);
  if (status !== 'issues') return base;
  if (total === 0) return { ...base, label: tally ? 'Affected' : base.label };
  const color = tally?.breaking ? 'error.main' : tally?.degraded ? 'warning.main' : 'text.primary';
  return { ...base, label: plural(total, 'finding'), color };
}

export interface DoctorLayerCardsProps {
  layers: DoctorLayerSummary[];
  tally?: LayerTally | null;
}

/** "What was examined": the four layers, in the order they are examined. */
export function DoctorLayerCards({ layers, tally }: DoctorLayerCardsProps) {
  return (
    <Box component="section" aria-labelledby="doctor-layers">
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 2, mb: 1.5 }}>
        <Typography id="doctor-layers" variant="h6" component="h2">
          What was examined
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Checked in order, from the source up to the business meaning
        </Typography>
      </Box>
      <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}>
        {DOCTOR_LAYERS.map((layer, i) => {
          // A layer the run says nothing about was not examined: never shown as healthy.
          const summary: DoctorLayerSummary = layers.find((l) => l.layer === layer) ?? { layer, status: 'skipped', checked: 0 };
          const known = summary.openFindings ?? (tally ? (tally[layer] ?? {}) : undefined);
          const { label, color, Icon } = headline(summary.status, known);
          const counts = known ? countsText(known) : '';
          // It has problems, and none of them is listed as an open finding of its own.
          const explained = !!known && !counts && summary.status === 'issues';
          const notes = (summary.notes ?? []).map(layerNoteText);
          return (
            <Card key={layer} component="li" variant="outlined" sx={{ p: 2, minWidth: 0 }} data-layer={layer} data-status={summary.status}>
              <Typography variant="body2" component="h3" color="text.secondary" sx={{ fontWeight: 400 }}>
                {i + 1} · {LAYER_LABEL[layer]}
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, my: 0.5, color }}>
                <Icon aria-hidden fontSize="small" />
                <Typography variant="h6" component="p">
                  {label}
                </Typography>
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {[
                  ...(counts ? [`${counts}.`] : []),
                  ...(explained ? ['Explained by another layer, or acknowledged.'] : []),
                  ...(summary.status === 'skipped' && summary.checked === 0 ? [] : [checkedText(layer, summary.checked)]),
                ].join(' ')}
              </Typography>
              {notes.map((note) => (
                <Typography key={note} variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                  {note}
                </Typography>
              ))}
            </Card>
          );
        })}
      </Box>
    </Box>
  );
}
