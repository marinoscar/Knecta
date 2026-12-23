import { Box, MenuItem, TextField, Typography } from '@mui/material';
import type { ModelSources } from '../../hooks/useModelSources';

export interface ConnectionChoiceProps {
  /** The source keys to choose from. */
  sourceKeys: readonly string[];
  /** A source key; '' for none. */
  value: string;
  onChange: (sourceKey: string) => void;
  /** What '' means. */
  emptyLabel: string;
  helperText?: string;
  disabled?: boolean;
  sources: ModelSources;
}

/** Which connection of the semantic model a verified query reads (#648), by the connection's name. */
export function ConnectionChoice({ sourceKeys, value, onChange, emptyLabel, helperText, disabled, sources }: ConnectionChoiceProps) {
  // The one that is set stays listed, also when the answer of the API leaves it out
  const keys = value && !sourceKeys.includes(value) ? [value, ...sourceKeys] : sourceKeys;
  return (
    <TextField
      select
      fullWidth
      label="Connection"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      helperText={helperText}
      InputLabelProps={{ shrink: true }}
      SelectProps={{ displayEmpty: true, renderValue: (v) => (v ? sources.nameOf(String(v)) : emptyLabel) }}
    >
      <MenuItem value="" sx={{ minHeight: 44, whiteSpace: 'normal' }}>
        {emptyLabel}
      </MenuItem>
      {keys.map((key) => {
        const database = sources.sources?.find((s) => s.key === key)?.databaseName;
        return (
          <MenuItem key={key} value={key} sx={{ minHeight: 44, whiteSpace: 'normal' }}>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
                {sources.nameOf(key)}
              </Typography>
              {database && (
                <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
                  Database {database}
                </Typography>
              )}
            </Box>
          </MenuItem>
        );
      })}
    </TextField>
  );
}
