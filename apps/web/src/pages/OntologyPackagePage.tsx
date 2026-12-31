/**
 * "Import a complete package" (#1514, mocks 16 and 21 to 24). The address holds
 * the package, so a reload, or a link from "Work in progress", finds it again.
 * Reading, checking and importing are background jobs followed by polling.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Card, Typography } from '@mui/material';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';

import { ItemNotFound } from '../components/access/ItemNotFound';
import { FileDropArea } from '../components/common/FileDropArea';
import { fileProblem } from '../components/ontologies/fileRules';
import { PackageDone, PackageRunning, PackageStopped } from '../components/ontologies/package/PackageCards';
import { PackageChoices, type PackageCheckRequest } from '../components/ontologies/package/PackageChoices';
import { missingPermissionText, packageCodeText, packageErrorText } from '../components/ontologies/package/packageText';
import { usePermissions } from '../hooks/usePermissions';
import { usePolling } from '../hooks/usePolling';
import {
  cancelPackage,
  checkPackage,
  continuePackage,
  deletePackage,
  getPackage,
  importPackage,
  uploadPackage,
  type OntologyPackage,
} from '../services/ontologyPackages';
import { hasErrorStatus } from '../services/errorCodes';
import { CardSkeleton, ConnectionNotice, CATCHES_UP, DateTime, EmptyState, ErrorBanner, PageContainer, PageHeader, useConfirm } from '../ui';

/** A job that ends this soon shows its result with no progress card. */
const QUICK_MS = 1000;

export default function OntologyPackagePage() {
  const { packageId = '' } = useParams<{ packageId: string }>();
  const { hasPermission } = usePermissions();
  const missing = missingPermissionText(hasPermission);

  if (missing) {
    return (
      <PageContainer>
        <EmptyState isPage Icon={LockOutlinedIcon} title="You cannot import a package" body={missing} action={{ key: 'list', label: 'Go to ontologies', to: '/ontologies' }} />
      </PageContainer>
    );
  }
  // Keyed: another package starts with its own choices
  return <PackagePage key={packageId} packageId={packageId} />;
}

