/**
 * What the reader of an Ossie 0.3 document must know (#768): the version that
 * was read, that it is a development version, that the model is stored as
 * 0.1.1, and what of the document is left out, by reason. Shown by the
 * import's dry run and by the YAML tab's Validate. Nothing for a 0.1.1 document.
 */
import { Alert, AlertTitle, Box, Typography } from '@mui/material';
import { isOssie03, type LossyMapping } from '../../../services/semanticModelInterchange';
import { KeyList } from './KeyList';
import { leftOutGroups } from './ossie03';

/** A document can name any number of dialects and vendors, each its own reason. */
const MAX_REASONS = 20;

export interface Ossie03NoticeProps {
  specVersion: string;
  lossy?: LossyMapping[];
  when: 'import' | 'validate';
}

export function Ossie03Notice({ specVersion, lossy = [], when }: Ossie03NoticeProps) {
  if (!isOssie03(specVersion)) return null;
  const groups = leftOutGroups(lossy);
  const n = lossy.length;
  return (
    <>
      <Alert severity="info" data-testid="ossie-03-version">
        {`This is an Ossie ${specVersion} document. 0.3 is a development version and may still change. `}
        {when === 'import' ? 'The model is stored as Ossie 0.1.1.' : 'An import would store the model as Ossie 0.1.1.'}
      </Alert>
      {n > 0 && (
        <Alert severity="warning" data-testid="ossie-03-left-out" sx={{ '& .MuiAlert-message': { minWidth: 0, flex: 1 } }}>
          <AlertTitle>{`${n.toLocaleString('en-US')} ${n === 1 ? 'item' : 'items'} ${when === 'import' ? 'will' : 'would'} be left out`}</AlertTitle>
          {n === 1 ? 'Knecta has no place for this part' : 'Knecta has no place for these parts'} of the document.
          <Box component="ul" aria-label="Left out of the import" sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {groups.slice(0, MAX_REASONS).map((g) => (
              <Box component="li" key={g.sentence} sx={{ mt: 1.5 }}>
                <KeyList title={<Typography variant="body2">{g.sentence}</Typography>} keys={g.names} color="default" />
              </Box>
            ))}
          </Box>
          {groups.length > MAX_REASONS && (
            <Typography variant="body2" sx={{ mt: 1.5 }}>{`and ${(groups.length - MAX_REASONS).toLocaleString('en-US')} more reasons`}</Typography>
          )}
        </Alert>
      )}
    </>
  );
}
