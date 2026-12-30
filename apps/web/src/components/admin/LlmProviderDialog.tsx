import { useId, useRef, useState, type FormEvent } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';

import { testLlmProviderConfig } from '../../services/api';
import type { AdminLlmProvider, CreateLlmProviderRequest, LlmProviderTestResult, LLMProviderType, UpdateLlmProviderRequest } from '../../types';
import { ErrorBanner, useBreakpoint } from '../../ui';
import { llmErrorText } from './llmErrors';
import { LlmProviderTestChecks, modelTestOutcome, useShowResult } from './LlmProviderTestChecks';
import { MASKED, PROVIDER_TYPES, PROVIDER_TYPE_LIST, sameAddress, serverAddressProblem, STRUCTURED_OUTPUT_WAYS, structuredOutputLabel, type ProviderField } from './llmProviderTypes';

const MAX_HEADERS = 10;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
/** A stored secret goes only to the address it was given for. */
const ADDRESS_FIELDS = ['baseUrl', 'endpoint', 'host', 'account'];
const TARGET = { width: 44, height: 44 } as const;

interface HeaderRow {
  id: number;
  name: string;
  value: string;
  /** The value is stored and not shown; it stays while nobody types another. */
  stored: boolean;
}

/** How servers differ (`openai_compatible`), with the server's own defaults. */
interface ServerDifferences {
  structuredOutput: string;
  sendsReasoningEffort: boolean;
  maxTokensField: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface LlmProviderDialogProps {
  /** The provider to edit; none to add one. */
  provider?: AdminLlmProvider | null;
  /** Names of the other providers: several of one type are told apart by them. */
  existingNames?: string[];
  onClose: () => void;
  onSave: (data: CreateLlmProviderRequest | UpdateLlmProviderRequest) => Promise<void>;
}

/**
 * Adds a provider or edits one: its type, name, address, key and, for a server
 * of one's own, headers and what makes it differ from others. "Test" reaches
 * it before anything is saved. Mounted while open.
 */
export function LlmProviderDialog({ provider, existingNames = [], onClose, onSave }: LlmProviderDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const advancedId = useId();
  const stored = provider?.config ?? {};
  const [type, setType] = useState<LLMProviderType>((provider?.type as LLMProviderType) ?? 'openai');
  const [name, setName] = useState(provider?.name ?? PROVIDER_TYPES.openai.defaultName);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((provider ? PROVIDER_TYPES[provider.type as LLMProviderType].fields : []).map((f) => [f.key, f.type === 'password' ? '' : text(stored[f.key])])),
  );
  const [removedSecrets, setRemovedSecrets] = useState<string[]>([]);
  const [shown, setShown] = useState<string[]>([]);
  const nextRow = useRef(MAX_HEADERS);
  const [headers, setHeaders] = useState<HeaderRow[]>(() => Object.keys((stored.headers as object | undefined) ?? {}).map((key, i) => ({ id: i, name: key, value: '', stored: true })));
  const [differences, setDifferences] = useState<ServerDifferences>({
    structuredOutput: text(stored.structuredOutput) || 'json_schema',
    sendsReasoningEffort: stored.sendsReasoningEffort === true,
    maxTokensField: text(stored.maxTokensField) || 'max_tokens',
  });
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<LlmProviderTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const outcomeRef = useShowResult<HTMLDivElement>(result ?? error);
  const [checked, setChecked] = useState(false);
  const testRun = useRef(0);

  const def = PROVIDER_TYPES[type];
  const ownServer = type === 'openai_compatible';
  const addressChanged = provider != null && def.fields.some((f) => ADDRESS_FIELDS.includes(f.key) && !sameAddress(values[f.key] ?? '', text(stored[f.key])));
  const isStored = (field: ProviderField) => provider != null && field.type === 'password' && Boolean(stored[field.key]) && !addressChanged && !removedSecrets.includes(field.key);

  /** Every change makes the last test result old. */
  const touch = () => {
    testRun.current += 1;
    setResult(null);
    setError(null);
    setBusy((b) => (b === 'test' ? null : b));
  };

