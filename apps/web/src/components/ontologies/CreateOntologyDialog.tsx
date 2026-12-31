import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  IconButton,
  InputLabel,
  Link,
  MenuItem,
  Radio,
  RadioGroup,
  Select,
  Skeleton,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import {
  AccountTreeOutlined as ModelIcon,
  Close as CloseIcon,
  Inventory2Outlined as PackageIcon,
  DescriptionOutlined as DocumentIcon,
  Link as LinkIcon,
  TableChartOutlined as FileIcon,
} from '@mui/icons-material';
import type { SvgIconComponent } from '@mui/icons-material';
import type { CreateOntologyPayload, Ontology, SemanticModel } from '../../types';
import { getSemanticModels, createOntology as createOntologyApi } from '../../services/api';
import { ErrorBanner, useBreakpoint } from '../../ui';
import { BusinessIcon } from './businessOnly';
import { FileDropArea } from '../common/FileDropArea';
import { errorText, ONTOLOGY_CODES } from '../excel/excelText';
import { downloadExcelTemplate, ontologyExcelRoutes, startExcelCheck } from '../../services/excelWorkbooks';
import { downloadStarterOntology } from '../../services/businessOntology';
import { fileProblem, nameFromFile, type FileKind } from './fileRules';
import { putPendingImport } from './pendingImport';
import { usePermissions } from '../../hooks/usePermissions';
import { uploadPackage } from '../../services/ontologyPackages';
import { missingPermissionText, packageErrorText } from './package/packageText';

type Start = 'model' | 'business' | 'file';

interface CreateOntologyDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * The new ontology: still being built from a semantic model, ready at once from
   * the business. `to` is where to open it, when not its plain page.
   */
  onCreated: (created: Ontology, to?: string) => void;
}

