import type { ReactNode } from 'react';
import { Box, Button, Chip, Tooltip } from '@mui/material';
import { BookmarkAddOutlined as SaveQueryIcon, Code as CodeIcon } from '@mui/icons-material';
import type { DataChatMessage } from '../../types';
import { StatusChip } from '../../ui';
import { verificationMessageDisplay } from './verificationStatus';
import { verifiedQueryLabelOf } from './verifiedQuery';
import { connectionsRead } from './answerSources';
import { AnswerModelName } from './answerModel';
import { ConnectionsChip } from './ConnectionsChip';

interface AnswerStatusRowProps {
  message: DataChatMessage;
  /** Opens the Insights panel at its SQL section; the button is hidden without it. */
  onViewSql?: () => void;
  /** "Save as verified query" (DA2.15), for users with ontologies:write. */
  onMarkVerified?: () => void;
  /** Actions on the right of the row (the answer feedback of #351 goes here). */
  actions?: ReactNode;
}

/**
 * The last row of the answer card (DA4.21, #355): verification, dataset count,
 * the verified-query badge, the model's name and View SQL on the left; answer actions on the
 * right. Wraps on a phone; every button is 44 px high.
 */
export function AnswerStatusRow({ message, onViewSql, onMarkVerified, actions }: AnswerStatusRowProps) {
  const metadata = message.metadata;
  const display = verificationMessageDisplay(metadata?.verificationReport);
  const datasetCount = metadata?.evidence?.datasets?.length ?? metadata?.datasetsUsed?.length ?? 0;
  const verified = verifiedQueryLabelOf(message);

  return (
    <Box
      data-testid="answer-status-row"
      onClick={(e) => e.stopPropagation()}
      sx={{
        mt: 1.5,
        pt: 1.5,
        borderTop: 1,
        borderColor: 'divider',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 1,
      }}
    >
      {display && <Chip label={display.label} color={display.color} size="small" variant="outlined" />}
      {datasetCount > 0 && (
        <Chip size="small" variant="outlined" label={`${datasetCount} ${datasetCount === 1 ? 'dataset' : 'datasets'}`} />
      )}
      <ConnectionsChip sourceKeys={connectionsRead(metadata)} />
      {verified && (
        <Tooltip title={`Follows the verified query “${verified.question}”`}>
          <span>
            <StatusChip status="succeeded" label="Based on a verified query" />
          </span>
        </Tooltip>
      )}
      <AnswerModelName metadata={metadata} />
      {onViewSql && (
        <Button size="small" variant="outlined" startIcon={<CodeIcon />} onClick={onViewSql} sx={{ minHeight: 44 }}>
          View SQL
        </Button>
      )}
      {onMarkVerified && (
        <Button size="small" variant="text" startIcon={<SaveQueryIcon />} onClick={onMarkVerified} sx={{ minHeight: 44 }}>
          Save as verified query
        </Button>
      )}
      {actions && (
        <Box
          sx={{ ml: { sm: 'auto' }, width: { xs: '100%', sm: 'auto' }, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 1 }}
          data-testid="answer-actions"
        >
          {actions}
        </Box>
      )}
    </Box>
  );
}
