import { NextResponse } from 'next/server';
import { passwordProblem } from '@/lib/auth/password';
import { resetPassword } from '@/lib/auth/passwordReset';
import { attachSession, handleAuthError } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

/** POST { token, password }: sets the new password, signs out everywhere else, and signs in here. */
export async function POST(request: Request) {
  try {
    const { token, password } = await request.json().catch(() => ({}));
    const problem = passwordProblem(password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const result = await resetPassword(token, password);
    if (!result.ok) {
      return NextResponse.json(
        { error: 'This reset link has expired or was already used. Ask for a new one.', expired: true },
        { status: 400 },
      );
    }
    return attachSession(NextResponse.json({ success: true, role: result.user.role }), result.user);
  } catch (error) {
    return handleAuthError(error, 'Password reset error');
  }
}
