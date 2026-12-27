import { useEffect, useId, useState, type MouseEvent } from 'react';
import { Box, Switch, Typography } from '@mui/material';
import { updateOntology } from '../../services/api';
import { useConfirm } from '../../ui';
import type { Ontology } from '../../types';

/** The column header and the switch's accessible name. */
export const AVAILABILITY_LABEL = 'Available in the Data Agent';

/** An ontology from an API without the field is on: that is the column's default. */
export function isAvailableInDataAgent(ontology: Pick<Ontology, 'dataAgentEnabled'>): boolean {
  return ontology.dataAgentEnabled !== false;
}

/** The API refuses to switch on an ontology without data until #1232, which removes `waitsForData` and this sentence. */
export const NOT_WITHOUT_DATA = 'Not available without data yet.';

export interface OntologyAvailabilitySwitchProps {
  ontology: Pick<Ontology, 'id' | 'name' | 'dataAgentEnabled'> & Partial<Pick<Ontology, 'semanticModelId'>>;
  /** `ontologies:write`. Without it the switch shows the state but is disabled. */
  canWrite: boolean;
  /** The ontology as the API returned it after the change. */
  onChanged?: (updated: Ontology) => void;
  onError?: (message: string) => void;
}

/**
 * "Available in the Data Agent": the state as a word (On/Off) plus the switch.
 * Switching off asks first and says what happens to chats and MCP clients;
 * switching on does not ask. Clicks do not reach a clickable row underneath.
 */
export function OntologyAvailabilitySwitch({ ontology, canWrite, onChanged, onError }: OntologyAvailabilitySwitchProps) {
  const confirm = useConfirm();
  const [enabled, setEnabled] = useState(isAvailableInDataAgent(ontology));
  const [saving, setSaving] = useState(false);
  const waitsForData = ontology.semanticModelId === null;
  const reasonId = useId();

  useEffect(() => {
    setEnabled(isAvailableInDataAgent(ontology));
  }, [ontology]);

  const handleChange = async (next: boolean) => {
    if (!next) {
      const ok = await confirm({
        title: `Switch off "${ontology.name}" for the Data Agent?`,
        body:
          'It will not be offered for new chats, and hosted AI apps connected over MCP will not see it. ' +
          'Chats already started on it stay readable but cannot take new questions until it is switched on again. ' +
          'Nothing is deleted: the graph, value index and verified queries stay as they are.',
        confirmLabel: 'Switch off',
      });
      if (!ok) return;
    }
    setSaving(true);
    setEnabled(next);
    try {
      const updated = await updateOntology(ontology.id, { dataAgentEnabled: next });
      setEnabled(isAvailableInDataAgent(updated));
      onChanged?.(updated);
    } catch (err) {
      setEnabled(!next);
      onError?.(err instanceof Error ? err.message : 'Failed to change Data Agent availability');
    } finally {
      setSaving(false);
    }
  };

  const stop = (e: MouseEvent) => e.stopPropagation();

  return (
    <Box
      component="label"
      onClick={stop}
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minHeight: 44, flexWrap: 'wrap', cursor: canWrite && !waitsForData ? 'pointer' : 'default' }}
    >
      <Switch
        checked={enabled}
        disabled={!canWrite || saving || waitsForData}
        onChange={(e) => void handleChange(e.target.checked)}
        inputProps={{ role: 'switch', 'aria-label': `${AVAILABILITY_LABEL}: ${ontology.name}`, 'aria-describedby': waitsForData ? reasonId : undefined }}
      />
      <Typography variant="body2" component="span" color={enabled ? 'text.primary' : 'text.secondary'}>
        {enabled ? 'On' : 'Off'}
      </Typography>
      {waitsForData && (
        <Typography id={reasonId} variant="caption" component="span" color="text.secondary" sx={{ whiteSpace: 'normal', ml: 1 }}>
          {NOT_WITHOUT_DATA}
        </Typography>
      )}
    </Box>
  );
}
