import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Alert,
  Box,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  FormControlLabel,
  Switch,
  CircularProgress,
} from '@mui/material';
import type {
  DataConnection,
  CreateConnectionPayload,
  UpdateConnectionPayload,
  TestConnectionPayload,
  ConnectionTestResult,
  DatabaseType,
} from '../../types';
import { useBreakpoint } from '../../ui';

interface ConnectionDialogProps {
  open: boolean;
  onClose: () => void;
  onSave: (data: CreateConnectionPayload | UpdateConnectionPayload) => Promise<void>;
  onTestNew: (data: TestConnectionPayload) => Promise<ConnectionTestResult>;
  connection?: DataConnection | null;
}

const DEFAULT_PORTS: Record<DatabaseType, number> = {
  postgresql: 5432,
  mysql: 3306,
  sqlserver: 1433,
  databricks: 443,
  snowflake: 443,
  s3: 443,
  azure_blob: 443,
};

/** What an empty database means, per type that shows the field. */
const ALL_DATABASES_HINT = 'Optional. When empty, Knecta lists every database the login can read.';
const DATABASE_HINTS: Partial<Record<DatabaseType, string>> = {
  postgresql: ALL_DATABASES_HINT,
  snowflake: ALL_DATABASES_HINT,
  // No table listing for these types yet, so the hint says what the connection itself does.
  mysql: 'Optional. When empty, the connection opens without a default database.',
  sqlserver: "Optional. When empty, the login's default database is used.",
  databricks: 'Optional. Knecta connects through the HTTP path, not this name.',
};

/** Types that use cloud storage semantics (no port/DB/SSL fields) */
const CLOUD_STORAGE_TYPES: DatabaseType[] = ['s3', 'azure_blob'];

