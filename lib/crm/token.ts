import crypto from 'crypto';

/**
 * Verifies passes issued by the Dental School Guide mentorship dashboard (CRM).
 * Same format the CRM signs with: HS256 JWT using CRM_SHARED_SECRET.
 * When CRM_SHARED_SECRET isn't set, the whole CRM connection is switched off.
 */

export type CrmAudience = 'dg-login' | 'dg-context';

export interface CrmClaims {
  aud: CrmAudience;
  sub: string; // CRM user id
  email: string;
  name: string;
  role: 'STUDENT' | 'MENTOR' | 'MENTOR_MANAGER' | 'ADMIN' | string;
  studentId: string | null;
  iat: number;
  exp: number;
}

export function crmSecret(): string | null {
  const secret = process.env.CRM_SHARED_SECRET;
  return secret && secret.length >= 32 ? secret : null;
}

export function crmApiUrl(): string | null {
  const url = process.env.CRM_API_URL;
  return url ? url.replace(/\/+$/, '') : null;
}

export function verifyCrmToken(token: unknown, audience: CrmAudience): CrmClaims | null {
  const secret = crmSecret();
  if (!secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts;
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url'));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
    if (header.alg !== 'HS256') return null;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as CrmClaims;
    if (claims.aud !== audience) return null;
    if (typeof claims.exp !== 'number' || claims.exp < Math.floor(Date.now() / 1000)) return null;
    if (!claims.email || !claims.sub) return null;
    return claims;
  } catch {
    return null;
  }
}
