/** "Query history" of the connection that is edited (#1349): the switch, how many days, and whose queries to leave out. */
import { useId } from 'react';
import { Box, Button, Divider, FormControlLabel, FormHelperText, Switch, TextField, Typography } from '@mui/material';
import { HISTORY_DAYS_RANGE } from '../../services/connectionQueryHistory';
import { QueryHistoryPermission } from './QueryHistoryPermission';
import { daysError, loginsError, type QueryHistoryForm } from './useQueryHistoryForm';

export function QueryHistorySection({ form, connectionName, disabled }: { form: QueryHistoryForm; connectionName: string; disabled: boolean }) {
  const { state, stored, values, set } = form;
  const heading = useId();
  const help = useId();
  if (state === 'loading' || state === 'hidden') return null;
  const badDays = daysError(values.days);
  const badLogins = loginsError(values.logins);
  const window = stored?.windowDays ?? null;
  return (
    <Box component="section" aria-labelledby={heading} sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <Divider />
      <Box>
        <Typography id={heading} variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
          Query history
        </Typography>
        <Typography variant="body2" color="text.secondary">
          The data source keeps the queries that people ran. Knecta can learn from them how tables are joined, filtered and calculated. It keeps neither the text of a query nor who ran it.
        </Typography>
      </Box>
      {state === 'failed' || !stored ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
          <Typography role="status" variant="body2" color="text.secondary">
            The query history settings could not be read.
          </Typography>
          <Button size="small" onClick={form.retry} sx={{ minHeight: 44 }}>
            Try again
          </Button>
        </Box>
      ) : (
        <>
          <Box>
            <FormControlLabel
              control={<Switch checked={values.enabled} onChange={(e) => set({ enabled: e.target.checked })} disabled={disabled} inputProps={{ 'aria-describedby': help }} />}
              label="Learn from query history"
              sx={{ minHeight: 44 }}
            />
            <FormHelperText id={help} sx={{ mt: 0 }}>
              For every semantic model that uses this connection. A person can still leave it out of a new model.
            </FormHelperText>
          </Box>
          {stored.access === 'needs_permission' && (
            <QueryHistoryPermission grantSql={stored.grantSql} connectionName={connectionName}>
              <Typography variant="body2" color="warning.main">
                Query history needs one permission from your administrator.
              </Typography>
            </QueryHistoryPermission>
          )}
          {stored.access === 'yes' && window !== null && window < Number(values.days) && (
            <Typography variant="body2" color="text.secondary">
              This login can look back {window} days only.
            </Typography>
          )}
          {stored.access === 'unknown' && (
            <Typography role="status" variant="body2" color="text.secondary">
              The data source did not answer, so Knecta does not know yet whether this login may read it. You can save these settings.
            </Typography>
          )}
          <TextField
            label="Days to look back"
            type="number"
            value={values.days}
            onChange={(e) => set({ days: e.target.value })}
            disabled={disabled}
            error={badDays !== null}
            helperText={badDays ?? '7 to 365'}
            inputProps={{ ...HISTORY_DAYS_RANGE, step: 1 }}
            sx={{ width: { xs: '100%', sm: 200 } }}
          />
          <TextField
            label="Logins to leave out"
            fullWidth
            multiline
            minRows={2}
            maxRows={8}
            value={values.logins}
            onChange={(e) => set({ logins: e.target.value })}
            disabled={disabled}
            error={badLogins !== null}
            helperText={badLogins ?? 'One per line, such as the login of a scheduled job. The login of this connection is always left out.'}
          />
        </>
      )}
    </Box>
  );
}
