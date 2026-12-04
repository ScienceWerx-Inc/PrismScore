import { NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { requestPasswordReset } from '@/lib/auth/passwordReset';

export const dynamic = 'force-dynamic';

/**
 * POST { email }: emails a reset link if the address has an account. The answer
 * is the same either way, and the lookup and send run after the response, so
 * neither the reply nor its timing says whether an account exists.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  waitUntil(requestPasswordReset((body as { email?: unknown }).email, request.url));
  return NextResponse.json({ success: true });
}
