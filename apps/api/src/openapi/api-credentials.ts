import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension, ApiResponse, ApiSecurity, type OpenAPIObject } from '@nestjs/swagger';
import { DECORATORS } from '@nestjs/swagger/dist/constants';

/** Security scheme names, as the API reference shows them. */
export const PAT_SCHEME = 'personal-access-token';
export const WEB_SESSION_SCHEME = 'web-session';

/** Permissions an operation needs, for tools that read the document. */
export const REQUIRED_PERMISSIONS = 'x-required-permissions';

/** The level an operation needs on the item in its path, for tools that read the document. */
export const REQUIRED_ACCESS = 'x-required-access';

interface RequiredAccess {
  type: 'connection' | 'semantic_model' | 'ontology' | 'ai_model';
  level: 'use' | 'edit' | 'owner';
}

/*
 * These decorators document a route. They guard nothing: JwtAuthGuard,
 * WebSessionOnlyGuard, assertWebSession and AccessGuard decide, and
 * test/openapi/openapi-credentials.spec.ts compares the document with them.
 */

/** The route takes a personal access token or a web session. */
export const ApiSignedIn = () => applyDecorators(ApiSecurity(PAT_SCHEME), ApiSecurity(WEB_SESSION_SCHEME));

/**
 * The route refuses a personal access token. Replaces what `@Auth()` says, so
 * a route that refuses in its handler puts it above `@Auth()`.
 */
export const ApiWebSession = () => SetMetadata(DECORATORS.API_SECURITY, [{ [WEB_SESSION_SCHEME]: [] }]);

/** The permissions of `@Auth({ permissions })`; nothing when there are none. */
export const ApiRequiredPermissions = (permissions: readonly string[] = []) =>
  permissions.length > 0 ? ApiExtension(REQUIRED_PERMISSIONS, [...permissions]) : applyDecorators();

/** The level of `@Auth({ access })`, with the 404 of a route that states none. */
export const ApiRequiredAccess = ({ type, level }: RequiredAccess) =>
  applyDecorators(ApiExtension(REQUIRED_ACCESS, { type, level }), ApiDefaultText(404, 'Not found, or no access to it'));

/** One line for a person. With `use` there is no lower level to be refused with 403. */
const accessLine = ({ type, level }: RequiredAccess): string =>
  `**Required access:** level \`${level}\` on the ${type === 'ai_model' ? 'LLM model' : type.replace('_', ' ')}. Without any access: 404, as for an unknown id.` +
  (level === 'use' ? '' : ' With a lower level: 403 `ACCESS_LEVEL_REQUIRED` (`details.required`, `details.level`).');

/** A general response text that never replaces the route's own text for that status. */
export function ApiDefaultText(status: number, description: string): MethodDecorator & ClassDecorator {
  return (target: object, key?: string | symbol, descriptor?: PropertyDescriptor) => {
    const described = Reflect.getMetadata(DECORATORS.API_RESPONSE, descriptor ? descriptor.value : target);
    if (!described?.[status]) ApiResponse({ status, description })(target, key!, descriptor!);
  };
}

type Operation = NonNullable<OpenAPIObject['paths'][string]['get']>;

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

function* operationsOf(document: OpenAPIObject): Generator<{ where: string; operation: Operation }> {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (operation) yield { where: `${method.toUpperCase()} ${path}`, operation };
    }
  }
}

/** Adds the permissions and the access to each operation's text, and the routes a token cannot call to the introduction. */
export function describeCredentials(document: OpenAPIObject): void {
  const webSessionOnly: string[] = [];
  for (const { where, operation } of operationsOf(document)) {
    const extensions = operation as { [REQUIRED_PERMISSIONS]?: string[]; [REQUIRED_ACCESS]?: RequiredAccess };
    const permissions = extensions[REQUIRED_PERMISSIONS];
    const access = extensions[REQUIRED_ACCESS];
    operation.description =
      [
        operation.description,
        permissions && `**Required permissions:** ${permissions.map((p) => `\`${p}\``).join(', ')}`,
        access && accessLine(access),
      ]
        .filter(Boolean)
        .join('\n\n') || undefined;
    const schemes = (operation.security ?? []).flatMap((requirement) => Object.keys(requirement));
    if (schemes.includes(WEB_SESSION_SCHEME) && !schemes.includes(PAT_SCHEME)) webSessionOnly.push(`- \`${where}\``);
  }
  document.info.description = introduction(webSessionOnly);
}

export const PAT_SCHEME_TEXT =
  'Recommended for scripts, CI and this page. Create a token in Knecta under Settings, Access tokens ' +
  '(`/settings/tokens`) and enter it as it is (`pat_...`), without `Bearer`.';

export const WEB_SESSION_SCHEME_TEXT =
  'The short-lived access token (a JWT) of a signed-in session, as sign-in, `POST /api/auth/refresh` and ' +
  'device sign-in return it. Enter it without `Bearer`. Only the operations that refuse a personal access token need it.';

const introduction = (webSessionOnly: string[]) => `REST API of Knecta. The version is the deployed git commit.

## Call the API with a personal access token

1. Sign in to Knecta and open **Settings, Access tokens** (\`/settings/tokens\`).
2. Create a token with a name and a duration, and copy it. It starts with \`pat_\` and is shown only once.
3. Send it in the \`Authorization\` header of each request:

\`\`\`bash
export KNECTA_URL="https://knecta.example.com"   # the address of your Knecta
export KNECTA_PAT="pat_..."                      # your token

curl -H "Authorization: Bearer $KNECTA_PAT" "$KNECTA_URL/api/auth/me"
\`\`\`

To try operations on this page, choose \`${PAT_SCHEME}\` and enter the token without \`Bearer\`.

A token acts as you, with the permissions your roles give you at that moment. An operation lists the permissions it needs under **Required permissions**; you need all of them. Without them the answer is \`403\`. Some requests need one more permission, depending on what they ask for; the operation's text says which.

### Expiry and revocation

Every token expires after the duration you chose (1 to 999 minutes, days or months). Revoke it at any time on the same page or with \`DELETE /api/pat/{id}\`. An expired, revoked or unknown token, or one of a disabled user, gets \`401\`. Treat a token like a password: keep it in a secret store, and revoke it if it leaks.

### What a token cannot do

- Call the operations below. They manage accounts, passwords, sessions or consent, need \`${WEB_SESSION_SCHEME}\`, and answer \`403\` to a token.
- Connect an AI client over MCP. The MCP endpoint (\`/api/data-agent/mcp\`) accepts only its own OAuth access tokens, never a personal access token.
- Work while you must change your password: every request gets \`403 PASSWORD_CHANGE_REQUIRED\`.

The operations that need \`${WEB_SESSION_SCHEME}\`:

${webSessionOnly.join('\n')}
`;
