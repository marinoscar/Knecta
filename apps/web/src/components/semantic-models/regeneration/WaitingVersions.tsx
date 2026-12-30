/**
 * New versions that wait since the last update from a changed context (#1341,
 * mock 11): how many, and the way to compare each with what the person had.
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import type { ModelElement } from '../../../services/semanticModelElements';
import { getWaitingProposals, type RegenerationReport } from '../../../services/semanticModelRegeneration';
import { useBreakpoint } from '../../../ui';
import { ProposalCompareDialog } from './ProposalCompare';
import { kindWord } from '../../shell/flowText';

export interface WaitingVersionsProps {
  modelId: string;
  modelVersion: number;
  /** Of the last run that followed a changed context. */
  report: RegenerationReport;
  canWrite: boolean;
  /** After one was applied or dismissed: what to say. */
  onResolved: (message: string) => void;
  onReload: () => void;
}

const things = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'item' : 'items'}`;

export function WaitingVersions({ modelId, modelVersion, report, canWrite, onResolved, onReload }: WaitingVersionsProps) {
  const { isPhone } = useBreakpoint();
  const [waiting, setWaiting] = useState<ModelElement[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [comparing, setComparing] = useState<ModelElement | null>(null);
  /** The report names the first 200. */
  const unnamed = Math.max(0, report.merge.proposals - (report.items.proposals ?? []).filter((id) => !id.startsWith('+')).length);

  const load = useCallback(async () => {
    try {
      setWaiting(await getWaitingProposals(modelId, report));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [modelId, report]);
  // Someone may have decided one elsewhere: that raises the version
  useEffect(() => void load(), [load, modelVersion]);

  const close = () => {
    setListOpen(false);
    setComparing(null);
  };

  if (failed && !waiting) {
    return (
      <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => void load()} sx={{ minHeight: 44 }}>Retry</Button>}>
        Your last change gave {things(report.merge.proposals)} a new version. Which of them still wait for you could not be read.
      </Alert>
    );
  }
  if (!waiting || (waiting.length === 0 && !listOpen)) return null;
  const n = waiting.length;

  return (
    <>
      {n > 0 && (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1.5 }}>
          <Alert severity="info" sx={{ width: '100%' }}>
            {things(n)} {n === 1 ? 'has' : 'have'} a new version from your change. Compare {n === 1 ? 'it' : 'each'} with what you had and keep the one you want.
          </Alert>
          <Button variant="outlined" onClick={() => (n === 1 ? setComparing(waiting[0]) : setListOpen(true))} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
            {n === 1 ? 'Compare the item' : `Compare the ${things(n)}`}
          </Button>
        </Box>
      )}
      {listOpen && !comparing && (
        <Dialog open onClose={close} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="waiting-versions-title">
          <DialogTitle id="waiting-versions-title">New versions from your change</DialogTitle>
          <DialogContent>
            {n === 0 ? (
              <Typography variant="body2">You decided on every new version.</Typography>
            ) : (
              <Box component="ul" aria-label="Items to compare" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {waiting.map((el) => (
                  <Box component="li" key={el.id} sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 0.5, borderBottom: 1, borderColor: 'divider' }}>
                    <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
                      <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                        {el.key}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {kindWord(el.kind)}
                      </Typography>
                    </Box>
                    <Button onClick={() => setComparing(el)} aria-label={`Compare ${el.key}`} sx={{ minHeight: 44, flex: 'none' }}>
                      Compare
                    </Button>
                  </Box>
                ))}
              </Box>
            )}
            {unnamed > 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                {things(unnamed)} more had a new version. The Tables, Relationships and Metrics tabs mark those that wait with &quot;New version available&quot;.
              </Typography>
            )}
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={close} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
              Close
            </Button>
          </DialogActions>
        </Dialog>
      )}
      {comparing && (
        <ProposalCompareDialog
          key={comparing.id}
          modelId={modelId}
          elementId={comparing.id}
          title={comparing.key}
          modelVersion={modelVersion}
          canWrite={canWrite}
          onClose={() => setComparing(null)}
          onResolved={(message) => {
            setWaiting((all) => all?.filter((el) => el.id !== comparing.id) ?? null);
            setComparing(null);
            onResolved(message);
          }}
          onReload={() => {
            close();
            void load();
            onReload();
          }}
        />
      )}
    </>
  );
}
