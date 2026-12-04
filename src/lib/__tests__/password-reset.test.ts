import { describe, expect, it } from 'vitest';
import {
  issueEmailVerifyToken,
  issuePasswordResetToken,
  issueToken,
  passwordFingerprint,
  PASSWORD_RESET_TTL_MS,
  readEmailVerifyToken,
  readPasswordResetToken,
  readToken,
} from '../auth/token';

const SECRET = 'x'.repeat(40);
const OTHER = 'y'.repeat(40);
const now = 1_800_000_000_000;

describe('password reset tokens', () => {
  const claims = { userId: 'u1', fingerprint: passwordFingerprint('scrypt$a$b', SECRET), expiresAt: now + PASSWORD_RESET_TTL_MS };

  it('round-trip, and expire after 30 minutes', () => {
    const t = issuePasswordResetToken(claims, SECRET);
    expect(readPasswordResetToken(t, SECRET, now)).toEqual(claims);
    expect(readPasswordResetToken(t, SECRET, now + PASSWORD_RESET_TTL_MS + 1)).toBeNull();
    expect(PASSWORD_RESET_TTL_MS).toBe(30 * 60 * 1000);
  });

  it('refuse a wrong secret or a tampered payload', () => {
    const t = issuePasswordResetToken(claims, SECRET);
    expect(readPasswordResetToken(t, OTHER, now)).toBeNull();
    const [payload, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ p: 'password-reset', u: 'admin', f: claims.fingerprint, x: claims.expiresAt })).toString('base64url');
    expect(readPasswordResetToken(`${forged}.${sig}`, SECRET, now)).toBeNull();
    expect(readPasswordResetToken(`${payload}.`, SECRET, now)).toBeNull();
    expect(readPasswordResetToken('', SECRET, now)).toBeNull();
  });

  it('are never a session or a verification link, and vice versa', () => {
    const reset = issuePasswordResetToken(claims, SECRET);
    expect(readToken(reset, SECRET, now)).toBeNull();
    expect(readEmailVerifyToken(reset, SECRET, now)).toBeNull();
    const session = issueToken({ userId: 'u1', sessionVersion: 0, expiresAt: now + 1000 }, SECRET);
    const verify = issueEmailVerifyToken({ userId: 'u1', email: 'a@b.co', expiresAt: now + 1000 }, SECRET);
    expect(readPasswordResetToken(session, SECRET, now)).toBeNull();
    expect(readPasswordResetToken(verify, SECRET, now)).toBeNull();
  });
});

describe('password fingerprint (what makes a link single-use)', () => {
  it('changes when the password hash changes, and is empty without a password', () => {
    const a = passwordFingerprint('scrypt$salt1$key1', SECRET);
    expect(a).toHaveLength(22);
    expect(passwordFingerprint('scrypt$salt1$key1', SECRET)).toBe(a);
    expect(passwordFingerprint('scrypt$salt2$key2', SECRET)).not.toBe(a);
    expect(passwordFingerprint(null, SECRET)).toBe('');
  });

  it('does not leak the hash', () => {
    expect(passwordFingerprint('scrypt$salt1$key1', SECRET)).not.toContain('key1');
  });
});