  const problemOf = (field: ProviderField): string | null => {
    const value = (values[field.key] ?? '').trim();
    if (value === '') return field.required && !isStored(field) ? `${field.label} is required` : null;
    return field.key === 'baseUrl' ? serverAddressProblem(value) : null;
  };
  const headerProblem = (row: HeaderRow): string | null => {
    if (!HEADER_NAME.test(row.name.trim())) return 'Give the header a name without spaces';
    if (headers.some((h) => h.id !== row.id && h.name.trim().toLowerCase() === row.name.trim().toLowerCase())) return 'This header is already in the list';
    if (row.value === '' && (!row.stored || addressChanged)) return 'Give the header a value';
    return null;
  };
  const settingsValid = def.fields.every((f) => problemOf(f) === null) && (!ownServer || headers.every((h) => headerProblem(h) === null));
  const nameProblem =
    name.trim() === '' ? 'Name is required' : existingNames.some((n) => n.trim().toLowerCase() === name.trim().toLowerCase()) ? `Another provider is already called "${name.trim()}"` : null;

  const buildConfig = (): Record<string, unknown> => {
    const config: Record<string, unknown> = {};
    for (const field of def.fields) {
      const value = (values[field.key] ?? '').trim();
      if (value !== '') config[field.key] = value;
      else if (isStored(field)) config[field.key] = MASKED;
      // Left out, the API would keep the stored one, or refuse it for another address.
      else if (provider && field.type === 'password' && stored[field.key]) config[field.key] = null;
    }
    if (ownServer) {
      // On an edit an empty list says that there are none any more.
      if (headers.length > 0 || provider) config.headers = Object.fromEntries(headers.map((h) => [h.name.trim(), h.value === '' ? MASKED : h.value]));
      Object.assign(config, differences);
    }
    return config;
  };

  const secretTyped = def.fields.some((f) => f.type === 'password' && (values[f.key] ?? '').trim() !== '');
  const storedHeaders = Object.keys((stored.headers as object | undefined) ?? {});
  const settingsChanged =
    !provider ||
    secretTyped ||
    removedSecrets.length > 0 ||
    def.fields.some((f) => f.type !== 'password' && (values[f.key] ?? '').trim() !== text(stored[f.key])) ||
    (ownServer &&
      (headers.some((h) => h.value !== '') ||
        headers.map((h) => h.name.trim()).join('\n') !== storedHeaders.join('\n') ||
        differences.structuredOutput !== (text(stored.structuredOutput) || 'json_schema') ||
        differences.sendsReasoningEffort !== (stored.sendsReasoningEffort === true) ||
        differences.maxTokensField !== (text(stored.maxTokensField) || 'max_tokens')));

