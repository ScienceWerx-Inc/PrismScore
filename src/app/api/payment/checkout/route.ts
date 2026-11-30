import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { companyAccess, handleAuthError } from '@/lib/auth/server';
import { appOrigin, createCheckoutSession, fullReportPrice, paymentsMode, simulatePayment } from '@/lib/payments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/payment/checkout { submissionId? } — starts the Full Executive Report purchase.
 * Only the company's own admin can buy it, and the price comes from the server.
 * Returns `{ url }` for the browser to go to: Stripe Checkout, or (mock mode) straight
 * back to the report, already unlocked.
 */
export async function POST(request: Request) {
  try {
    const { companyId, user } = await companyAccess(null, { roles: ['ADMIN'] });

    const mode = paymentsMode();
    if (mode === 'disabled') {
      return NextResponse.json({ error: 'Payments are not available yet.' }, { status: 503 });
    }

    const body = (await request.json().catch(() => ({}))) as { submissionId?: unknown };
    // Come back to the report the purchase started from, if it belongs to this company.
    let returnPath = '/dashboard';
    if (typeof body.submissionId === 'string' && body.submissionId.length <= 100) {
      const submission = await prisma.submission.findFirst({
        where: { id: body.submissionId, companyId },
        select: { id: true },
      });
      if (submission) returnPath = `/report/company/${encodeURIComponent(submission.id)}`;
    }

    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { planStatus: true } });
    if (company?.planStatus === 'PAID') {
      return NextResponse.json({ url: `${returnPath}?checkout=success`, alreadyPaid: true });
    }

    if (mode === 'mock') {
      await simulatePayment(companyId, user!.email);
      return NextResponse.json({ url: `${returnPath}?checkout=success` });
    }

    const origin = appOrigin(request);
    const session = await createCheckoutSession({
      companyId,
      userId: user!.id,
      email: user!.email,
      successUrl: `${origin}${returnPath}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}${returnPath}?checkout=cancelled`,
    });
    if (!session.url) throw new Error(`Stripe session ${session.id} has no url`);

    const price = fullReportPrice();
    await prisma.payment.create({
      data: {
        companyId,
        amount: Math.round(price.amountCents / 100),
        currency: price.currency.toUpperCase(),
        providerReference: session.id,
        status: 'PENDING',
      },
    });
    return NextResponse.json({ url: session.url });
  } catch (error) {
    return handleAuthError(error, 'Payment checkout error');
  }
}
