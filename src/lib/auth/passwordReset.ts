import 'server-only';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/email';
import { hashPassword } from './password';
import { normalizeEmail, sessionSecret } from './server';
import { appBaseUrl } from './verifyEmail';
import { issuePasswordResetToken, passwordFingerprint, PASSWORD_RESET_TTL_MS, readPasswordResetToken } from './token';

/**
 * "Forgot password": a one-time link, emailed to the account's address, that
 * sets a new password and signs out every other session.
 *
 * The request never says whether an account exists (same answer, and the send
 * runs after the response), and is capped per account per hour.
 */

export const RESET_SENDS_PER_HOUR = 3;

/** Sends a reset link if `rawEmail` is an account. Never throws, never reveals the outcome. */
export async function requestPasswordReset(rawEmail: unknown, requestUrl?: string): Promise<void> {
  try {
    const email = normalizeEmail(rawEmail);
    if (!email) return;
    // The global omit hides passwordHash; opting back in is `omit: false`, not `select`.
    const user = await prisma.user.findUnique({ where: { email }, omit: { passwordHash: false } });
    if (!user) return;

    const since = new Date(Date.now() - 60 * 60 * 1000);
    const recent = await prisma.passwordResetSend.count({ where: { userId: user.id, createdAt: { gte: since } } });
    if (recent >= RESET_SENDS_PER_HOUR) return;
    // Recorded before sending, so a failing mail API can't be hammered either.
    await prisma.passwordResetSend.create({ data: { userId: user.id } });

    const secret = sessionSecret();
    const token = issuePasswordResetToken(
      { userId: user.id, fingerprint: passwordFingerprint(user.passwordHash, secret), expiresAt: Date.now() + PASSWORD_RESET_TTL_MS },
      secret,
    );
    const link = `${appBaseUrl(requestUrl)}/reset-password?token=${encodeURIComponent(token)}`;
    const text = [
      `Hi ${user.name},`,
      '',
      'Someone asked to reset the password of your PrismScore account. To choose a new one, open:',
      '',
      link,
      '',
      'The link works once, for 30 minutes. If you did not ask for this, ignore this email: your password stays the same.',
      '',
      '— PrismScore by ScienceWerx',
    ].join('\n');

    const outcome = await sendEmail(user.email, 'Reset your PrismScore password', text);
    if (outcome !== 'sent' && process.env.NODE_ENV !== 'production') {
      // Local testing without MoreWerx: the link is printed here and nowhere else.
      console.info(`[email] dev only, password reset link: ${link}`);
    }
    await prisma.auditLog
      .create({ data: { actor: user.email, action: 'PASSWORD_RESET_REQUESTED', entity: `User:${user.id}` } })
      .catch(() => {});
  } catch (error) {
    console.error('[auth] password reset request failed:', (error as Error).name);
  }
}

export type ResetResult =
  | { ok: true; user: { id: string; sessionVersion: number; role: string } }
  | { ok: false; reason: 'invalid' };

/**
 * Sets a new password from a reset link. The link stops working the moment the
 * password changes, and every existing session is signed out. Opening a link
 * sent to the address also proves the address, so it is marked verified.
 */
export async function resetPassword(token: unknown, newPassword: string): Promise<ResetResult> {
  const secret = sessionSecret();
  const claims = readPasswordResetToken(typeof token === 'string' ? token : null, secret);
  if (!claims) return { ok: false, reason: 'invalid' };

  const user = await prisma.user.findUnique({
    where: { id: claims.userId },
    omit: { passwordHash: false, sessionVersion: false },
  });
  if (!user || passwordFingerprint(user.passwordHash, secret) !== claims.fingerprint) return { ok: false, reason: 'invalid' };

  const passwordHash = await hashPassword(newPassword);
  // Conditional on the hash being unchanged, so two tabs can't both use one link.
  const updated = await prisma.user.updateMany({
    where: { id: user.id, passwordHash: user.passwordHash },
    data: {
      passwordHash,
      sessionVersion: { increment: 1 },
      emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      lastSignInAt: new Date(),
    },
  });
  if (updated.count === 0) return { ok: false, reason: 'invalid' };

  await prisma.auditLog.create({ data: { actor: user.email, action: 'PASSWORD_RESET', entity: `User:${user.id}` } }).catch(() => {});
  return { ok: true, user: { id: user.id, sessionVersion: user.sessionVersion + 1, role: user.role } };
}