function PackagePage({ packageId }: { packageId: string }) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [pkg, setPkg] = useState<OntologyPackage | null>(null);
  const [gone, setGone] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The first second of work a person has just started. */
  const [holding, setHolding] = useState(false);
  const holdTimer = useRef<number>();
  const [connectionNames, setConnectionNames] = useState<string[]>([]);
  useEffect(() => () => window.clearTimeout(holdTimer.current), []);

  const read = useCallback(async () => {
    try {
      const next = await getPackage(packageId);
      setPkg(next);
      setLoadError(null);
    } catch (err) {
      if (hasErrorStatus(err, 404)) setGone(true);
      else throw err;
    }
  }, [packageId]);

  const load = useCallback(() => {
    setLoadError(null);
    void read().catch((err: unknown) => setLoadError(packageErrorText(err)));
  }, [read]);
  useEffect(load, [load]);

  const running = pkg?.status === 'running';
  const { failing, lastSuccessAt } = usePolling(read, { active: running === true && !gone });

  /** Sends a request whose answer is the package as it now is. */
  const act = async (request: () => Promise<OntologyPackage>, starts = false) => {
    setBusy(true);
    setError(null);
    try {
      const next = await request();
      if (starts) {
        window.clearTimeout(holdTimer.current);
        setHolding(true);
        holdTimer.current = window.setTimeout(() => setHolding(false), QUICK_MS);
      }
      setPkg(next);
    } catch (err) {
      if (hasErrorStatus(err, 404) && (err as { code?: string }).code === 'PACKAGE_NOT_FOUND') setGone(true);
      else setError(packageErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (gone) return <ItemNotFound list="ontologies" />;

  const stop = async () => {
    const importing = pkg?.phase === 'import';
    const ok = await confirm({
      title: importing ? 'Stop after this step?' : pkg?.phase === 'check' ? 'Stop the check?' : 'Stop reading the package?',
      body: importing
        ? 'The step that is running ends first. What was created stays, and you can continue later.'
        : 'Nothing is created. You can start again.',
      confirmLabel: 'Stop',
      cancelLabel: 'Keep going',
      destructive: true,
    });
    if (ok) await act(() => cancelPackage(packageId));
  };

  const check = (request: PackageCheckRequest, names: string[]) => {
    setConnectionNames(names);
    void act(() => checkPackage(packageId, request), true);
  };

  const cancel = async () => {
    setBusy(true);
    // The package is only a file Knecta kept: leaving it is harmless
    await deletePackage(packageId).catch(() => undefined);
    navigate('/ontologies');
  };

  const body = () => {
    if (!pkg) {
      return loadError ? <ErrorBanner error={loadError} onRetry={load} /> : <CardSkeleton />;
    }
    const held = holding && running;
    if (running && !held) {
      return (
        <PackageRunning
          pkg={pkg}
          connectionNames={connectionNames}
          failing={failing}
          lastSuccessAt={lastSuccessAt}
          busy={busy}
          error={error}
          onStop={() => void stop()}
        />
      );
    }
    if (pkg.phase === 'import') {
      if (held) return <CardSkeleton />;
      if (pkg.status === 'completed') {
        const used = pkg.check?.sources.map((s) => s.connectionName) ?? connectionNames;
        return <PackageDone pkg={pkg} connections={[...new Set(used)]} />;
      }
      return <PackageStopped pkg={pkg} busy={busy} error={error} onContinue={() => void act(() => continuePackage(packageId))} />;
    }
    const readable = pkg.manifest !== null && pkg.hasFile;
    if (pkg.phase === 'read' && (held || pkg.status === 'running')) return <CardSkeleton />;
    if (!readable) return <Unreadable pkg={pkg} />;
    return (
      <>
        {(pkg.status === 'failed' || pkg.status === 'cancelled') && (
          <ErrorBanner error={pkg.status === 'cancelled' ? 'The check was stopped. Nothing was created.' : packageCodeText(pkg.errorCode)} />
        )}
        <PackageChoices
          pkg={pkg}
          busy={busy || held}
          error={error}
          onCheck={check}
          onImport={() => void act(() => importPackage(packageId), true)}
          onCancel={() => void cancel()}
        />
      </>
    );
  };

  return (
    <PageContainer>
      <PageHeader
        back={{ to: '/ontologies', label: 'Ontologies' }}
        title="Import a complete package"
        subtitle={
          pkg && (
            <>
              <Box component="span" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                {pkg.fileName}
              </Box>
              {pkg.manifest && (
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                  {' · exported '}
                  <DateTime value={pkg.manifest.exportedAt} />
                </Box>
              )}
            </>
          )
        }
      />
      {failing && !running && <ConnectionNotice>{CATCHES_UP}</ConnectionNotice>}
      {body()}
    </PageContainer>
  );
}

/** A file that could not be read, or is no longer kept: what is wrong, and another file. */
function Unreadable({ pkg }: { pkg: OntologyPackage }) {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const upload = async (file: File) => {
    const problem = fileProblem(file, 'package');
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await uploadPackage(file);
      navigate(`/ontologies/import/${next.packageId}`, { replace: true });
    } catch (err) {
      setError(packageErrorText(err));
      setBusy(false);
    }
  };

  const why =
    pkg.status === 'cancelled'
      ? 'You stopped reading the package. Upload it again to go on.'
      : packageCodeText(pkg.errorCode ?? 'PACKAGE_FILE_GONE');
  return (
    <Card variant="outlined" component="section" aria-label="Package not read" sx={{ flex: 'none', p: { xs: 2.5, sm: 3.5 } }}>
      <div role="status">
        <Typography component="h2" sx={{ fontSize: { xs: 20, sm: 22 }, fontWeight: 600 }}>
          The package was not read
        </Typography>
      </div>
      <Typography color="text.secondary" sx={{ mt: 0.5 }}>
        {why} Nothing was created.
      </Typography>
      {pkg.problems.length > 0 && (
        <Box component="ul" aria-label="Problems" sx={{ pl: 2.5 }}>
          {pkg.problems.map((p, i) => (
            <Typography component="li" variant="body2" key={`${p.path} ${i}`} sx={{ overflowWrap: 'anywhere' }}>
              {p.message}
            </Typography>
          ))}
        </Box>
      )}
      <ErrorBanner error={error} />
      <Box sx={{ mt: 2 }}>
        <FileDropArea title="Choose another package" hint="A .knecta.zip file of at most 20 MB" accept=".zip" inputLabel="Knecta package file" disabled={busy} onFile={(file) => void upload(file)} />
      </Box>
      <Button component={RouterLink} to="/ontologies" sx={{ mt: 2, minHeight: 44 }}>
        Go to ontologies
      </Button>
    </Card>
  );
}
