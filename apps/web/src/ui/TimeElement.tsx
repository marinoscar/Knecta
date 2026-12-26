// The <time> element of <DateTime> and <RelativeTime>: the exact local and UTC
// time on hover, focus or tap. Inside a link or a button (`interactive={false}`)
// it is plain text with the two lines as its `title`.
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import { formatDateTime, formatUtc } from './time';

/** How long a tap keeps the tooltip open. */
const TAP_OPEN_MS = 4_000;

export interface TimeElementProps {
  date: Date;
  timeZone: string;
  text: string;
  interactive: boolean;
}

export function TimeElement({ date, timeZone, text, interactive }: TimeElementProps) {
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const local = formatDateTime(date, { timeZone });
  const utc = formatUtc(date);

  if (!interactive) {
    return (
      <time dateTime={date.toISOString()} title={`${local}\n${utc}`}>
        {text}
      </time>
    );
  }

  const show = () => {
    clearTimeout(timer.current);
    setOpen(true);
  };
  const hide = () => {
    clearTimeout(timer.current);
    setOpen(false);
  };

  return (
    <Tooltip
      // The tooltip describes the element; the visible text stays its name.
      describeChild
      open={open}
      onOpen={show}
      onClose={hide}
      disableFocusListener
      disableTouchListener
      title={
        <>
          <Box component="span" sx={{ display: 'block' }}>
            {local}
          </Box>
          <Box component="span" sx={{ display: 'block' }}>
            {utc}
          </Box>
        </>
      }
    >
      <Box
        component="time"
        dateTime={date.toISOString()}
        tabIndex={0}
        onFocus={show}
        onBlur={hide}
        onTouchStart={() => {
          touched.current = true;
        }}
        onClick={() => {
          show();
          if (touched.current) timer.current = setTimeout(() => setOpen(false), TAP_OPEN_MS);
          touched.current = false;
        }}
        sx={{ borderRadius: 0.5, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}
      >
        {text}
      </Box>
    </Tooltip>
  );
}