  const test = async () => {
    setChecked(true);
    if (!settingsValid) return;
    const run = ++testRun.current;
    setBusy('test');
    setResult(null);
    setError(null);
    try {
      // The settings of an own server name no model: one of its list lets all three checks run.
      const model = ownServer ? (provider?.models.find((m) => m.enabled) ?? provider?.models[0])?.model : undefined;
      const answer = await testLlmProviderConfig({ type, config: buildConfig(), ...(model && { model }), ...(provider && { providerId: provider.id }) });
      if (run === testRun.current) setResult(answer);
    } catch (err) {
      if (run === testRun.current) setError(llmErrorText(err, { provider: name.trim() }));
    } finally {
      if (run === testRun.current) setBusy(null);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setChecked(true);
    if (nameProblem !== null || !settingsValid || busy !== null) return;
    setBusy('save');
    setError(null);
    try {
      await onSave(provider ? { name: name.trim(), ...(settingsChanged && { config: buildConfig() }) } : { type, name: name.trim(), enabled: true, isDefault: false, config: buildConfig() });
      onClose();
    } catch (err) {
      setError(llmErrorText(err, { provider: name.trim() }));
      setBusy(null);
    }
  };

  const changeType = (next: LLMProviderType) => {
    setType(next);
    if (name.trim() === '' || name === def.defaultName) setName(PROVIDER_TYPES[next].defaultName);
    setValues({});
    setHeaders([]);
    setChecked(false);
    touch();
  };

  const changeHeader = (id: number, change: Partial<HeaderRow>) => {
    setHeaders((rows) => rows.map((r) => (r.id === id ? { ...r, ...change } : r)));
    touch();
  };

  const acceptProposal = (structuredOutput: string) => {
    setDifferences((d) => ({ ...d, structuredOutput }));
    touch();
  };

  const outcome = result && modelTestOutcome(result);
  const saving = busy === 'save';
  const close = saving ? undefined : onClose;

  const renderField = (field: ProviderField) => {
    const secret = field.type === 'password';
    const keep = isStored(field);
    const problem = checked ? problemOf(field) : null;
    const visible = shown.includes(field.key);
    const help = keep
      ? 'A key is stored. Leave this empty to keep it.'
      : secret && addressChanged && stored[field.key]
        ? `The address changed. Enter the key again${field.required ? '.' : ', or leave this empty if the server needs none.'}`
        : removedSecrets.includes(field.key) && (values[field.key] ?? '') === ''
          ? 'The stored key is deleted when you save.'
        : secret
          ? 'Stored encrypted and never shown again'
          : field.helperText;
    return (
      <Box key={field.key}>
        <TextField
          fullWidth
          label={field.required ? field.label : `${field.label} (optional)`}
          required={field.required && !keep}
          type={secret && !visible ? 'password' : 'text'}
          value={values[field.key] ?? ''}
          disabled={saving}
          onChange={(e) => {
            setValues((v) => ({ ...v, [field.key]: e.target.value }));
            touch();
          }}
          placeholder={keep ? MASKED : field.placeholder}
          error={problem !== null}
          helperText={problem ?? help}
          inputProps={{ autoCapitalize: 'none', spellCheck: false, autoComplete: secret ? 'new-password' : 'off', ...(field.type === 'url' && { inputMode: 'url' as const }) }}
          InputProps={
            secret
              ? {
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        edge="end"
                        aria-label={visible ? `Hide ${field.label}` : `Show ${field.label}`}
                        onClick={() => setShown((s) => (visible ? s.filter((k) => k !== field.key) : [...s, field.key]))}
                        sx={TARGET}
                      >
                        {visible ? <VisibilityOff /> : <Visibility />}
                      </IconButton>
                    </InputAdornment>
                  ),
                }
              : undefined
          }
        />
        {keep && !field.required && (
          <Button
            size="small"
            sx={{ minHeight: 44 }}
            onClick={() => {
              setRemovedSecrets((r) => [...r, field.key]);
              touch();
            }}
          >
            Remove the stored key
          </Button>
        )}
      </Box>
    );
  };

  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{provider ? 'Edit provider' : 'Add provider'}</DialogTitle>
      <Box component="form" onSubmit={save} noValidate sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flexGrow: 1 }}>
        <DialogContent dividers>
          <Stack spacing={2.5}>
            <TextField
              select
              fullWidth
              required
              label="Provider type"
              value={type}
              // A stored provider keeps its type: its settings belong to it.
              disabled={provider != null || saving}
              onChange={(e) => changeType(e.target.value as LLMProviderType)}
            >
              {PROVIDER_TYPE_LIST.map((t) => (
                <MenuItem key={t} value={t}>
                  {PROVIDER_TYPES[t].choiceLabel ?? PROVIDER_TYPES[t].label}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              fullWidth
              required
              label="Name"
              value={name}
              disabled={saving}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              error={checked && nameProblem !== null}
              helperText={checked ? nameProblem : undefined}
              inputProps={{ maxLength: 100 }}
            />
            {def.fields.map(renderField)}
            {ownServer && (
              <Accordion variant="outlined" disableGutters sx={{ borderRadius: 1, '&::before': { display: 'none' } }}>
                <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls={advancedId}>
                  <Typography variant="subtitle2">Advanced settings (optional)</Typography>
                </AccordionSummary>
                <AccordionDetails id={advancedId} sx={{ pt: 0 }}>
                  <Stack spacing={2.5}>
                    <Typography variant="body2" color="text.secondary">
                      Servers differ. Change these only when a model of this server does not pass its test.
                    </Typography>
                    <TextField
                      select
                      fullWidth
                      label="Structured output"
                      value={differences.structuredOutput}
                      disabled={saving}
                      onChange={(e) => {
                        setDifferences((d) => ({ ...d, structuredOutput: e.target.value }));
                        touch();
                      }}
                      helperText="How the server is asked for a reply in a fixed form"
                    >
                      {STRUCTURED_OUTPUT_WAYS.map((way) => (
                        <MenuItem key={way.value} value={way.value}>
                          {way.label}
                        </MenuItem>
                      ))}
                    </TextField>
                    <TextField
                      select
                      fullWidth
                      label="Output limit field"
                      value={differences.maxTokensField}
                      disabled={saving}
                      onChange={(e) => {
                        setDifferences((d) => ({ ...d, maxTokensField: e.target.value }));
                        touch();
                      }}
                      helperText="The name under which the server takes the most output tokens"
                    >
                      <MenuItem value="max_tokens">max_tokens</MenuItem>
                      <MenuItem value="max_completion_tokens">max_completion_tokens</MenuItem>
                    </TextField>
                    <FormControlLabel
                      sx={{ minHeight: 44 }}
                      control={
                        <Switch
                          checked={differences.sendsReasoningEffort}
                          disabled={saving}
                          onChange={(e) => {
                            setDifferences((d) => ({ ...d, sendsReasoningEffort: e.target.checked }));
                            touch();
                          }}
                        />
                      }
                      label="The server accepts a reasoning effort"
                    />
                    <Box>
                      <Typography variant="subtitle2">Headers</Typography>
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                        Sent with every request, for example for a gateway. Values are stored encrypted.
                      </Typography>
                      <Stack spacing={2}>
                        {headers.map((row, i) => {
                          const problem = checked ? headerProblem(row) : null;
                          return (
                            <Box key={row.id} role="group" aria-label={`Header ${i + 1}`} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                              <Box sx={{ flexGrow: 1, minWidth: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
                                <TextField
                                  label="Header name"
                                  value={row.name}
                                  disabled={saving}
                                  // Under another name the stored value is not known any more.
                                  onChange={(e) => changeHeader(row.id, { name: e.target.value, stored: false })}
                                  error={problem !== null}
                                  helperText={problem}
                                  inputProps={{ autoCapitalize: 'none', spellCheck: false }}
                                />
                                <TextField
                                  label="Value"
                                  type="password"
                                  value={row.value}
                                  disabled={saving}
                                  onChange={(e) => changeHeader(row.id, { value: e.target.value })}
                                  placeholder={row.stored && !addressChanged ? MASKED : undefined}
                                  helperText={row.stored && !addressChanged ? 'Leave empty to keep the stored value' : undefined}
                                  inputProps={{ autoComplete: 'new-password' }}
                                />
                              </Box>
                              <IconButton
                                aria-label={`Remove header ${row.name || i + 1}`}
                                disabled={saving}
                                onClick={() => {
                                  setHeaders((rows) => rows.filter((r) => r.id !== row.id));
                                  touch();
                                }}
                                sx={{ ...TARGET, mt: 0.75 }}
                              >
                                <DeleteIcon />
                              </IconButton>
                            </Box>
                          );
                        })}
                      </Stack>
                      <Button
                        startIcon={<AddIcon />}
                        disabled={headers.length >= MAX_HEADERS || saving}
                        onClick={() => {
                          setHeaders((rows) => [...rows, { id: nextRow.current++, name: '', value: '', stored: false }]);
                          touch();
                        }}
                        sx={{ minHeight: 44, mt: 1 }}
                      >
                        Add header
                      </Button>
                    </Box>
                  </Stack>
                </AccordionDetails>
              </Accordion>
            )}
            {checked && !settingsValid && ownServer && headers.some((h) => headerProblem(h) !== null) && <Alert severity="error">Look at the headers in the advanced settings.</Alert>}
            {provider && settingsChanged && provider.models.length > 0 && <Alert severity="info">After you save, each model of this provider needs a new test.</Alert>}
            {busy === 'test' && (
              <Alert severity="info" icon={<CircularProgress size={20} />} role="status">
                Testing the connection.
              </Alert>
            )}
            {result && (
              <Alert ref={outcomeRef} severity={outcome === 'passed' ? 'success' : outcome === 'partial' ? 'warning' : 'error'} role="status" sx={{ overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0, flexGrow: 1 } }}>
                {outcome === 'passed' ? 'Test passed.' : outcome === 'partial' ? 'The connection works, but not every check passed.' : 'Test failed.'} {outcome !== 'partial' && result.message}
                {outcome === 'partial' && <LlmProviderTestChecks checks={result.checks} />}
                {result.structuredOutputProposal && (
                  <Box sx={{ mt: 1.5 }}>
                    <Typography variant="body2">This server gives structured replies in another way: {structuredOutputLabel(result.structuredOutputProposal)}.</Typography>
                    <Button color="inherit" variant="outlined" size="small" sx={{ minHeight: 44, mt: 1 }} onClick={() => acceptProposal(result.structuredOutputProposal!)}>
                      Use {structuredOutputLabel(result.structuredOutputProposal)}
                    </Button>
                  </Box>
                )}
              </Alert>
            )}
            {error && (
              <Box ref={outcomeRef}>
                <ErrorBanner error={error} />
              </Box>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
          <Button onClick={close} disabled={saving} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Button variant="outlined" onClick={test} disabled={busy !== null} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            {busy === 'test' ? 'Testing…' : 'Test'}
          </Button>
          <Button type="submit" variant="contained" disabled={busy !== null} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            {saving ? 'Saving…' : provider ? 'Save' : 'Add provider'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
