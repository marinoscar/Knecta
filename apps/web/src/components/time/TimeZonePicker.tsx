// The zone search of the app: a field and a list of IANA zones, each with its
// offset and the time there now. Controlled; used by the profile page and by
// the schedule forms (docs/specs/TIME-ZONES.md).
import { Box, Divider, TextField, Typography } from '@mui/material';
import { useId, useMemo, useState, type KeyboardEvent } from 'react';

import { formatOffset, formatTime, listTimeZones } from '../../ui';
import { useMinuteTick } from '../../ui/useMinuteTick';
import { searchZones } from './zoneSearch';

/** The most rows the list renders, `UTC` not counted. */
export const MAX_ZONE_ROWS = 50;

export interface TimeZonePickerProps {
  /** The chosen zone id. */
  value: string;
  onChange: (zone: string) => void;
  disabled?: boolean;
}

export function TimeZonePicker({ value, onChange, disabled = false }: TimeZonePickerProps) {
  const [query, setQuery] = useState('');
  const [activeZone, setActiveZone] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const id = useId();
  useMinuteTick();
  const now = new Date();

  // `UTC` is listed on its own, last. A saved name the browser lists under
  // another one (Asia/Kolkata) is kept as it is.
  const zones = useMemo(() => {
    const listed = listTimeZones().filter((zone) => zone !== 'UTC');
    return value === 'UTC' || listed.includes(value) ? listed : [value, ...listed];
  }, [value]);

  const matches = useMemo(() => {
    const found = searchZones(zones, query);
    // The chosen zone leads, so that it is in sight without scrolling.
    return found.includes(value) ? [value, ...found.filter((zone) => zone !== value)] : found;
  }, [zones, query, value]);

  const rows = matches.slice(0, MAX_ZONE_ROWS);
  const more = matches.length - rows.length;
  const options = [...rows, 'UTC'];
  const fallback = !query && value === 'UTC' ? 'UTC' : options[0];
  const active = activeZone && options.includes(activeZone) ? activeZone : fallback;

  const optionId = (zone: string) => `${id}-${zone}`;

  const choose = (zone: string) => {
    if (disabled) return;
    setActiveZone(zone);
    onChange(zone);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = options[Math.min(options.length - 1, Math.max(0, options.indexOf(active) + step))];
      setActiveZone(next);
      document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    } else if (event.key === 'Escape' && query) {
      // Clears the search first; a second Escape reaches a dialog around it.
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
      setActiveZone(null);
    }
  };

  const row = (zone: string) => {
    const selected = zone === value;
    return (
      <Box
        key={zone}
        id={optionId(zone)}
        role="option"
        aria-selected={selected}
        aria-disabled={disabled || undefined}
        // The focus stays in the field.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => choose(zone)}
        sx={{
          display: 'flex',
          // On a phone every row has two lines: ids are too long to share one.
          flexDirection: { xs: 'column', sm: 'row' },
          alignItems: { xs: 'flex-start', sm: 'center' },
          justifyContent: { xs: 'center', sm: 'space-between' },
          columnGap: 2,
          px: 1.5,
          py: 0.5,
          minHeight: { xs: 44, sm: 36 },
          // Rows keep their height in the scrolling list.
          boxSizing: 'border-box',
          borderRadius: 1,
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? 0.5 : 1,
          bgcolor: selected ? 'action.selected' : 'transparent',
          '&:hover': { bgcolor: selected ? 'action.selected' : 'action.hover' },
          outline: focused && zone === active ? '2px solid' : 'none',
          outlineColor: 'primary.main',
          outlineOffset: -2,
        }}
      >
        <Typography
          variant="body2"
          sx={{ minWidth: 0, overflowWrap: 'anywhere', fontWeight: selected ? 600 : 400, color: selected ? 'primary.main' : 'text.primary' }}
        >
          {zone}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
          {formatOffset(zone, now)} · now {formatTime(now, { timeZone: zone })}
        </Typography>
      </Box>
    );
  };

  return (
    <Box>
      <TextField
        fullWidth
        label="Search a city or a zone"
        value={query}
        disabled={disabled}
        autoComplete="off"
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveZone(null);
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        inputProps={{
          role: 'combobox',
          'aria-expanded': true,
          'aria-controls': `${id}-list`,
          'aria-autocomplete': 'list',
          'aria-activedescendant': optionId(active),
          spellCheck: false,
        }}
      />
      <Box id={`${id}-list`} role="listbox" aria-label="Time zones" sx={{ mt: 1 }}>
        <Box role="presentation" sx={{ maxHeight: 264, overflowY: 'auto' }}>
          {rows.map(row)}
        </Box>
        {query && rows.length === 0 && searchZones(['UTC'], query).length === 0 && (
          <Typography role="presentation" variant="body2" color="text.secondary" sx={{ px: 1.5, py: 1 }}>
            No zone matches your search.
          </Typography>
        )}
        {more > 0 && (
          <Typography role="presentation" variant="caption" color="text.secondary" component="p" sx={{ px: 1.5, pt: 0.5 }}>
            {more} more {more === 1 ? 'matches' : 'match'}
          </Typography>
        )}
        <Divider role="presentation" sx={{ my: 0.5 }} />
        {row('UTC')}
      </Box>
    </Box>
  );
}