/** "New ontology": from a semantic model, from the business with no data (#1229), or from a file (#1295). */
export function CreateOntologyDialog({ open, onClose, onCreated }: CreateOntologyDialogProps) {
  const { isPhone } = useBreakpoint();
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const titleId = useId();
  const startId = useId();
  const modelLabelId = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [semanticModelId, setSemanticModelId] = useState('');
  const [semanticModels, setSemanticModels] = useState<SemanticModel[]>([]);
  /** What the person chose; until then the models that are ready decide. */
  const [chosen, setChosen] = useState<Start | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileKind, setFileKind] = useState<FileKind>('excel');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  /** The name was taken from the file name: the next file may change it. */
  const [nameFromChosen, setNameFromChosen] = useState(false);
  /** Created, but its workbook was not uploaded: only the upload is tried again. */
  const [created, setCreated] = useState<Ontology | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [step, setStep] = useState<'creating' | 'uploading'>('creating');
  const working = useRef(false);

  const fetchSemanticModels = useCallback(async () => {
    setLoadingModels(true);
    setModelsError(null);
    try {
      const response = await getSemanticModels({ status: 'ready', pageSize: 100 });
      setSemanticModels(response.items);
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : 'Failed to load semantic models');
    } finally {
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => {
    if (open) void fetchSemanticModels();
  }, [open, fetchSemanticModels]);

  const noModel = !loadingModels && !modelsError && semanticModels.length === 0;
  const start: Start = chosen === 'file' ? 'file' : noModel ? 'business' : (chosen ?? 'model');
  const isFile = start === 'file';
  const isPackage = isFile && fileKind === 'package';
  const missing = isPackage ? missingPermissionText(hasPermission) : null;
  /** After a failed upload the ontology exists: nothing about it can be changed here. */
  const locked = saving || created !== null;

  /** A file name never stays when its file goes; a typed name does. */
  const forgetFile = () => {
    setFile(null);
    setFileError(null);
    if (nameFromChosen && !created) {
      setName('');
      setNameFromChosen(false);
    }
  };

  const chooseFile = (picked: File) => {
    const problem = fileProblem(picked, fileKind);
    setFileError(problem);
    if (problem) {
      setFile(null);
      return;
    }
    setFile(picked);
    if (fileKind !== 'package' && !created && (name === '' || nameFromChosen)) {
      const derived = nameFromFile(picked.name);
      setName(derived);
      setNameFromChosen(derived !== '');
    }
  };

  const reset = () => {
    setName('');
    setDescription('');
    setSemanticModelId('');
    setChosen(null);
    setError(null);
    setFileKind('excel');
    setFile(null);
    setFileError(null);
    setNameFromChosen(false);
    setCreated(null);
    setUploadError(null);
    onClose();
  };

  /** Close: an ontology already created is opened. */
  const handleClose = () => {
    if (created) onCreated(created, `/ontologies/${created.id}`);
    reset();
  };

  const download = (work: () => Promise<unknown>) => {
    setError(null);
    void work().catch((err: unknown) => setError(errorText(err, ONTOLOGY_CODES)));
  };

  const submitFile = async (picked: File) => {
    setUploadError(null);
    if (fileKind === 'package') {
      // The names are chosen on the package's own page, and nothing is created yet
      setStep('uploading');
      try {
        const pkg = await uploadPackage(picked);
        reset();
        navigate(`/ontologies/import/${pkg.packageId}`);
      } catch (err) {
        setError(packageErrorText(err));
      }
      return;
    }
    let ontology = created;
    if (!ontology) {
      setStep('creating');
      const payload: CreateOntologyPayload = { name };
      if (description.trim()) payload.description = description.trim();
      ontology = await createOntologyApi(payload);
    }
    const path = `/ontologies/${ontology.id}`;
    if (fileKind === 'yaml') {
      putPendingImport(ontology.id, picked);
      onCreated(ontology, path);
      reset();
      return;
    }
    setCreated(ontology);
    setStep('uploading');
    try {
      const { jobId } = await startExcelCheck(ontologyExcelRoutes(ontology.id), { file: picked, mode: 'merge' });
      onCreated(ontology, `${path}?excel=${encodeURIComponent(jobId)}`);
      reset();
    } catch (err) {
      setUploadError(errorText(err, ONTOLOGY_CODES));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (working.current) return;
    working.current = true;
    setSaving(true);
    setError(null);
    try {
      if (isFile) {
        if (file) await submitFile(file);
        return;
      }
      const payload: CreateOntologyPayload = { name };
      if (description.trim()) payload.description = description.trim();
      if (start === 'model') payload.semanticModelId = semanticModelId;
      const made = await createOntologyApi(payload);
      onCreated(made);
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create ontology');
    } finally {
      working.current = false;
      setSaving(false);
    }
  };

  const isValid = isPackage
    ? file !== null && missing === null
    : name.trim() !== '' && (start === 'business' || (isFile ? file !== null : semanticModelId !== ''));
  const submitText = isPackage
    ? saving
      ? 'Uploading…'
      : isPhone
        ? 'Upload and read'
        : 'Upload and read the package'
    : !isFile
    ? saving
      ? 'Creating...'
      : 'Create ontology'
    : saving
      ? step === 'creating'
        ? 'Creating…'
        : 'Uploading…'
      : created
        ? 'Upload again'
        : isPhone
          ? 'Create and check'
          : 'Create and check the file';

  return (
    <Dialog
      open={open}
      onClose={saving ? undefined : handleClose}
      maxWidth="sm"
      fullWidth
      fullScreen={isPhone}
      aria-labelledby={titleId}
      PaperProps={{ sx: { maxWidth: { sm: 640 } } }}
    >
      <Box component="form" onSubmit={handleSubmit} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', pr: 1.5 }}>
          <DialogTitle id={titleId} sx={{ flex: 1, minWidth: 0 }}>
            New ontology
          </DialogTitle>
          <IconButton aria-label="Close" onClick={handleClose} disabled={saving} sx={{ width: 44, height: 44 }}>
            <CloseIcon />
          </IconButton>
        </Box>
        <DialogContent>
          <ErrorBanner error={error} />
          {uploadError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              The ontology was created, but the file was not uploaded. {uploadError}
            </Alert>
          )}

          <Typography id={startId} variant="subtitle2" component="p" sx={{ mb: 1 }}>
            Where do you want to start?
          </Typography>
          <RadioGroup
            aria-labelledby={startId}
            value={start}
            onChange={(e) => {
              setChosen(e.target.value as Start);
              forgetFile();
            }}
            sx={{ display: 'flex', flexDirection: 'column', flexWrap: 'nowrap', gap: 1.5, mb: 2 }}
          >
            <StartCard
              value="model"
              on={start === 'model'}
              disabled={locked || noModel}
              Icon={ModelIcon}
              title="From a semantic model"
              text={noModel ? 'No semantic model is ready yet.' : 'Your data is already described. Knecta drafts the concepts from it.'}
            />
            <StartCard
              value="business"
              on={start === 'business'}
              disabled={locked}
              Icon={BusinessIcon}
              title="From the business"
              text="Describe your process in your own words. Data can come later, or never."
            />
            <StartCard
              value="file"
              on={isFile}
              disabled={locked}
              Icon={FileIcon}
              title="From a file"
              text="Fill in an Excel workbook with your team, or bring a package, YAML or JSON file."
            />
          </RadioGroup>

          {isFile && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mb: 1 }}>
              <ToggleButtonGroup
                exclusive
                value={fileKind}
                disabled={saving}
                onChange={(_e, next: FileKind | null) => {
                  if (!next) return;
                  setFileKind(next);
                  forgetFile();
                }}
                aria-label="Kind of file"
                orientation={isPhone ? 'vertical' : 'horizontal'}
                fullWidth={isPhone}
                sx={{ alignSelf: isPhone ? 'stretch' : 'flex-start', '& .MuiToggleButton-root': { minHeight: 44, px: 2, textTransform: 'none' } }}
              >
                <ToggleButton value="excel">Excel workbook</ToggleButton>
                <ToggleButton value="yaml">YAML or JSON</ToggleButton>
                <ToggleButton value="package">Knecta package</ToggleButton>
              </ToggleButtonGroup>
              <FileDropArea
                key={fileKind}
                tapOnly={isPhone}
                disabled={saving}
                title={dropTitle(fileKind, isPhone)}
                hint={FILE_HINTS[fileKind]}
                accept={FILE_ACCEPT[fileKind]}
                inputLabel={FILE_LABELS[fileKind]}
                onFile={chooseFile}
                chosen={file}
                chosenIcon={fileKind === 'excel' ? <FileIcon color="success" aria-hidden /> : fileKind === 'yaml' ? <DocumentIcon color="success" aria-hidden /> : <PackageIcon color="success" aria-hidden />}
              />
              {fileError && (
                <Typography variant="body2" color="error" role="alert">
                  {fileError}
                </Typography>
              )}
              <Box sx={{ display: isPackage ? 'none' : 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5 }}>
                {fileKind === 'excel' ? (
                  <>
                    <Typography variant="body2" color="text.secondary">
                      No workbook yet?
                    </Typography>
                    <Link component="button" type="button" variant="body2" onClick={() => download(() => downloadExcelTemplate(ontologyExcelRoutes('')))} sx={{ minHeight: 44 }}>
                      Download a blank template
                    </Link>
                  </>
                ) : (
                  <>
                    <Typography variant="body2" color="text.secondary">
                      Starter file with examples:
                    </Typography>
                    {(['yaml', 'json'] as const).map((format) => (
                      <Link key={format} component="button" type="button" variant="body2" onClick={() => download(() => downloadStarterOntology(format))} sx={{ minHeight: 44, minWidth: 44 }}>
                        {format.toUpperCase()}
                      </Link>
                    ))}
                  </>
                )}
              </Box>
            </Box>
          )}

          {isPackage && missing && <Alert severity="warning">{missing}</Alert>}
          {isPackage && !missing && (
            <Alert severity="info" variant="outlined" icon={<LinkIcon fontSize="inherit" aria-hidden />} role="note">
              Knecta reads the package first. Nothing is created until you choose a connection for each source and import it.
            </Alert>
          )}

          {!isPackage && (
            <>
          <TextField
            autoFocus={!isPhone}
            margin="dense"
            label="Name"
            fullWidth
            required
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameFromChosen(false);
            }}
            disabled={locked}
            helperText={isFile && nameFromChosen ? 'Taken from the file name. Change it if you like.' : undefined}
          />
          <TextField
            margin="dense"
            label="Description"
            fullWidth
            multiline
            {...(isFile ? { maxRows: 4 } : { rows: 3 })}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={locked}
          />
            </>
          )}

          {start === 'model' && modelsError && (
            <Box sx={{ mt: 1 }}>
              <ErrorBanner error={modelsError} onRetry={() => void fetchSemanticModels()} />
            </Box>
          )}
          {start === 'model' && loadingModels && <Skeleton variant="rounded" height={56} sx={{ mt: 1 }} aria-label="Reading the semantic models" />}
          {start === 'model' && !loadingModels && !modelsError && (
            <FormControl fullWidth margin="dense" required disabled={saving}>
              <InputLabel id={modelLabelId}>Semantic Model</InputLabel>
              <Select labelId={modelLabelId} value={semanticModelId} onChange={(e) => setSemanticModelId(e.target.value)} label="Semantic Model">
                {semanticModels.map((model) => (
                  <MenuItem key={model.id} value={model.id}>
                    {model.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
          {start !== 'model' && !isPackage && (
            <Alert severity="info" variant="outlined" icon={<LinkIcon fontSize="inherit" aria-hidden />} role="note" sx={{ mt: 1.5 }}>
              <Box component="strong">To answer with data, you will choose a semantic model later.</Box> It describes the tables of your databases. Definitions, relationships and search work without it.
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
          <Button onClick={handleClose} disabled={saving}>
            {created && !saving ? 'Close' : 'Cancel'}
          </Button>
          <Button type="submit" variant="contained" disabled={!isValid || saving || (start === 'model' && loadingModels)}>
            {submitText}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

const FILE_HINTS: Record<FileKind, string> = {
  excel: 'An .xlsx file of at most 10 MB',
  yaml: 'An Ossie 0.3 file: .yaml, .yml or .json, at most 10 MB',
  package: 'A .knecta.zip file of at most 20 MB',
};
const FILE_ACCEPT: Record<FileKind, string> = { excel: '.xlsx', yaml: '.yaml,.yml,.json', package: '.zip' };
const FILE_LABELS: Record<FileKind, string> = { excel: 'Excel workbook file', yaml: 'Ontology file', package: 'Knecta package file' };
const FILE_NOUNS: Record<FileKind, string> = { excel: 'workbook', yaml: 'ontology file', package: 'package' };
const dropTitle = (kind: FileKind, phone: boolean) => (phone ? `Choose your ${FILE_NOUNS[kind]}` : `Drop your ${FILE_NOUNS[kind]} here`);

function StartCard({ value, on, disabled, Icon, title, text }: { value: Start; on: boolean; disabled: boolean; Icon: SvgIconComponent; title: string; text: string }) {
  return (
    <Box
      component="label"
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        p: 1.5,
        px: 2,
        border: 1,
        borderRadius: 1,
        borderColor: on ? 'primary.main' : 'divider',
        bgcolor: on ? (t: Theme) => alpha(t.palette.primary.main, 0.12) : undefined,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled && !on ? 0.6 : 1,
        minWidth: 0,
        '&:focus-within': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
      }}
    >
      <Icon color={on ? 'primary' : 'action'} aria-hidden />
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <Typography component="span" variant="subtitle2" sx={{ display: 'block' }}>
          {title}
        </Typography>
        <Typography component="span" variant="body2" color="text.secondary">
          {text}
        </Typography>
      </Box>
      <Radio value={value} disabled={disabled} sx={{ width: 44, height: 44, mr: -1 }} />
    </Box>
  );
}
