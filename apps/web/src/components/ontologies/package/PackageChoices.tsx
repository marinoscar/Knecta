/**
 * "Which connections hold this data here?" (mock 16): what the package holds, a
 * connection per source, the names, what Knecta will create, and what the check
 * found. The check is asked first; the import needs a passed check of these choices.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Card, Link, MenuItem, Skeleton, TextField, Typography } from '@mui/material';
import { Link as LinkIcon } from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import { dbTypeLabel, listingReasonText, type CatalogConnection } from '../../../services/catalog';
import type { OntologyPackage, PackageProblem, PackageSourceMap, PackageSourceName, PackageSourceResult } from '../../../services/ontologyPackages';
import { ErrorBanner } from '../../../ui';
import { LinkList } from '../../excel/DataLinks';
import { n, plural } from '../../excel/excelText';
import { keepsDatabases, likelyDatabase } from '../../semantic-models/interchange/newModelSources';
import { useCatalogTree, type CatalogTree } from '../../semantic-models/wizard/useCatalogTree';

export interface PackageCheckRequest {
  ontologyName: string;
  modelName?: string;
  sourceMap?: PackageSourceMap;
}

interface PackageChoicesProps {
  pkg: OntologyPackage;
  /** A request is on its way, or the work is in its first second. */
  busy: boolean;
  error: string | null;
  onCheck: (request: PackageCheckRequest, connectionNames: string[]) => void;
  onImport: () => void;
  onCancel: () => void;
}

const sameType = (c: CatalogConnection, source: PackageSourceName) => source.dbType !== null && c.dbType === source.dbType;

/** The one connection with the name and type the source had where the package was made. */
export function matchingConnection(source: PackageSourceName, connections: readonly CatalogConnection[]): string | null {
  const wanted = source.connectionName?.trim().toLowerCase();
  if (!wanted) return null;
  const found = connections.filter((c) => c.name.trim().toLowerCase() === wanted && sameType(c, source));
  return found.length === 1 ? found[0].id : null;
}

interface Answer {
  source: PackageSourceName;
  connectionId: string | null;
  database: string | null;
  keeps: boolean;
  preselected: boolean;
}

function resolve(
  pkg: OntologyPackage,
  chosen: { connections: Record<string, string>; databases: Record<string, string> },
  usable: CatalogConnection[],
  tree: CatalogTree,
): Answer[] {
  return pkg.sourceNames.map((source) => {
    const stored = pkg.choices?.sourceMap[source.name];
    const picked = chosen.connections[source.name] ?? stored?.connectionId;
    const match = matchingConnection(source, usable);
    const connectionId = picked && usable.some((c) => c.id === picked) ? picked : match;
    const keeps = keepsDatabases({ name: source.name, databases: source.databases, datasets: [] });
    const database =
      !connectionId || keeps
        ? null
        : (chosen.databases[source.name] ??
          (stored && stored.connectionId === connectionId ? stored.database : null) ??
          likelyDatabase({ name: source.name, databases: source.databases, datasets: [] }, tree.databases[connectionId]));
    return { source, connectionId, database, keeps, preselected: !chosen.connections[source.name] && match !== null && connectionId === match };
  });
}

/** True when these are the choices the last check was asked with. */
function sameAsChecked(pkg: OntologyPackage, request: PackageCheckRequest): boolean {
  const before = pkg.choices;
  if (!before) return false;
  if (before.ontologyName !== request.ontologyName) return false;
  if ((before.modelName ?? null) !== (request.modelName ?? null)) return false;
  const names = Object.keys(request.sourceMap ?? {});
  if (names.length !== Object.keys(before.sourceMap ?? {}).length) return false;
  return names.every((name) => {
    const a = request.sourceMap![name];
    const b = before.sourceMap[name];
    return !!b && a.connectionId === b.connectionId && a.database === b.database;
  });
}

/** The result of the check for one source, by its key, else by the chosen connection. */
function resultOf(results: readonly PackageSourceResult[], answer: Answer): PackageSourceResult | undefined {
  return results.find((r) => r.sourceKey.toLowerCase() === answer.source.name.toLowerCase()) ?? results.find((r) => r.connectionId === answer.connectionId);
}

