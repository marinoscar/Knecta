/**
 * Small pieces of the Domains tab (SMQ.21): the status chip of a domain, the
 * words for where it came from, and the domain picker of a dataset. Colour is
 * never the only signal: the chip carries an icon and words.
 */
import { Autocomplete, Chip, TextField } from '@mui/material';
import { CheckCircleOutline as AcceptedIcon, EditOutlined as EditedIcon, HourglassEmpty as SuggestedIcon } from '@mui/icons-material';
import type { DomainOrigin, DomainStatus } from '../../../services/semanticModelDomains';

export const UNASSIGNED_LABEL = 'Unassigned';

export const DOMAIN_STATUS_LABEL: Record<DomainStatus, string> = {
  suggested: 'Suggested',
  accepted: 'Accepted',
  edited: 'Edited by you',
};

const STATUS_COLOR: Record<DomainStatus, 'warning' | 'success' | 'info'> = { suggested: 'warning', accepted: 'success', edited: 'info' };
const STATUS_ICON: Record<DomainStatus, typeof AcceptedIcon> = { suggested: SuggestedIcon, accepted: AcceptedIcon, edited: EditedIcon };

/** "Suggested", "Accepted" or "Edited by you", in the style of the review chips. */
export function DomainStatusChip({ status }: { status: DomainStatus }) {
  const Icon = STATUS_ICON[status];
  return <Chip size="small" color={STATUS_COLOR[status]} icon={<Icon aria-hidden />} label={DOMAIN_STATUS_LABEL[status]} data-domain-status={status} sx={{ maxWidth: '100%', flexShrink: 0 }} />;
}

/** Where a domain came from, as a sentence. */
export const DOMAIN_ORIGIN_TEXT: Record<DomainOrigin, string> = {
  schema: 'From the database schema',
  ai: 'Suggested by AI',
  user: 'Added by you',
};

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

interface Option {
  value: string | null;
  label: string;
}

export interface DomainPickerProps {
  /** The domain names to offer; "Unassigned" is always offered first. */
  domains: readonly string[];
  /** The current domain; null for none. */
  value: string | null;
  onChange: (domain: string | null) => void;
  /** The accessible name ("Domain of orders"). */
  label: string;
  disabled?: boolean;
}

/** The domain of one dataset: the domains of the model and "Unassigned". */
export function DomainPicker({ domains, value, onChange, label, disabled }: DomainPickerProps) {
  const options: Option[] = [{ value: null, label: UNASSIGNED_LABEL }, ...domains.map((d) => ({ value: d, label: d }))];
  const current = options.find((o) => o.value === value) ?? options[0];
  return (
    <Autocomplete
      size="small"
      disableClearable
      autoHighlight
      disabled={disabled}
      options={options}
      value={current}
      getOptionLabel={(o) => o.label}
      isOptionEqualToValue={(a, b) => a.value === b.value}
      onChange={(_e, next) => {
        if (next.value !== current.value) onChange(next.value);
      }}
      renderOption={(props, o) => (
        <li {...props} key={o.value ?? '\u0000unassigned'} style={{ minHeight: 44, overflowWrap: 'anywhere' }}>
          {o.label}
        </li>
      )}
      renderInput={(params) => <TextField {...params} inputProps={{ ...params.inputProps, 'aria-label': label }} />}
      sx={{ minWidth: 180, '& .MuiInputBase-root': { minHeight: 44 }, '& .MuiInputBase-input': { color: current.value === null ? 'text.secondary' : undefined } }}
    />
  );
}
