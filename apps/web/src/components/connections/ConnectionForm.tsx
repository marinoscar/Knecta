import { useState, useEffect, useRef, type ReactNode } from 'react';
import {
  TextField,
  Alert,
  Box,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  FormControlLabel,
  Switch,
} from '@mui/material';
import { CONNECTION_CREATION_RESTRICTED, CONNECTION_PASSWORD_REQUIRED, hasErrorCode } from '../../services/errorCodes';
import type {
  DataConnection,
  CreateConnectionPayload,
  UpdateConnectionPayload,
  TestConnectionPayload,
  ConnectionTestResult,
  DatabaseType,
} from '../../types';
import { editedSettings, newSettings, optionFieldsOf, type OptionFields } from './connectionSettings';

export interface ConnectionFormParts {
  /** The fields and, under them, the result of the test. */
  fields: ReactNode;
  /** Why the form was not saved, or null. */
  error: ReactNode;
  isSubmitting: boolean;
  isTesting: boolean;
  /** False where the settings cannot be changed: there is nothing to try before saving. */
  canTest: boolean;
  /** The test needs at least the address of the source. */
  testDisabled: boolean;
  test: () => void;
  submit: () => void;
}

interface ConnectionFormProps {
  /** The connection to edit; none creates one. */
  connection?: DataConnection | null;
  /** The person may change the name and description only: the other values show, and are not sent. */
  settingsReadOnly?: boolean;
  /** A change of this starts the form again (a dialog that opens or closes). */
  resetKey?: unknown;
  /** Saves the values. A rejection is shown in the form. */
  onSave: (data: CreateConnectionPayload | UpdateConnectionPayload) => Promise<void>;
  /** Tests the values as they are, saved or not. */
  onTestNew: (data: TestConnectionPayload) => Promise<ConnectionTestResult>;
  /** The host (a dialog, a page) places the parts. */
  children: (parts: ConnectionFormParts) => ReactNode;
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

/** What the database is for, per type that shows the field. */
const DEFAULT_DATABASE_HINT = 'Optional. The database that opens by default. Every database the login can read is offered either way.';
const DATABASE_HINTS: Partial<Record<DatabaseType, string>> = {
  postgresql: DEFAULT_DATABASE_HINT,
  snowflake: DEFAULT_DATABASE_HINT,
  // No table listing for these types yet, so the hint says what the connection itself does.
  mysql: 'Optional. When empty, the connection opens without a default database.',
  sqlserver: "Optional. When empty, the login's default database is used.",
  databricks: 'Optional. Knecta connects through the HTTP path, not this name.',
};

/** Types that use cloud storage semantics (no port/DB/SSL fields) */
const CLOUD_STORAGE_TYPES: DatabaseType[] = ['s3', 'azure_blob'];

const SETTINGS_RESTRICTED_TEXT =
  'Only an administrator can change where or how this connection signs in. You can change its name and description.';

/** Fields that sit side by side, and under each other on a phone. */
const ROW_SX = { display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 2, '& > *': { minWidth: 0 } } as const;

/** The fields, checks and test of a connection. `ConnectionDialog` (editing) and `NewConnectionPage` render it. */
export function ConnectionForm({ connection, settingsReadOnly = false, resetKey, onSave, onTestNew, children }: ConnectionFormProps) {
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

  // The API leaves the settings out for who may not see them: then only the name and description are shown
  const mode: 'edit' | 'read' | 'hidden' = !connection ? 'edit' : connection.host === undefined ? 'hidden' : settingsReadOnly ? 'read' : 'edit';

  // UI state
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [portManuallySet, setPortManuallySet] = useState(false);
  // The changed settings need the password (or key, or token) again
  const [secretNeeded, setSecretNeeded] = useState(false);
  const secretRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  // After the save: the field is disabled while it runs
  useEffect(() => {
    if (secretNeeded && !isSubmitting) secretRef.current?.focus();
  }, [secretNeeded, isSubmitting]);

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
      setHost(connection.host ?? '');
      setPort(connection.port ?? 5432);
      setDatabaseName(connection.databaseName || '');
      setUsername(connection.username || '');
      setPassword('');
      setUseSsl(connection.useSsl ?? false);

      const stored = optionFieldsOf(connection);
      setHttpPath(stored.httpPath);
      setAccount(stored.account);
      setWarehouse(stored.warehouse);
      setRole(stored.role);
      setSchema(stored.schema);
      setInstanceName(stored.instanceName);
      setEncrypt(stored.encrypt);
      setTrustServerCertificate(stored.trustServerCertificate);
      setRegion(stored.region);
      setBucket(stored.bucket);
      setPathPrefix(stored.pathPrefix);
      setEndpointUrl(stored.endpointUrl);
      setContainerName(stored.containerName);
      setAuthMethod(stored.authMethod);
      // The private key is never sent back from the server
      setSnowflakeAuthMethod(stored.snowflakeAuthMethod);
      setDatabricksAuthMethod(stored.databricksAuthMethod);
      setOauthClientId(stored.oauthClientId);
    } else {
      resetForm();
    }
    setTestResult(null);
    setError(null);
    setSecretNeeded(false);
  }, [connection, resetKey]);

  const optionFields: OptionFields = {
    httpPath,
    account,
    warehouse,
    role,
    schema,
    instanceName,
    encrypt,
    trustServerCertificate,
    region,
    bucket,
    pathPrefix,
    endpointUrl,
    containerName,
    authMethod,
    snowflakeAuthMethod,
    databricksAuthMethod,
    oauthClientId,
  };
  const settings = { dbType, host, port, databaseName, username, useSsl };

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
    if (mode !== 'edit') return null;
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

  // What a test sends
  const testPayload = (): TestConnectionPayload => ({
    ...newSettings(settings, optionFields),
    password:
      dbType === 'snowflake' && snowflakeAuthMethod === 'key_pair'
        ? privateKey
          ? JSON.stringify({ privateKey, ...(passphrase ? { passphrase } : {}) })
          : undefined
        : password || undefined,
  });

  // Handle submit
  const handleSubmit = async () => {
    setError(null);
    setSecretNeeded(false);

    const validationError = validateForm();
    if (validationError) {
      setError(validationError);
      return;
    }

    setIsSubmitting(true);
    // An emptied field clears the stored value on edit (null); on create it is left out.
    const empty = connection ? null : undefined;
    try {
      if (mode !== 'edit') {
        await onSave({ name: name.trim(), description: description.trim() || null });
        return;
      }
      const data: any = {
        name: name.trim(),
        description: description.trim() || empty,
        ...(connection ? editedSettings(connection, settings, optionFields) : newSettings(settings, optionFields)),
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
    } catch (err) {
      if (connection && hasErrorCode(err, CONNECTION_PASSWORD_REQUIRED)) setSecretNeeded(true);
      else if (connection && hasErrorCode(err, CONNECTION_CREATION_RESTRICTED)) setError(SETTINGS_RESTRICTED_TEXT);
      else setError(err instanceof Error ? err.message : 'Failed to save connection');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Handle test connection
  const handleTest = async () => {
    setTestResult(null);
    setIsTesting(true);
    try {
      setTestResult(await onTestNew(testPayload()));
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

  const usesPrivateKey = dbType === 'snowflake' && snowflakeAuthMethod === 'key_pair';
  const secretName = usesPrivateKey ? 'Private Key' : passwordLabel === 'Password' ? 'password' : passwordLabel;
  const secretNeededText = `Enter the ${secretName} again to change where or how Knecta connects.`;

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

  const locked = isSubmitting || mode === 'read';
  const settingFields = (
    <>
      <FormControl required fullWidth>
        <InputLabel>Database Type</InputLabel>
        <Select
          value={dbType}
          onChange={(e) => handleDbTypeChange(e.target.value as DatabaseType)}
          disabled={locked}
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
        <Box sx={ROW_SX}>
          <TextField
            label={hostLabel}
            required
            value={host}
            onChange={(e) => setHost(e.target.value)}
            sx={{ flex: { sm: 1 } }}
            disabled={locked}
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
              sx={{ width: { xs: '100%', sm: 120 } }}
              disabled={locked}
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
          disabled={locked}
        />
      )}

      <Box sx={ROW_SX}>
        {!(dbType === 'databricks' && databricksAuthMethod === 'oauth_m2m') && (
          <TextField
            label={usernameLabel}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="off"
            sx={{ flex: { sm: 1 } }}
            disabled={locked}
          />
        )}
        {mode === 'edit' && !usesPrivateKey && (
          <TextField
            label={passwordLabel}
            type="password"
            value={password}
            // The browser must not fill in the person's own Knecta password
            autoComplete="new-password"
            onChange={(e) => {
              setPassword(e.target.value);
              setSecretNeeded(false);
            }}
            sx={{ flex: { sm: 1 } }}
            disabled={locked}
            error={secretNeeded}
            inputRef={secretRef}
            helperText={secretNeeded ? secretNeededText : connection ? 'Leave blank to keep existing' : undefined}
          />
        )}
      </Box>

      {/* SSL switch — hidden for cloud storage types and Snowflake (always HTTPS) */}
      {!isCloudStorage && dbType !== 'snowflake' && (
        <FormControlLabel
          control={<Switch checked={useSsl} onChange={(e) => setUseSsl(e.target.checked)} disabled={locked} />}
          label="Use SSL"
        />
      )}

      {dbType === 'databricks' && (
        <>
          <FormControl fullWidth disabled={locked}>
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
              disabled={locked}
              helperText="Service principal client ID from your Databricks workspace"
            />
          )}
          <TextField
            label="HTTP Path"
            required
            fullWidth
            value={httpPath}
            onChange={(e) => setHttpPath(e.target.value)}
            disabled={locked}
            helperText="e.g., /sql/1.0/warehouses/abc123"
          />
        </>
      )}

      {dbType === 'snowflake' && (
        <>
          <FormControl fullWidth disabled={locked}>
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
            disabled={locked}
            placeholder="myorg-myaccount"
            helperText="Found in your Snowflake URL: https://<account-identifier>.snowflakecomputing.com"
          />
          <TextField
            label="Database Name"
            fullWidth
            value={databaseName}
            onChange={(e) => setDatabaseName(e.target.value)}
            helperText={DATABASE_HINTS[dbType]}
            disabled={locked}
          />
          <Box sx={ROW_SX}>
            <TextField
              label="Warehouse"
              value={warehouse}
              onChange={(e) => setWarehouse(e.target.value)}
              sx={{ flex: { sm: 1 } }}
              disabled={locked}
            />
            <TextField
              label="Role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              sx={{ flex: { sm: 1 } }}
              disabled={locked}
            />
          </Box>
          <TextField
            label="Schema"
            fullWidth
            value={schema}
            onChange={(e) => setSchema(e.target.value)}
            disabled={locked}
          />
          {mode === 'edit' && snowflakeAuthMethod === 'key_pair' && (
            <>
              <TextField
                label="Private Key (PEM)"
                required={!connection}
                fullWidth
                multiline
                rows={4}
                value={privateKey}
                onChange={(e) => {
                  setPrivateKey(e.target.value);
                  setSecretNeeded(false);
                }}
                disabled={locked}
                error={secretNeeded}
                inputRef={secretRef}
                helperText={secretNeeded ? secretNeededText : connection ? 'Leave blank to keep existing' : 'Paste RSA private key in PEM format'}
                placeholder={'-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'}
              />
              <TextField
                label="Private Key Passphrase"
                type="password"
                fullWidth
                value={passphrase}
                autoComplete="new-password"
                onChange={(e) => setPassphrase(e.target.value)}
                disabled={locked}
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
            disabled={locked}
          />
          <FormControlLabel
            control={
              <Switch checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} disabled={locked} />
            }
            label="Encrypt Connection"
          />
          <FormControlLabel
            control={
              <Switch
                checked={trustServerCertificate}
                onChange={(e) => setTrustServerCertificate(e.target.checked)}
                disabled={locked}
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
          disabled={locked}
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
            disabled={locked}
            helperText="e.g., us-east-1"
          />
          <TextField
            label="Bucket"
            fullWidth
            value={bucket}
            onChange={(e) => setBucket(e.target.value)}
            disabled={locked}
            helperText="Leave blank to list all accessible buckets"
          />
          <TextField
            label="Path Prefix"
            fullWidth
            value={pathPrefix}
            onChange={(e) => setPathPrefix(e.target.value)}
            disabled={locked}
            helperText="Filter to a specific folder path"
          />
          <TextField
            label="Custom Endpoint URL"
            fullWidth
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
            disabled={locked}
            helperText="Optional. For S3-compatible services"
          />
        </>
      )}

      {/* Azure Blob-specific fields */}
      {dbType === 'azure_blob' && (
        <>
          <FormControl fullWidth disabled={locked}>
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
            disabled={locked}
            helperText="Leave blank to list all containers"
          />
          <TextField
            label="Path Prefix"
            fullWidth
            value={pathPrefix}
            onChange={(e) => setPathPrefix(e.target.value)}
            disabled={locked}
            helperText="Filter to a specific folder path"
          />
        </>
      )}
    </>
  );

  const fields = (
    <Box display="flex" flexDirection="column" gap={2}>
      {mode === 'edit' && (
        <Alert severity="info" role="note" data-testid="read-only-role-hint">
          Connect with a read-only role. The AI agents run queries they write themselves through this
          connection; Knecta checks every query is a single read-only statement, and the role makes sure
          nothing else can change your data. {readOnlyHint}
        </Alert>
      )}
      {mode !== 'edit' && (
        <Alert severity="info" role="note">
          {mode === 'read'
            ? SETTINGS_RESTRICTED_TEXT
            : 'You can change the name and description. The settings of this connection are shown to administrators only.'}
        </Alert>
      )}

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

      {mode !== 'hidden' && settingFields}

      {testResult && (
        <Alert severity={testResult.success ? 'success' : 'error'}>
          {testResult.message}
          {testResult.success && ` (${testResult.latencyMs}ms)`}
        </Alert>
      )}
    </Box>
  );

  return (
    <>
      {children({
        fields,
        error: error && <Alert severity="error">{error}</Alert>,
        isSubmitting,
        isTesting,
        canTest: mode === 'edit',
        testDisabled,
        test: () => void handleTest(),
        submit: () => void handleSubmit(),
      })}
    </>
  );
}