export function ConnectionDialog({ open, onClose, onSave, onTestNew, connection }: ConnectionDialogProps) {
  const { isPhone } = useBreakpoint();
  // Form state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [dbType, setDbType] = useState<DatabaseType>('postgresql');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(5432);
  const [databaseName, setDatabaseName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [useSsl, setUseSsl] = useState(false);

  // Type-specific options — standard DB types
  const [httpPath, setHttpPath] = useState('');
  const [account, setAccount] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const [role, setRole] = useState('');
  const [schema, setSchema] = useState('');
  const [instanceName, setInstanceName] = useState('');
  const [encrypt, setEncrypt] = useState(false);
  const [trustServerCertificate, setTrustServerCertificate] = useState(true);

  // Type-specific options — S3
  const [region, setRegion] = useState('');
  const [bucket, setBucket] = useState('');
  const [pathPrefix, setPathPrefix] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');

  // Type-specific options — Azure Blob
  const [containerName, setContainerName] = useState('');
  const [authMethod, setAuthMethod] = useState<'key' | 'sas'>('key');

  // Snowflake auth method
  const [snowflakeAuthMethod, setSnowflakeAuthMethod] = useState<'password' | 'key_pair'>('password');
  // Databricks auth method
  const [databricksAuthMethod, setDatabricksAuthMethod] = useState<'token' | 'oauth_m2m'>('token');
  // Snowflake key pair fields
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  // Databricks OAuth M2M fields
  const [oauthClientId, setOauthClientId] = useState('');

  // UI state
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [portManuallySet, setPortManuallySet] = useState(false);

  // Reset form to defaults
  const resetForm = () => {
    setName('');
    setDescription('');
    setDbType('postgresql');
    setHost('');
    setPort(5432);
    setDatabaseName('');
    setUsername('');
    setPassword('');
    setUseSsl(false);
    setHttpPath('');
    setAccount('');
    setWarehouse('');
    setRole('');
    setSchema('');
    setInstanceName('');
    setEncrypt(false);
    setTrustServerCertificate(true);
    setRegion('');
    setBucket('');
    setPathPrefix('');
    setEndpointUrl('');
    setContainerName('');
    setAuthMethod('key');
    setSnowflakeAuthMethod('password');
    setDatabricksAuthMethod('token');
    setPrivateKey('');
    setPassphrase('');
    setOauthClientId('');
    setPortManuallySet(false);
  };

  // Initialize from connection prop (edit mode)
  useEffect(() => {
    if (connection) {
      setName(connection.name);
      setDescription(connection.description || '');
      setDbType(connection.dbType);
      setHost(connection.host);
      setPort(connection.port);
      setDatabaseName(connection.databaseName || '');
      setUsername(connection.username || '');
      setPassword('');
      setUseSsl(connection.useSsl);

      const opts = (connection.options as Record<string, unknown>) || {};
      setHttpPath((opts.httpPath as string) || '');
      setAccount((opts.account as string) || '');
      setWarehouse((opts.warehouse as string) || '');
      setRole((opts.role as string) || '');
      setSchema((opts.schema as string) || '');
      setInstanceName((opts.instanceName as string) || '');
      setEncrypt((opts.encrypt as boolean) || false);
      setTrustServerCertificate((opts.trustServerCertificate as boolean) ?? true);

      // S3 options
      if (opts.region) setRegion(opts.region as string);
      if (opts.bucket) setBucket(opts.bucket as string);
      if (opts.pathPrefix) setPathPrefix(opts.pathPrefix as string);
      if (opts.endpointUrl) setEndpointUrl(opts.endpointUrl as string);

      // Azure Blob options
      if (opts.containerName) setContainerName(opts.containerName as string);
      if (opts.authMethod && connection.dbType === 'azure_blob') setAuthMethod(opts.authMethod as 'key' | 'sas');

      // Snowflake auth method (private key is never sent back from server)
      if (connection.dbType === 'snowflake') {
        setSnowflakeAuthMethod((opts.authMethod as 'password' | 'key_pair') || 'password');
      }

      // Databricks auth method
      if (connection.dbType === 'databricks') {
        setDatabricksAuthMethod((opts.authMethod as 'token' | 'oauth_m2m') || 'token');
        if (opts.oauthClientId) setOauthClientId(opts.oauthClientId as string);
      }
    } else {
      resetForm();
    }
    setTestResult(null);
    setError(null);
  }, [connection, open]);

  // Build options object from type-specific fields
  const buildOptions = (): Record<string, unknown> | undefined => {
    const opts: Record<string, unknown> = {};

    switch (dbType) {
      case 'databricks':
        opts.authMethod = databricksAuthMethod;
        if (httpPath) opts.httpPath = httpPath;
        if (databricksAuthMethod === 'oauth_m2m' && oauthClientId) opts.oauthClientId = oauthClientId;
        break;
      case 'snowflake':
        opts.authMethod = snowflakeAuthMethod;
        if (account) opts.account = account;
        if (warehouse) opts.warehouse = warehouse;
        if (role) opts.role = role;
        if (schema) opts.schema = schema;
        break;
      case 'sqlserver':
        if (instanceName) opts.instanceName = instanceName;
        opts.encrypt = encrypt;
        opts.trustServerCertificate = trustServerCertificate;
        break;
      case 'postgresql':
      case 'mysql':
        if (schema) opts.schema = schema;
        break;
      case 's3':
        if (region) opts.region = region;
        if (bucket) opts.bucket = bucket;
        if (pathPrefix) opts.pathPrefix = pathPrefix;
        if (endpointUrl) opts.endpointUrl = endpointUrl;
        break;
      case 'azure_blob':
        if (containerName) opts.containerName = containerName;
        if (pathPrefix) opts.pathPrefix = pathPrefix;
        opts.authMethod = authMethod;
        break;
    }

    return Object.keys(opts).length > 0 ? opts : undefined;
  };

  // Handle database type change
  const handleDbTypeChange = (newType: DatabaseType) => {
    setDbType(newType);
    if (!portManuallySet) {
      setPort(DEFAULT_PORTS[newType]);
    }
    setTestResult(null);
  };

  // Validate form
  const validateForm = (): string | null => {
    if (!name.trim()) return 'Name is required';
    if (dbType === 's3') {
      if (!region.trim()) return 'Region is required for S3 connections';
    } else if (dbType === 'snowflake') {
      // Snowflake uses Account, not Host/Port
    } else {
      if (!host.trim()) return 'Host is required';
      if (!port || port < 1) return 'Valid port is required';
    }
    if (dbType === 'databricks' && !httpPath.trim()) return 'HTTP Path is required for Databricks';
    if (dbType === 'snowflake' && !account.trim()) return 'Account is required for Snowflake';
    if (dbType === 'snowflake' && snowflakeAuthMethod === 'key_pair' && !connection && !privateKey.trim()) {
      return 'Private Key is required for Key Pair authentication';
    }
    if (dbType === 'databricks' && databricksAuthMethod === 'oauth_m2m' && !oauthClientId.trim()) {
      return 'OAuth Client ID is required for OAuth M2M authentication';
    }
    return null;
  };

  // Derive the effective host for S3 (region doubles as host for backend validation)
  // Snowflake uses Account instead of Host — send account as host for backend DTO validation
  const effectiveHost = dbType === 's3' ? region : dbType === 'snowflake' ? (account || 'snowflake') : host;

  // Handle submit
  const handleSubmit = async () => {
    setError(null);

    const validationError = validateForm();
    if (validationError) {
      setError(validationError);
      return;
    }

    setIsSubmitting(true);
    // An emptied field clears the stored value on edit (null); on create it is left out.
    const empty = connection ? null : undefined;
    try {
      const data: any = {
        name: name.trim(),
        description: description.trim() || empty,
        dbType,
        host: effectiveHost.trim(),
        port,
        databaseName: databaseName.trim() || empty,
        username: username.trim() || empty,
        useSsl,
        options: buildOptions(),
      };

      // Build credential payload
      if (dbType === 'snowflake' && snowflakeAuthMethod === 'key_pair') {
        if (privateKey) {
          data.password = JSON.stringify({
            privateKey,
            ...(passphrase ? { passphrase } : {}),
          });
        }
      } else if (password) {
        data.password = password;
      }

      await onSave(data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save connection');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Handle test connection
  const handleTest = async () => {
    setTestResult(null);
    setIsTesting(true);
    try {
      const data: TestConnectionPayload = {
        dbType,
        host: effectiveHost.trim(),
        port,
        databaseName: databaseName.trim() || undefined,
        username: username.trim() || undefined,
        password:
          dbType === 'snowflake' && snowflakeAuthMethod === 'key_pair'
            ? privateKey
              ? JSON.stringify({ privateKey, ...(passphrase ? { passphrase } : {}) })
              : undefined
            : password || undefined,
        useSsl,
        options: buildOptions(),
      };
      const result = await onTestNew(data);
      setTestResult(result);
    } catch (err) {
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : 'Test failed',
        latencyMs: 0,
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleClose = () => {
    if (!isSubmitting) {
      onClose();
    }
  };

  const isCloudStorage = CLOUD_STORAGE_TYPES.includes(dbType);

  // Dynamic labels
  const hostLabel = dbType === 's3' ? 'Region' : dbType === 'azure_blob' ? 'Account URL' : 'Host';
  const hostHelperText =
    dbType === 's3'
      ? 'e.g., us-east-1'
      : dbType === 'azure_blob'
        ? 'e.g., myaccount.blob.core.windows.net'
        : undefined;
  const usernameLabel = dbType === 's3' ? 'Access Key ID' : dbType === 'azure_blob' ? 'Account Name' : 'Username';
  const passwordLabel =
    dbType === 's3'
      ? 'Secret Access Key'
      : dbType === 'azure_blob'
        ? authMethod === 'sas'
          ? 'SAS Token'
          : 'Account Key'
        : dbType === 'databricks'
          ? databricksAuthMethod === 'oauth_m2m'
            ? 'Client Secret'
            : 'Access Token'
          : 'Password';

  // Read-only guidance: the agents send LLM-written SQL through this connection.
  const readOnlyHint =
    dbType === 's3'
      ? 'Use credentials that can only read and list this bucket (for example s3:GetObject and s3:ListBucket).'
      : dbType === 'azure_blob'
        ? 'Use a key or SAS token that can only read and list this container.'
        : dbType === 'snowflake'
          ? 'Use a role with USAGE and SELECT only. Snowflake has no read-only session mode, so the role is what stops writes.'
          : dbType === 'databricks'
            ? 'Use a principal with SELECT only. Databricks has no read-only session mode, so its grants are what stop writes.'
            : dbType === 'sqlserver'
              ? 'Use a login with SELECT only (for example db_datareader).'
              : dbType === 'mysql'
                ? 'Use a user with SELECT only.'
                : 'Use a role with SELECT only, not a superuser.';

  // Test button is disabled when the primary identifier is missing
  const testDisabled = isSubmitting || isTesting || (dbType === 's3' ? !region : dbType === 'snowflake' ? !account : !host);

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth fullScreen={isPhone}>
      <DialogTitle>{connection ? 'Edit Connection' : 'Add Connection'}</DialogTitle>
      <DialogContent>
        <Box display="flex" flexDirection="column" gap={2} mt={1}>
          {error && <Alert severity="error">{error}</Alert>}

          <Alert severity="info" role="note" data-testid="read-only-role-hint">
            Connect with a read-only role. The AI agents run queries they write themselves through this
            connection; Knecta checks every query is a single read-only statement, and the role makes sure
            nothing else can change your data. {readOnlyHint}
          </Alert>

          <TextField
            label="Connection Name"
            required
            fullWidth
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={isSubmitting}
          />

          <TextField
            label="Description"
            fullWidth
            multiline
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={isSubmitting}
          />

          <FormControl required fullWidth>
            <InputLabel>Database Type</InputLabel>
            <Select
              value={dbType}
              onChange={(e) => handleDbTypeChange(e.target.value as DatabaseType)}
              disabled={isSubmitting}
              label="Database Type"
            >
              <MenuItem value="postgresql">PostgreSQL</MenuItem>
              <MenuItem value="mysql">MySQL</MenuItem>
              <MenuItem value="sqlserver">SQL Server</MenuItem>
              <MenuItem value="databricks">Databricks</MenuItem>
              <MenuItem value="snowflake">Snowflake</MenuItem>
              <MenuItem value="s3">Amazon S3</MenuItem>
              <MenuItem value="azure_blob">Azure Blob Storage</MenuItem>
            </Select>
          </FormControl>

          {/* Host / Region / Account URL — hidden for S3 and Snowflake (Snowflake uses Account) */}
          {dbType !== 's3' && dbType !== 'snowflake' && (
            <Box display="flex" gap={2}>
              <TextField
                label={hostLabel}
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                sx={{ flex: 1 }}
                disabled={isSubmitting}
                helperText={hostHelperText}
              />
              {/* Port — hidden for cloud storage types */}
              {!isCloudStorage && (
                <TextField
                  label="Port"
                  required
                  type="number"
                  value={port}
                  onChange={(e) => setPort(parseInt(e.target.value, 10))}
                  onFocus={() => setPortManuallySet(true)}
                  sx={{ width: 120 }}
                  disabled={isSubmitting}
                />
              )}
            </Box>
          )}

          {/* Database Name — hidden for cloud storage types and Snowflake (Snowflake has its own Database Name in its section) */}
          {!isCloudStorage && dbType !== 'snowflake' && (
            <TextField
              label="Database Name"
              fullWidth
              value={databaseName}
              onChange={(e) => setDatabaseName(e.target.value)}
              helperText={DATABASE_HINTS[dbType]}
              disabled={isSubmitting}
            />
          )}

          <Box display="flex" gap={2}>
            {!(dbType === 'databricks' && databricksAuthMethod === 'oauth_m2m') && (
              <TextField
                label={usernameLabel}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                sx={{ flex: 1 }}
                disabled={isSubmitting}
              />
            )}
            {!(dbType === 'snowflake' && snowflakeAuthMethod === 'key_pair') && (
              <TextField
                label={passwordLabel}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                sx={{ flex: 1 }}
                disabled={isSubmitting}
                helperText={connection ? 'Leave blank to keep existing' : undefined}
              />
            )}
          </Box>

          {/* SSL switch — hidden for cloud storage types and Snowflake (always HTTPS) */}
          {!isCloudStorage && dbType !== 'snowflake' && (
            <FormControlLabel
              control={<Switch checked={useSsl} onChange={(e) => setUseSsl(e.target.checked)} disabled={isSubmitting} />}
              label="Use SSL"
            />
          )}

          {dbType === 'databricks' && (
            <>
              <FormControl fullWidth disabled={isSubmitting}>
                <InputLabel>Authentication Method</InputLabel>
                <Select
                  value={databricksAuthMethod}
                  onChange={(e) => setDatabricksAuthMethod(e.target.value as 'token' | 'oauth_m2m')}
                  label="Authentication Method"
                >
                  <MenuItem value="token">Personal Access Token</MenuItem>
                  <MenuItem value="oauth_m2m">OAuth M2M (Recommended)</MenuItem>
                </Select>
              </FormControl>
              {databricksAuthMethod === 'oauth_m2m' && (
                <TextField
                  label="OAuth Client ID"
                  required
                  fullWidth
                  value={oauthClientId}
                  onChange={(e) => setOauthClientId(e.target.value)}
                  disabled={isSubmitting}
                  helperText="Service principal client ID from your Databricks workspace"
                />
              )}
              <TextField
                label="HTTP Path"
                required
                fullWidth
                value={httpPath}
                onChange={(e) => setHttpPath(e.target.value)}
                disabled={isSubmitting}
                helperText="e.g., /sql/1.0/warehouses/abc123"
              />
            </>
          )}

          {dbType === 'snowflake' && (
            <>
              <FormControl fullWidth disabled={isSubmitting}>
                <InputLabel>Authentication Method</InputLabel>
                <Select
                  value={snowflakeAuthMethod}
                  onChange={(e) => setSnowflakeAuthMethod(e.target.value as 'password' | 'key_pair')}
                  label="Authentication Method"
                >
                  <MenuItem value="password">Username / Password</MenuItem>
                  <MenuItem value="key_pair">Key Pair (Recommended)</MenuItem>
                </Select>
              </FormControl>
              <TextField
                label="Account Identifier"
                required
                fullWidth
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                disabled={isSubmitting}
                placeholder="myorg-myaccount"
                helperText="Found in your Snowflake URL: https://<account-identifier>.snowflakecomputing.com"
              />
              <TextField
                label="Database Name"
                fullWidth
                value={databaseName}
                onChange={(e) => setDatabaseName(e.target.value)}
                helperText={DATABASE_HINTS[dbType]}
                disabled={isSubmitting}
              />
              <Box display="flex" gap={2}>
                <TextField
                  label="Warehouse"
                  value={warehouse}
                  onChange={(e) => setWarehouse(e.target.value)}
                  sx={{ flex: 1 }}
                  disabled={isSubmitting}
                />
                <TextField
                  label="Role"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  sx={{ flex: 1 }}
                  disabled={isSubmitting}
                />
              </Box>
              <TextField
                label="Schema"
                fullWidth
                value={schema}
                onChange={(e) => setSchema(e.target.value)}
                disabled={isSubmitting}
              />
              {snowflakeAuthMethod === 'key_pair' && (
                <>
                  <TextField
                    label="Private Key (PEM)"
                    required={!connection}
                    fullWidth
                    multiline
                    rows={4}
                    value={privateKey}
                    onChange={(e) => setPrivateKey(e.target.value)}
                    disabled={isSubmitting}
                    helperText={connection ? 'Leave blank to keep existing' : 'Paste RSA private key in PEM format'}
                    placeholder={'-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'}
                  />
                  <TextField
                    label="Private Key Passphrase"
                    type="password"
                    fullWidth
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    disabled={isSubmitting}
                    helperText="Optional. Only needed if the private key is encrypted."
                  />
                </>
              )}
            </>
          )}

          {dbType === 'sqlserver' && (
            <>
              <TextField
                label="Instance Name"
                fullWidth
                value={instanceName}
                onChange={(e) => setInstanceName(e.target.value)}
                disabled={isSubmitting}
              />
              <FormControlLabel
                control={
                  <Switch checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} disabled={isSubmitting} />
                }
                label="Encrypt Connection"
              />
              <FormControlLabel
                control={
                  <Switch
                    checked={trustServerCertificate}
                    onChange={(e) => setTrustServerCertificate(e.target.checked)}
                    disabled={isSubmitting}
                  />
                }
                label="Trust Server Certificate"
              />
            </>
          )}

          {(dbType === 'postgresql' || dbType === 'mysql') && (
            <TextField
              label="Schema"
              fullWidth
              value={schema}
              onChange={(e) => setSchema(e.target.value)}
              disabled={isSubmitting}
            />
          )}

          {/* S3-specific fields */}
          {dbType === 's3' && (
            <>
              <TextField
                label="Region"
                required
                fullWidth
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                disabled={isSubmitting}
                helperText="e.g., us-east-1"
              />
              <TextField
                label="Bucket"
                fullWidth
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                disabled={isSubmitting}
                helperText="Leave blank to list all accessible buckets"
              />
              <TextField
                label="Path Prefix"
                fullWidth
                value={pathPrefix}
                onChange={(e) => setPathPrefix(e.target.value)}
                disabled={isSubmitting}
                helperText="Filter to a specific folder path"
              />
              <TextField
                label="Custom Endpoint URL"
                fullWidth
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                disabled={isSubmitting}
                helperText="Optional. For S3-compatible services"
              />
            </>
          )}

          {/* Azure Blob-specific fields */}
          {dbType === 'azure_blob' && (
            <>
              <FormControl fullWidth disabled={isSubmitting}>
                <InputLabel>Authentication Method</InputLabel>
                <Select
                  value={authMethod}
                  onChange={(e) => setAuthMethod(e.target.value as 'key' | 'sas')}
                  label="Authentication Method"
                >
                  <MenuItem value="key">Account Key</MenuItem>
                  <MenuItem value="sas">SAS Token</MenuItem>
                </Select>
              </FormControl>
              <TextField
                label="Container"
                fullWidth
                value={containerName}
                onChange={(e) => setContainerName(e.target.value)}
                disabled={isSubmitting}
                helperText="Leave blank to list all containers"
              />
              <TextField
                label="Path Prefix"
                fullWidth
                value={pathPrefix}
                onChange={(e) => setPathPrefix(e.target.value)}
                disabled={isSubmitting}
                helperText="Filter to a specific folder path"
              />
            </>
          )}

          {testResult && (
            <Alert severity={testResult.success ? 'success' : 'error'}>
              {testResult.message}
              {testResult.success && ` (${testResult.latencyMs}ms)`}
            </Alert>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleTest} disabled={testDisabled}>
          {isTesting ? <CircularProgress size={20} /> : 'Test Connection'}
        </Button>
        <Box sx={{ flex: 1 }} />
        <Button onClick={handleClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button variant="contained" onClick={handleSubmit} disabled={isSubmitting}>
          {isSubmitting ? <CircularProgress size={20} /> : connection ? 'Save Changes' : 'Create'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
