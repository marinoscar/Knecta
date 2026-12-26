// "N running" in the top bar and what is behind it (#830): the person's own
// background work on every page, and what finished today. Hidden while nothing
// runs, unless it is open: the last job then ends in front of the person.
//
// A dialog with lists of links, not a `menu`: its rows hold several lines and
// two headed lists, which a menu's items cannot say. A popover from `sm` up,
// a full-width bottom sheet below it.
import AutorenewIcon from '@mui/icons-material/Autorenew';
import BlockIcon from '@mui/icons-material/Block';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import PriorityHighIcon from '@mui/icons-material/PriorityHigh';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { Box, Button, ButtonBase, Drawer, IconButton, LinearProgress, Popover, Stack, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useId, useRef, useState, type ElementType, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { useMyJobs } from '../../hooks/useMyJobs';
import type { MyJob } from '../../services/jobs';
import { isJobLive } from '../../types/jobProgress';
import { ConnectionNotice, DateTime, useDisplayTimeZone } from '../../ui';
import { endedAt, finishedToday, jobPercent, outcomeOf, runningTitle, stepLine, WORK_TEXT, type OutcomeTone } from './workInProgressText';

/** The button and its panel. Renders nothing while nothing runs. */
export function ShellWorkInProgress() {
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { items, unavailable, failing } = useMyJobs(open);
  const timeZone = useDisplayTimeZone();

  const live = items.filter((job) => isJobLive(job.progress));
  if (live.length === 0 && !open) return null;

  const close = () => setOpen(false);
  const count = `${live.length} running`;
  const paper = { role: 'dialog', 'aria-labelledby': titleId };
  const panel = <WorkPanel titleId={titleId} live={live} finished={finishedToday(items, new Date(), timeZone)} incomplete={unavailable.length > 0} failing={failing} onClose={close} />;

  return (
    <>
      <Button
        ref={button}
        variant="outlined"
        startIcon={<AutorenewIcon />}
        onClick={() => setOpen(true)}
        aria-label={`${count}, show work in progress`}
        aria-haspopup="dialog"
        aria-expanded={open}
        sx={{ flexShrink: 0, mr: { xs: 1, sm: 1.5 }, minWidth: 0, minHeight: { xs: 44, sm: 36 }, px: { xs: 1.25, sm: 2 }, borderRadius: 5, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
      >
        {/* Beside the brand, the theme toggle and the avatar a 360 px bar has room for the number only. */}
        {isPhone ? live.length : count}
      </Button>
      {isPhone ? (
        <Drawer
          anchor="bottom"
          open={open}
          onClose={close}
          PaperProps={{ ...paper, sx: { borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80vh', pb: 'env(safe-area-inset-bottom)' } }}
        >
          {panel}
        </Drawer>
      ) : (
        <Popover
          open={open}
          onClose={close}
          anchorEl={() => button.current as HTMLButtonElement}
          anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
          transformOrigin={{ horizontal: 'right', vertical: 'top' }}
          slotProps={{ paper: { ...paper, sx: { mt: 1, width: 400 } } as object }}
        >
          {panel}
        </Popover>
      )}
    </>
  );
}

interface WorkPanelProps {
  titleId: string;
  live: MyJob[];
  finished: MyJob[];
  /** Some job types could not be read. */
  incomplete: boolean;
  failing: boolean;
  onClose: () => void;
}

function WorkPanel({ titleId, live, finished, incomplete, failing, onClose }: WorkPanelProps) {
  const finishedId = useId();
  return (
    <Box sx={{ py: 1.5 }}>
      <Stack direction="row" sx={{ px: 2.5, alignItems: 'center', justifyContent: 'space-between' }}>
        <Heading id={titleId}>{WORK_TEXT.title}</Heading>
        <IconButton onClick={onClose} aria-label="Close" edge="end" sx={{ width: 44, height: 44 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Stack>
      {failing && <ConnectionNotice sx={{ mx: 2.5, mt: 1, mb: 1 }}>{WORK_TEXT.connectionLost}</ConnectionNotice>}
      {live.length > 0 ? (
        <Rows labelledBy={titleId}>
          {live.map((job) => (
            <RowLink key={`${job.type}:${job.id}`} job={job} divider onClick={onClose}>
              <LiveJob job={job} />
            </RowLink>
          ))}
        </Rows>
      ) : (
        <Typography variant="body2" color="text.secondary" sx={{ px: 2.5, py: 1 }}>
          {WORK_TEXT.nothingRuns}
        </Typography>
      )}
      {finished.length > 0 && (
        <>
          <Box sx={{ px: 2.5, pt: 2, pb: 0.5 }}>
            <Heading id={finishedId}>{WORK_TEXT.finished}</Heading>
          </Box>
          <Rows labelledBy={finishedId}>
            {finished.map((job) => (
              <RowLink key={`${job.type}:${job.id}`} job={job} onClick={onClose}>
                <FinishedJob job={job} />
              </RowLink>
            ))}
          </Rows>
        </>
      )}
      {incomplete && (
        <Typography variant="body2" color="text.secondary" sx={{ px: 2.5, pt: 1.5, pb: 1 }}>
          {WORK_TEXT.unavailable}
        </Typography>
      )}
    </Box>
  );
}

const Heading = ({ id, children }: { id: string; children: ReactNode }) => (
  <Typography id={id} component="h2" sx={{ fontSize: 16, fontWeight: 600 }}>
    {children}
  </Typography>
);

const Rows = ({ labelledBy, children }: { labelledBy: string; children: ReactNode }) => (
  // Safari drops the list role of a list without markers
  <Box component="ul" role="list" aria-labelledby={labelledBy} sx={{ listStyle: 'none', m: 0, p: 0 }}>
    {children}
  </Box>
);

/** The whole row opens the page of the job. */
function RowLink({ job, divider = false, onClick, children }: { job: MyJob; divider?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Box component="li">
      <ButtonBase
        component={RouterLink}
        to={job.href}
        onClick={onClick}
        sx={{
          display: 'block',
          width: '100%',
          minHeight: 44,
          px: 2.5,
          textAlign: 'left',
          '&:hover': { bgcolor: 'action.hover' },
          '&.Mui-focusVisible': { bgcolor: 'action.focus', outline: (theme) => `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
        }}
      >
        <Box sx={{ py: divider ? 1.75 : 1, ...(divider && { borderBottom: 1, borderColor: 'divider' }) }}>{children}</Box>
      </ButtonBase>
    </Box>
  );
}

function LiveJob({ job }: { job: MyJob }) {
  const percent = jobPercent(job);
  return (
    <>
      <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between' }}>
        <Typography component="div" variant="body2" sx={{ fontWeight: 600, minWidth: 0 }}>
          {runningTitle(job)}
        </Typography>
        {percent !== null && (
          <Typography component="div" variant="body2" color="primary" sx={{ flex: 'none', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
            {`${percent}%`}
          </Typography>
        )}
      </Stack>
      {job.subject.name && (
        <Typography component="div" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {job.subject.name}
        </Typography>
      )}
      {/* The link already reads out the percentage. */}
      <LinearProgress aria-hidden variant={percent === null ? 'indeterminate' : 'determinate'} value={percent ?? undefined} sx={{ my: 1, height: 6, borderRadius: 3 }} />
      <Typography component="div" variant="body2" color="text.secondary">
        {stepLine(job)}
      </Typography>
    </>
  );
}

const TONE_ICON: Record<OutcomeTone, { Icon: ElementType; color: string }> = {
  success: { Icon: CheckIcon, color: 'success.main' },
  warning: { Icon: WarningAmberIcon, color: 'warning.main' },
  error: { Icon: PriorityHighIcon, color: 'error.main' },
  neutral: { Icon: BlockIcon, color: 'text.secondary' },
};

function FinishedJob({ job }: { job: MyJob }) {
  const { text, tone, action } = outcomeOf(job);
  const { Icon, color } = TONE_ICON[tone];
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', minHeight: 28 }}>
      <Icon aria-hidden sx={{ flex: 'none', fontSize: 18, color }} />
      <Typography component="div" variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {[text, job.subject.name].filter(Boolean).join(' · ')}
      </Typography>
      <Typography component="div" variant="body2" color={action ? 'primary' : 'text.secondary'} sx={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>
        {action ?? <DateTime value={endedAt(job)} format="time" interactive={false} />}
      </Typography>
    </Stack>
  );
}
