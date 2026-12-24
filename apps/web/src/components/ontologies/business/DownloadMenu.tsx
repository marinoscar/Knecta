/**
 * The Download menu of the concept drawer (BO.11): "This concept" as YAML or
 * JSON, and the whole model (ontology, mapping, semantic model) in the format
 * chosen in the menu. Each item names the file it saves. The mapping refers to
 * the 0.3 export of the semantic model by file name (#766): a note says so.
 */
import { useId, useState } from 'react';
import { Box, Divider, ListItemText, ListSubheader, Menu, MenuItem, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import type { ExportFormat } from '../../../services/businessOntology';
import { fileStem } from './conceptDetailModel';
import type { DownloadChoice } from './downloads';

export interface DownloadMenuProps {
  anchorEl: HTMLElement | null;
  onClose: () => void;
  onChoose: (choice: DownloadChoice) => void;
  conceptName: string;
  /** Name of the business model (the ontology document). */
  modelName?: string | null;
  semanticModelName?: string | null;
  /** False when the ontology has no semantic model to download. */
  hasSemanticModel?: boolean;
}

function FileName({ children }: { children: string }) {
  return (
    <Typography component="span" variant="caption" sx={{ fontFamily: 'monospace', color: 'text.secondary', ml: 2, whiteSpace: 'nowrap' }}>
      {children}
    </Typography>
  );
}

export function DownloadMenu({ anchorEl, onClose, onChoose, conceptName, modelName, semanticModelName, hasSemanticModel = true }: DownloadMenuProps) {
  const [format, setFormat] = useState<ExportFormat>('yaml');
  const noteId = useId();
  const concept = fileStem(conceptName);
  const model = fileStem(modelName ?? 'ontology');
  const semantic = fileStem(semanticModelName ?? 'semantic_model');

  const choose = (choice: DownloadChoice) => {
    onClose();
    onChoose(choice);
  };

  return (
    <Menu
      anchorEl={anchorEl}
      open={!!anchorEl}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      MenuListProps={{ 'aria-label': 'Download', dense: true, sx: { minWidth: 300 } }}
    >
      <ListSubheader sx={{ lineHeight: '32px', textTransform: 'uppercase', letterSpacing: 0.6, fontSize: 12 }}>This concept</ListSubheader>
      <MenuItem onClick={() => choose({ scope: 'concept', format: 'yaml' })}>
        <ListItemText>Download as YAML</ListItemText>
        <FileName>{`${concept}.yaml`}</FileName>
      </MenuItem>
      <MenuItem onClick={() => choose({ scope: 'concept', format: 'json' })}>
        <ListItemText>Download as JSON</ListItemText>
        <FileName>{`${concept}.json`}</FileName>
      </MenuItem>
      <Divider />
      <ListSubheader sx={{ lineHeight: '32px', display: 'flex', alignItems: 'center', gap: 1, textTransform: 'uppercase', letterSpacing: 0.6, fontSize: 12 }}>
        <Box component="span" sx={{ flex: 1 }}>
          Whole model, as
        </Box>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={format}
          onChange={(_e, value: ExportFormat | null) => value && setFormat(value)}
          aria-label="Format of the whole model"
          sx={{ '& .MuiToggleButton-root': { py: 0, px: 1, lineHeight: '22px' } }}
        >
          <ToggleButton value="yaml">YAML</ToggleButton>
          <ToggleButton value="json">JSON</ToggleButton>
        </ToggleButtonGroup>
      </ListSubheader>
      <MenuItem onClick={() => choose({ scope: 'ontology', format })}>
        <ListItemText>Ontology</ListItemText>
        <FileName>{`${model}.ontology.${format}`}</FileName>
      </MenuItem>
      <MenuItem onClick={() => choose({ scope: 'mapping', format })} aria-describedby={noteId}>
        <ListItemText>Mapping</ListItemText>
        <FileName>{`${model}.mapping.${format}`}</FileName>
      </MenuItem>
      <MenuItem onClick={() => choose({ scope: 'semantic_model', format })} disabled={!hasSemanticModel}>
        <ListItemText>Semantic model</ListItemText>
        <FileName>{`${semantic}.semantic_model.${format}`}</FileName>
      </MenuItem>
      <Typography id={noteId} component="li" role="presentation" variant="caption" color="text.secondary" sx={{ px: 2, pt: 0.5, pb: 1, maxWidth: 420 }}>
        The mapping names the Ossie 0.3 export of the semantic model, from Export on the semantic model page. Keep the files together in one folder.
      </Typography>
    </Menu>
  );
}
