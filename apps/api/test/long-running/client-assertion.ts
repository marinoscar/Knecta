/**
 * A `private_key_jwt` client of the OAuth server: its row, a signed proof of it,
 * and the token request that uses the proof once.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { ApiProcess } from './harness';

export const CLIENT_ID = 'https://app.example.com/oauth/client.json';

/** Creates the client anew. `APP_URL` of the processes must be `http://localhost:3000`. */
export async function createAssertionClient(db: PrismaClient) {
  const keys = await generateKeyPair('RS256');
  await db.oAuthClient.deleteMany({ where: { clientId: CLIENT_ID } });
  await db.oAuthClient.create({
    data: {
      clientId: CLIENT_ID,
      name: 'Proof test client',
      redirectUris: ['https://app.example.com/callback'],
      type: 'confidential',
      source: 'metadata_document',
      metadataExpiresAt: new Date(Date.now() + 60 * 60_000),
      metadata: {
        token_endpoint_auth_method: 'private_key_jwt',
        jwks: { keys: [{ ...(await exportJWK(keys.publicKey)), alg: 'RS256' }] },
      } as object,
    },
  });

  return {
    assertion: (jti: string = randomUUID()): Promise<string> =>
      new SignJWT({ jti })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(CLIENT_ID)
        .setSubject(CLIENT_ID)
        .setAudience('http://localhost:3000/api/oauth/token')
        .setIssuedAt()
        .setExpirationTime('2m')
        .sign(keys.privateKey),
    /** A refresh with a token that does not exist: `invalid_grant` once the client is authenticated. */
    useAssertion: (api: ApiProcess, proof: string) =>
      api.request({
        method: 'POST',
        url: '/oauth/token',
        body: {
          grant_type: 'refresh_token',
          refresh_token: 'none-such',
          client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
          client_assertion: proof,
        },
      }),
  };
}