const SummaryRow = ({ label, children }: { label: string; children: ReactNode }) => (
  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '180px minmax(0, 1fr)' }, columnGap: 2, py: 1.25, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0, pt: 0 } }}>
    <Typography component="dt" color="text.secondary">
      {label}
    </Typography>
    <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>
      {children}
    </Box>
  </Box>
);

function DatabaseField({ answer: a, connectionId, tree, onChange, disabled }: { answer: Answer; connectionId: string; tree: CatalogTree; onChange: (database: string) => void; disabled: boolean }) {
  const { open } = tree;
  useEffect(() => open(connectionId), [open, connectionId]);
  const level = tree.databases[connectionId];
  if (!level || level.status === 'loading') return <Skeleton variant="rounded" height={56} aria-label="Reading the databases" />;
  if (level.status === 'error') return <ErrorBanner error={level.message} onRetry={() => tree.retry(connectionId)} />;
  if (level.items.length === 0) return <Typography variant="body2">The connection shows no database. Check what its user may read.</Typography>;
  const [wanted] = a.source.databases;
  const help = [
    wanted !== undefined && a.database !== null && a.database.toLowerCase() !== wanted.toLowerCase() && `The package says ${wanted}. ${a.database} is used in its place.`,
    level.listing.status === 'saved_only' && `Only this database can be chosen: ${listingReasonText(level.listing.reason)}.`,
  ].filter(Boolean);
  return (
    <TextField
      select
      fullWidth
      label={`Database for ${a.source.connectionName ?? a.source.name}`}
      value={level.items.some((d) => d.name === a.database) ? a.database : ''}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      helperText={help.join(' ') || undefined}
      FormHelperTextProps={{ sx: { overflowWrap: 'anywhere' } }}
    >
      {level.items.map(({ name }) => (
        <MenuItem key={name} value={name} sx={{ minHeight: 44, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {name}
        </MenuItem>
      ))}
    </TextField>
  );
}

function problemList(problems: readonly PackageProblem[], label: string) {
  return (
    <Box component="ul" aria-label={label} sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
      {problems.map((p, i) => (
        <Typography component="li" variant="body2" key={`${p.path} ${i}`} sx={{ overflowWrap: 'anywhere' }}>
          {p.message}
        </Typography>
      ))}
    </Box>
  );
}

const UNCHECKED_SOURCE: Record<string, string> = {
  listing_failed: 'The tables of this connection could not be listed. Check that the connection works, then check again.',
  connection_access_required: 'You may not use this connection. Ask its owner to share it with you, or choose another one.',
};

const warningText = (w: unknown): string => (typeof w === 'string' ? w : ((w as { message?: string }).message ?? ''));

/** What the check found beyond the counts in the rows. */
function CheckFindings({ pkg }: { pkg: OntologyPackage }) {
  const check = pkg.check;
  if (!check) return null;
  const missing = check.sources.flatMap((s) => s.missing.map((m) => ({ ...m, connection: s.connectionName })));
  const unchecked = check.sources.filter((s) => s.status === 'could_not_be_checked');
  const errors = check.problems.filter((p) => p.severity === 'error');
  const warnings = [...check.problems.filter((p) => p.severity !== 'error'), ...check.warnings.map((w) => ({ message: warningText(w), path: '' }) as PackageProblem)].filter((p) => p.message);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 2 }}>
      {unchecked.map((s) => (
        <Alert key={s.sourceKey} severity="error" variant="outlined">
          <strong>{`${s.connectionName} was not checked.`}</strong> {UNCHECKED_SOURCE[s.code ?? ''] ?? 'Check again.'}
        </Alert>
      ))}
      {errors.length > 0 && (
        <Alert severity="error" variant="outlined">
          <strong>{`${plural(errors.length, 'problem')} stop${errors.length === 1 ? 's' : ''} the import.`}</strong>
          {problemList(errors, 'Problems')}
        </Alert>
      )}
      {missing.length > 0 && (
        <Alert severity="warning" variant="outlined">
          <strong>{`${plural(missing.length, 'table was', 'tables were')} not found.`}</strong> The import goes on. {missing.length === 1 ? 'It will not answer' : 'They will not answer'} questions until{' '}
          {missing.length === 1 ? 'it exists' : 'they exist'}.
          <Box component="ul" aria-label="Tables not found" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
            {missing.map((m) => (
              <Typography component="li" variant="body2" key={`${m.connection} ${m.source}`} sx={{ overflowWrap: 'anywhere' }}>
                {`${m.source} in ${m.connection}`}
              </Typography>
            ))}
          </Box>
        </Alert>
      )}
      {warnings.length > 0 && (
        <Alert severity="info" variant="outlined">
          <strong>{plural(warnings.length, 'note')}</strong>
          {problemList(warnings, 'Notes')}
        </Alert>
      )}
    </Box>
  );
}

