import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { companyAccess, handleAuthError } from '@/lib/auth/server';
import { fulfilCheckout, isOurs, paymentsMode, retrieveCheckoutSession } from '@/lib/payments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/payment/verify?session_id=cs_… — called when Stripe redirects back, so the
 * report unlocks immediately instead of waiting for the webhook. Applies the same
 * idempotent fulfilment, but only for a PrismScore session of the caller's own company.
 */
export async function GET(request: Request) {
  try {
    const { companyId } = await companyAccess(null);
    const sessionId = new URL(request.url).searchParams.get('session_id');

    if (sessionId && /^cs_[A-Za-z0-9_]{1,200}$/.test(sessionId) && paymentsMode() === 'stripe') {
      const session = await retrieveCheckoutSession(sessionId);
      if (isOurs(session) && session.metadata?.company_id === companyId) {
        await fulfilCheckout(session);
      }
    }

    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { planStatus: true } });
    return NextResponse.json({ paid: company?.planStatus === 'PAID' });
  } catch (error) {
    return handleAuthError(error, 'Payment verification error');
  }
}
