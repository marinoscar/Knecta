import { useState, type ReactNode } from 'react';
import { Alert, AlertTitle, Box, Button, ButtonBase, Chip, CircularProgress, IconButton, Paper, Stack, Switch, Tooltip, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import PeopleIcon from '@mui/icons-material/PeopleAltOutlined';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';

import type { AdminLlmModel, AdminLlmProvider, LlmProviderTestResult, LlmProviderTestChecks as TestChecks, LlmModelSharedWith, LlmStructuredOutputWay } from '../../types';
import { ErrorBanner, ResponsiveList, useBreakpoint, type Column } from '../../ui';
import { providerTypeLabel } from './llmProviderTypes';
import { LlmProviderLastTest, LlmProviderTestChecks, modelTestOutcome, StructuredOutputProposal } from './LlmProviderTestChecks';

const TARGET = { width: 44, height: 44 } as const;
/** The words of "Who can use it". */
const AUDIENCE: Record<LlmModelSharedWith, string> = { everyone: 'Everyone', some: 'Some people', administrators: 'Admins only' };
/** The close button of an alert is a full touch target on a phone. */
const closeOnTouch = { '& .MuiAlert-action .MuiIconButton-root': { width: { xs: 44, md: 'auto' }, height: { xs: 44, md: 'auto' } } };

interface IconActionProps {
  label: string;
  /** Why it is off, or what it does. */
  hint: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  color?: 'default' | 'error' | 'inherit';
  children: ReactNode;
}

function IconAction({ label, hint, onClick, disabled, busy, color = 'inherit', children }: IconActionProps) {
  return (
    <Tooltip title={hint}>
      {/* The span carries the tooltip of a disabled button. */}
      <span>
        <IconButton aria-label={label} onClick={onClick} disabled={disabled || busy} color={color} sx={TARGET}>
          {busy ? <CircularProgress size={20} /> : children}
        </IconButton>
      </span>
    </Tooltip>
  );
}

/** The result of a test started from a card. */
interface TestNotice {
  outcome: 'passed' | 'partial' | 'failed';
  title: string;
  message?: string;
  checks?: TestChecks | null;
  /** The model tested; none for the provider itself. */
  model?: AdminLlmModel;
  proposal?: LlmStructuredOutputWay;
}

export interface LlmProviderCardActions {
  /** Each rejects with the sentence to show. */
  switchProvider: (enabled: boolean) => Promise<void>;
  testProvider: () => Promise<LlmProviderTestResult>;
  editProvider: () => void;
  deleteProvider: () => Promise<void>;
  addModel: () => void;
  switchModel: (model: AdminLlmModel, enabled: boolean) => Promise<void>;
  testModel: (model: AdminLlmModel) => Promise<LlmProviderTestResult>;
  /** Saves another way of structured output for the provider. */
  acceptStructuredOutput: (way: LlmStructuredOutputWay) => Promise<void>;
  editModel: (model: AdminLlmModel) => void;
  /** Opens who can use it. */
  shareModel: (model: AdminLlmModel) => void;
  deleteModel: (model: AdminLlmModel) => Promise<void>;
  makeDefault: (model: AdminLlmModel) => Promise<void>;
}

/** One provider: its switch, test and actions, and its models. A refused change is explained inside the card it belongs to. */
export function LlmProviderCard({ provider, actions }: { provider: AdminLlmProvider; actions: LlmProviderCardActions }) {
  const { isDesktop } = useBreakpoint();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<TestNotice | null>(null);

  const ownServer = provider.type === 'openai_compatible';

  /** Opens a dialog: what an earlier test or refusal said may be old after it. */
  const opening = (open: () => void) => () => {
    setError(null);
    setNotice(null);
    open();
  };

  const run = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const testProvider = (before?: () => Promise<void>) =>
    run('test', async () => {
      await before?.();
      const result = await actions.testProvider();
      const outcome = modelTestOutcome(result);
      const title = outcome === 'failed' ? 'Connection test failed' : outcome === 'partial' ? 'The connection works, but not every check passed' : 'Connection test passed';
      setNotice({ outcome, title, message: result.message, checks: result.checks, proposal: result.structuredOutputProposal });
    });

  const testModel = (model: AdminLlmModel, before?: () => Promise<void>) =>
    run(`test-${model.id}`, async () => {
      await before?.();
      const result = await actions.testModel(model);
      const outcome = modelTestOutcome(result) === 'passed' ? 'passed' : 'failed';
      setNotice({
        outcome,
        title: outcome === 'passed' ? `${model.name} passed its test` : `${model.name} did not pass its test`,
        checks: result.checks,
        model,
        proposal: result.structuredOutputProposal,
      });
    });

  const about = (model: AdminLlmModel) => {
    const testing = busy === `test-${model.id}`;
    return (
      <Box sx={{ minWidth: 0, py: 0.5 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {model.name}
        </Typography>
        {model.description && (
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {model.description}
          </Typography>
        )}
        {(model.needsTest || testing) && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, mt: 0.5 }}>
            {model.lastTestedAt !== null && model.lastTestResult === false && !testing && <LlmProviderLastTest provider={model} forModel advised={ownServer} />}
            <Button
              size="small"
              color="warning"
              variant="outlined"
              startIcon={testing ? <CircularProgress size={14} color="inherit" /> : <PlayArrowIcon />}
              disabled={busy !== null || testing}
              onClick={() => testModel(model)}
              aria-label={`${model.lastTestedAt === null ? 'Test' : 'Test again'}: ${model.name}`}
              sx={{ minHeight: { xs: 44, md: 32 } }}
            >
              {testing ? 'Testing…' : model.lastTestedAt === null ? 'Test' : 'Test again'}
            </Button>
          </Box>
        )}
      </Box>
    );
  };

  // Everyone may use the default model, whatever its grants.
  const audience = (model: AdminLlmModel) => {
    const words = AUDIENCE[model.isDefault ? 'everyone' : model.sharedWith];
    return (
      <ButtonBase
        onClick={opening(() => actions.shareModel(model))}
        disabled={busy !== null}
        aria-haspopup="dialog"
        aria-label={`${words}: who can use ${model.name}`}
        sx={{ minHeight: 44, minWidth: 44, borderRadius: 4, '&:hover .MuiChip-root': { bgcolor: 'action.hover' } }}
      >
        <Chip size="small" variant="outlined" label={words} />
      </ButtonBase>
    );
  };

  const enabledSwitch = (model: AdminLlmModel) => (
    <Tooltip title={model.isDefault ? 'The default model stays on. Choose another default first.' : model.enabled ? 'Switch off' : 'Switch on'}>
      <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
        <Switch
          checked={model.enabled}
          disabled={(model.isDefault && model.enabled) || busy !== null}
          onChange={(e) => run(`switch-${model.id}`, () => actions.switchModel(model, e.target.checked))}
          inputProps={{ 'aria-label': `${model.name} enabled` }}
        />
      </Box>
    </Tooltip>
  );

  const star = (model: AdminLlmModel) =>
    model.isDefault ? (
      <Tooltip title="The default model">
        <Box role="img" aria-label={`${model.name} is the default model`} sx={{ ...TARGET, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'warning.main' }}>
          <StarIcon />
        </Box>
      </Tooltip>
    ) : (
      <IconAction
        label={`Make ${model.name} the default`}
        hint={!provider.enabled ? 'Switch the provider on first' : !model.enabled ? 'Switch the model on first' : 'Make it the default'}
        disabled={!model.enabled || !provider.enabled || busy !== null}
        color="default"
        onClick={() => run(`default-${model.id}`, () => actions.makeDefault(model))}
      >
        <StarBorderIcon />
      </IconAction>
    );

  const rowActions = (model: AdminLlmModel) => (
    <>
      <IconAction label={`Who can use ${model.name}`} hint="Who can use it" onClick={opening(() => actions.shareModel(model))} disabled={busy !== null}>
        <PeopleIcon />
      </IconAction>
      <IconAction label={`Edit ${model.name}`} hint="Edit" onClick={opening(() => actions.editModel(model))} disabled={busy !== null}>
        <EditIcon />
      </IconAction>
      <IconAction
        label={`Delete ${model.name}`}
        hint={model.isDefault ? 'The default model cannot be deleted. Choose another default first.' : 'Delete'}
        color="error"
        disabled={model.isDefault || busy !== null}
        onClick={() => run(`delete-${model.id}`, () => actions.deleteModel(model))}
      >
        <DeleteIcon />
      </IconAction>
    </>
  );

  const columns: Column<AdminLlmModel>[] = [
    { key: 'model', header: 'Model', render: about, grow: true },
    { key: 'audience', header: 'Who can use it', render: audience },
    { key: 'enabled', header: 'Enabled', render: enabledSwitch },
    { key: 'default', header: 'Default', render: star, align: 'center' },
    { key: 'actions', header: 'Actions', render: rowActions, align: 'right' },
  ];

  const address = ownServer && typeof provider.config?.baseUrl === 'string' ? provider.config.baseUrl : null;
  const addModel = (
    <Button variant="outlined" startIcon={<AddIcon />} onClick={opening(actions.addModel)} fullWidth={!isDesktop} aria-label={`Add model to ${provider.name}`} sx={{ minHeight: 44, flexShrink: 0 }}>
      Add model
    </Button>
  );

  return (
    <Paper component="section" variant="outlined" aria-label={provider.name} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, alignItems: { md: 'center' }, columnGap: 2, rowGap: 1, mb: { xs: 0, md: 1.5 } }}>
        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5 }}>
            <Typography variant="h6" component="h2" sx={{ overflowWrap: 'anywhere' }}>
              {provider.name}
            </Typography>
            <Chip size="small" variant="outlined" label={providerTypeLabel(provider.type)} />
          </Box>
          {address && (
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere', mt: 0.5 }}>
              {address}
            </Typography>
          )}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mr: { xs: 'auto', md: 1.5 } }}>
            {isDesktop && (
              <Typography variant="body2" color="text.secondary">
                Last test
              </Typography>
            )}
            {provider.lastTestedAt == null ? (
              <Typography variant="body2" color="text.secondary">
                {isDesktop ? 'never' : 'Never tested'}
              </Typography>
            ) : (
              <LlmProviderLastTest provider={provider} />
            )}
          </Box>
          <Tooltip title={provider.enabled ? 'Switch the provider off' : 'Switch the provider on'}>
            <Switch
              checked={provider.enabled}
              disabled={busy !== null}
              onChange={(e) => run('switch', () => actions.switchProvider(e.target.checked))}
              inputProps={{ 'aria-label': `${provider.name} enabled` }}
            />
          </Tooltip>
          <IconAction label={`Test ${provider.name}`} hint="Test the connection" busy={busy === 'test'} disabled={busy !== null} onClick={() => testProvider()}>
            <PlayArrowIcon />
          </IconAction>
          <IconAction label={`Edit ${provider.name}`} hint="Edit" disabled={busy !== null} onClick={opening(actions.editProvider)}>
            <EditIcon />
          </IconAction>
          <IconAction label={`Delete ${provider.name}`} hint="Delete" color="error" disabled={busy !== null} onClick={() => run('delete', actions.deleteProvider)}>
            <DeleteIcon />
          </IconAction>
          {isDesktop && <Box sx={{ ml: 2 }}>{addModel}</Box>}
        </Box>
      </Box>

      {error && (
        <Box sx={{ mt: 1, ...closeOnTouch }}>
          <ErrorBanner error={error} onClose={() => setError(null)} />
        </Box>
      )}
      {notice && (
        <Alert
          severity={notice.outcome === 'passed' ? 'success' : notice.outcome === 'partial' ? 'warning' : 'error'}
          role="status"
          onClose={() => setNotice(null)}
          sx={{ mt: 1, mb: 2, overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0, flexGrow: 1 }, ...closeOnTouch }}
        >
          <AlertTitle>{notice.title}</AlertTitle>
          {notice.message}
          <LlmProviderTestChecks checks={notice.checks} forModel={notice.model !== undefined} advised={ownServer} />
          {notice.proposal && (
            <StructuredOutputProposal
              way={notice.proposal}
              othersAffected={provider.models.some((m) => m.id !== notice.model?.id)}
              disabled={busy !== null}
              onUse={() => {
                const accept = () => actions.acceptStructuredOutput(notice.proposal!);
                void (notice.model ? testModel(notice.model, accept) : testProvider(accept));
              }}
            />
          )}
        </Alert>
      )}

      {provider.models.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ py: 2, borderTop: 1, borderColor: 'divider' }}>
          No models yet. Add one so that people can use this provider.
        </Typography>
      ) : (
        <ResponsiveList
          aria-label={`Models of ${provider.name}`}
          items={provider.models}
          getKey={(m) => m.id}
          columns={columns}
          renderCard={(model) => (
            <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
              <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                {about(model)}
                {enabledSwitch(model)}
              </Stack>
              <Box sx={{ display: 'flex', alignItems: 'center' }}>
                <Box sx={{ mr: 'auto' }}>{audience(model)}</Box>
                {star(model)}
                {rowActions(model)}
              </Box>
            </Box>
          )}
        />
      )}
      {!isDesktop && <Box sx={{ mt: 1.5 }}>{addModel}</Box>}
    </Paper>
  );
}