export function PackageChoices({ pkg, busy, error, onCheck, onImport, onCancel }: PackageChoicesProps) {
  const manifest = pkg.manifest!;
  const model = manifest.semanticModel;
  const tree = useCatalogTree();
  const usable = tree.connections.filter((c) => c.capabilities.discovery);
  const [connections, setConnections] = useState<Record<string, string>>({});
  const [databases, setDatabases] = useState<Record<string, string>>({});
  const [ontologyName, setOntologyName] = useState(pkg.choices?.ontologyName ?? manifest.ontology.name);
  const [modelName, setModelName] = useState(pkg.choices?.modelName ?? model?.name ?? '');

  const answers = resolve(pkg, { connections, databases }, usable, tree);
  const answered = answers.every((a) => a.connectionId !== null && (a.keeps || a.database !== null));
  const request: PackageCheckRequest = {
    ontologyName: ontologyName.trim(),
    ...(model ? { modelName: modelName.trim() } : {}),
    ...(answers.length > 0 && answered ? { sourceMap: Object.fromEntries(answers.map((a) => [a.source.name, { connectionId: a.connectionId!, database: a.database }])) } : {}),
  };
  /** The check on screen is of these choices. */
  const current = pkg.phase === 'check' && pkg.status === 'completed' && pkg.check !== null && answered && sameAsChecked(pkg, request);
  const ready = current && pkg.check!.passed;
  const named = request.ontologyName !== '' && (!model || modelName.trim() !== '');
  const canCheck = named && answered && !busy;
  const links = pkg.links ?? { total: 0, fit: 0, notFitting: [] };
  const nameOf = (id: string | null) => usable.find((c) => c.id === id)?.name ?? '';

  return (
    <Card variant="outlined" component="section" aria-label="What the package holds" sx={{ flex: 'none', mb: 2, p: { xs: 2.5, sm: 3.5 } }}>
      <ErrorBanner error={error} />
      <Box component="dl" sx={{ m: 0 }}>
        <SummaryRow label="Ontology">{`${manifest.ontology.name} · ${plural(manifest.ontology.concepts, 'concept')}`}</SummaryRow>
        <SummaryRow label="Semantic model">
          {model ? `${model.name} · ${plural(model.tables, 'table')} from ${plural(model.sources.length, 'connection')}` : 'None in the package'}
        </SummaryRow>
        <SummaryRow label="Data links">
          {!model ? (
            'No semantic model in the package, so no data links.'
          ) : links.total === 0 ? (
            'None in the package.'
          ) : links.fit === links.total ? (
            `${plural(links.total, 'data link')}. All of them fit.`
          ) : (
            <>
              {`${n(links.fit)} of ${plural(links.total, 'data link')} fit. The others are left out.`}
              <LinkList links={links.notFitting} label={`See the ${plural(links.total - links.fit, 'link')} left out`} cut={links.notFitting.length < links.total - links.fit} />
            </>
          )}
        </SummaryRow>
      </Box>

      {answers.length > 0 && (
        <Box sx={{ mt: 2.5 }}>
          <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
            Which connections hold this data here?
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            A package never contains passwords. Choose your own connection for each one in the file.
          </Typography>
          {tree.status === 'loading' && <Skeleton variant="rounded" height={56} aria-label="Reading the connections" />}
          {tree.status === 'error' && <ErrorBanner error={tree.error ?? 'The connections could not be read'} onRetry={() => void tree.reload()} />}
          {tree.status === 'ready' && usable.length === 0 && (
            <Alert severity="warning" sx={{ mb: 1.5 }}>
              You have no connection whose tables Knecta can list. Ask a colleague to share one, or{' '}
              <Link component={RouterLink} to="/connections" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
                add one in Connections
              </Link>
              .
            </Alert>
          )}
          {tree.status === 'ready' &&
            usable.length > 0 &&
            answers.map((a) => {
              const title = a.source.connectionName ?? a.source.name;
              const result = current ? resultOf(pkg.check!.sources, a) : undefined;
              return (
                <Box
                  key={a.source.name}
                  sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) minmax(0, 320px)' }, gap: 1.5, alignItems: 'start', py: 1.5, borderTop: 1, borderColor: 'divider' }}
                >
                  <Box sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {result && result.status === 'checked'
                        ? `${plural(result.tables, 'table')} in the file, ${n(result.found)} found`
                        : `${plural(a.source.tables, 'table')} in the file`}
                      {a.source.dbType ? ` · ${dbTypeLabel(a.source.dbType as CatalogConnection['dbType'])}` : ''}
                    </Typography>
                  </Box>
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
                    <TextField
                      select
                      fullWidth
                      label={`Connection for ${title}`}
                      value={a.connectionId ?? ''}
                      onChange={(e) => {
                        setConnections((c) => ({ ...c, [a.source.name]: e.target.value }));
                        setDatabases((d) => {
                          const next = { ...d };
                          delete next[a.source.name];
                          return next;
                        });
                      }}
                      disabled={busy}
                      helperText={a.preselected ? 'Preselected: it has the same name and type.' : undefined}
                      SelectProps={{ renderValue: (id) => nameOf(id as string) }}
                    >
                      {usable.map((c) => (
                        <MenuItem key={c.id} value={c.id} sx={{ minHeight: 44, display: 'block', whiteSpace: 'normal' }}>
                          <Typography component="span" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                            {c.name}
                          </Typography>
                          <Typography component="span" variant="body2" color="text.secondary">
                            {dbTypeLabel(c.dbType)}
                            {c.databaseName ? ` · database ${c.databaseName}` : ''}
                          </Typography>
                        </MenuItem>
                      ))}
                    </TextField>
                    {a.connectionId && !a.keeps && (
                      <DatabaseField answer={a} connectionId={a.connectionId} tree={tree} onChange={(database) => setDatabases((d) => ({ ...d, [a.source.name]: database }))} disabled={busy} />
                    )}
                  </Box>
                </Box>
              );
            })}
        </Box>
      )}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: model ? '1fr 1fr' : '1fr' }, gap: 1.5, mt: 2 }}>
        <TextField label="Ontology name" required value={ontologyName} onChange={(e) => setOntologyName(e.target.value)} disabled={busy} inputProps={{ maxLength: 200 }} />
        {model && <TextField label="Semantic model name" required value={modelName} onChange={(e) => setModelName(e.target.value)} disabled={busy} inputProps={{ maxLength: 200 }} />}
      </Box>

      <CheckFindings pkg={current ? pkg : { ...pkg, check: null }} />

      <Box sx={{ mt: 2.5 }}>
        <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
          What Knecta will create
        </Typography>
        <Box component="ol" sx={{ m: 0, pl: 2.5 }}>
          {model && <li>{`Semantic model ${request.modelName}, from the package`}</li>}
          <li>{`Ontology ${request.ontologyName}${model ? ', connected to it' : ''}`}</li>
          {model && links.total > 0 && <li>{`Data links: ${plural(links.fit, 'link')}, ready for questions after the build`}</li>}
        </Box>
      </Box>

      <Alert severity="info" variant="outlined" icon={<LinkIcon fontSize="inherit" aria-hidden />} role="note" sx={{ mt: 2 }}>
        Nothing that exists in Knecta is changed. If a step stops, you can continue it.
      </Alert>

      <Box sx={{ display: 'flex', flexDirection: { xs: 'column-reverse', sm: 'row' }, justifyContent: 'flex-end', gap: 1, mt: 2.5, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        {ready ? (
          <Button variant="contained" onClick={onImport} disabled={busy}>
            {busy ? 'Starting…' : 'Import package'}
          </Button>
        ) : (
          <Button variant="contained" onClick={() => onCheck(request, answers.map((a) => nameOf(a.connectionId)))} disabled={!canCheck}>
            {busy ? 'Starting…' : current ? 'Check again' : 'Check the package'}
          </Button>
        )}
      </Box>
    </Card>
  );
}
