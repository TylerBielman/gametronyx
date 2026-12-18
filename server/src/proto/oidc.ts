// Who is uploading a build? A GitHub Actions run in one of Tyler's repos proves itself with a short-lived OIDC token
// (DESIGN §18.3). Nothing secret is stored here or in the game's repo: the token is signed by GitHub, names its repo,
// and is only good for this audience for a few minutes.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';

export interface Uploader {
  repo: string;
  repo_id: string;
  sha: string | null;
  ref: string | null;
}

export type Verify = (token: string) => Promise<{ ok: true; uploader: Uploader } | { ok: false; detail: string }>;

export function githubVerifier({ audience, ownerId, keys }: { audience: string; ownerId: string; keys?: JWTVerifyGetKey }): Verify {
  const jwks = keys ?? createRemoteJWKSet(new URL(`${GITHUB_ISSUER}/.well-known/jwks`));
  return async (token) => {
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer: GITHUB_ISSUER, audience, algorithms: ['RS256'] });
      const claims = payload as Record<string, unknown>;
      if (String(claims.repository_owner_id ?? '') !== ownerId)
        return { ok: false, detail: 'Only repositories owned by Gametronyx’s owner can upload prototypes.' };
      if (typeof claims.repository !== 'string' || claims.repository_id === undefined)
        return { ok: false, detail: 'The token doesn’t name its repository.' };
      return {
        ok: true,
        uploader: {
          repo: claims.repository,
          repo_id: String(claims.repository_id),
          sha: typeof claims.sha === 'string' ? claims.sha : null,
          ref: typeof claims.ref === 'string' ? claims.ref : null,
        },
      };
    } catch {
      return { ok: false, detail: `Not a valid GitHub Actions token for ${audience}.` };
    }
  };
}
