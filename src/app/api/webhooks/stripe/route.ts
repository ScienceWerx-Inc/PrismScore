import { handleStripeEvent, verifyStripeSignature } from '@/lib/payments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/webhooks/stripe — records payments even if the buyer closes the tab before
 * the success redirect. Subscribe the endpoint in Stripe to:
 *   checkout.session.completed
 *   checkout.session.async_payment_succeeded
 *   checkout.session.async_payment_failed
 * The Stripe account is shared by every ScienceWerx app, so events for sessions whose
 * metadata.app is not "prismscore" are acknowledged and ignored.
 */
export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: 'Webhook secret not configured.' }, { status: 503 });

  const raw = await request.text();
  if (!verifyStripeSignature(raw, request.headers.get('stripe-signature'), secret)) {
    return Response.json({ error: 'Invalid signature.' }, { status: 400 });
  }

  let event: Parameters<typeof handleStripeEvent>[0];
  try {
    event = JSON.parse(raw);
  } catch {
    return Response.json({ error: 'Invalid payload.' }, { status: 400 });
  }

  try {
    const outcome = await handleStripeEvent(event);
    return Response.json({ received: true, outcome });
  } catch (error) {
    // A 5xx makes Stripe retry, which is safe: fulfilment is idempotent.
    console.error('Failed to record Stripe event:', error);
    return Response.json({ error: 'Failed to record payment.' }, { status: 500 });
  }
}
