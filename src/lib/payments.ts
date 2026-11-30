import { createHmac, timingSafeEqual } from 'node:crypto';

import { prisma } from '@/lib/db';
import { ASSESSMENT } from '@/lib/product';

/**
 * Paying for the Full Executive Report.
 *
 * Provider: Stripe Checkout over its REST API (no SDK) when `STRIPE_SECRET_KEY` is set.
 * Without it, non-production builds complete the purchase instantly (mock) so the flow
 * can be exercised end to end; production without a key has payments disabled.
 *
 * All ScienceWerx apps share one Stripe account, and Stripe sends every event to every
 * endpoint subscribed to its type. Sessions created here carry `metadata.app = prismscore`;
 * anything else is someone else's and is ignored.
 */

export const PAYMENTS_APP = 'prismscore';

export type PaymentsMode = 'stripe' | 'mock' | 'disabled';

export function paymentsMode(): PaymentsMode {
  if (process.env.STRIPE_SECRET_KEY) return 'stripe';
  if (process.env.NODE_ENV !== 'production') return 'mock';
  return 'disabled';
}

export interface Price {
  name: string;
  description: string;
  amountCents: number;
  currency: string;
}

/** The price is always decided here, on the server. */
export function fullReportPrice(): Price {
  const n = Number.parseInt(process.env.FULL_REPORT_PRICE_CENTS ?? '', 10);
  return {
    name: 'PrismScore — Full Executive Report',
    description: 'One-time company license: full executive report, C-level alignment views and PDF export.',
    amountCents: Number.isFinite(n) && n > 0 ? n : ASSESSMENT.fullReportPrice * 100,
    currency: (process.env.PAYMENTS_CURRENCY || 'usd').toLowerCase(),
  };
}

/** Public base URL for Stripe redirects: APP_URL, else the request's origin. */
export function appOrigin(request: Request): string {
  return process.env.APP_URL?.replace(/\/$/, '') || new URL(request.url).origin;
}

/* ─────────────────────────────── Stripe ─────────────────────────────── */

export interface StripeCheckoutSession {
  id: string;
  url: string | null;
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  amount_total?: number | null;
  currency?: string | null;
  client_reference_id?: string | null;
  customer_email?: string | null;
  metadata: Record<string, string> | null;
}

async function stripe<T>(path: string, init?: { body: URLSearchParams }): Promise<T> {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: init ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      ...(init ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: init?.body,
    cache: 'no-store',
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Stripe ${path} failed: ${data?.error?.message ?? res.status}`);
  return data as T;
}

export function createCheckoutSession(o: {
  companyId: string;
  userId: string;
  email: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<StripeCheckoutSession> {
  const price = fullReportPrice();
  const body = new URLSearchParams({
    mode: 'payment',
    customer_email: o.email,
    client_reference_id: o.companyId,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': price.currency,
    'line_items[0][price_data][unit_amount]': String(price.amountCents),
    'line_items[0][price_data][product_data][name]': price.name,
    'line_items[0][price_data][product_data][description]': price.description,
    'metadata[app]': PAYMENTS_APP,
    'metadata[company_id]': o.companyId,
    'metadata[user_id]': o.userId,
    'metadata[product]': 'full_report',
    'payment_intent_data[metadata][app]': PAYMENTS_APP,
    'payment_intent_data[metadata][company_id]': o.companyId,
    success_url: o.successUrl,
    cancel_url: o.cancelUrl,
  });
  return stripe<StripeCheckoutSession>('checkout/sessions', { body });
}

export function retrieveCheckoutSession(id: string): Promise<StripeCheckoutSession> {
  return stripe<StripeCheckoutSession>(`checkout/sessions/${encodeURIComponent(id)}`);
}

/** Verifies a `Stripe-Signature` header against the raw body (5-minute tolerance). */
export function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowSeconds = Date.now() / 1000,
): boolean {
  if (!header || !secret) return false;
  const pairs = header.split(',').map((kv) => {
    const i = kv.indexOf('=');
    return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()] as const;
  });
  const t = pairs.find(([k]) => k === 't')?.[1];
  if (!t || !/^\d+$/.test(t) || Math.abs(nowSeconds - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  return pairs
    .filter(([k, v]) => k === 'v1' && /^[0-9a-f]+$/i.test(v))
    .some(([, v]) => {
      const sig = Buffer.from(v, 'hex');
      return sig.length === expected.length && timingSafeEqual(sig, expected);
    });
}

/** Whether a session was created by this app (all ScienceWerx apps share one Stripe account). */
export function isOurs(session: Pick<StripeCheckoutSession, 'metadata'>): boolean {
  return session.metadata?.app === PAYMENTS_APP;
}

/* ───────────────────────────── Fulfilment ───────────────────────────── */

/**
 * Marks the Payment for a paid Checkout Session COMPLETED and the company PAID.
 * Idempotent: the webhook (possibly delivered more than once) and the return-page
 * verify both call it, and only the call that flips the row writes the audit log.
 * Returns true when this call did the fulfilment.
 */
export async function fulfilCheckout(session: StripeCheckoutSession): Promise<boolean> {
  if (!isOurs(session) || session.payment_status !== 'paid') return false;

  return prisma.$transaction(async (tx) => {
    let payment = await tx.payment.findFirst({ where: { providerReference: session.id } });
    if (!payment) {
      // Checkout started but the PENDING row was never written; rebuild it from the
      // (signed or server-retrieved) session.
      const companyId = session.metadata?.company_id;
      if (!companyId) return false;
      const company = await tx.company.findUnique({ where: { id: companyId }, select: { id: true } });
      if (!company) return false;
      payment = await tx.payment.create({
        data: {
          companyId,
          amount: Math.round((session.amount_total ?? fullReportPrice().amountCents) / 100),
          currency: (session.currency ?? fullReportPrice().currency).toUpperCase(),
          providerReference: session.id,
          status: 'PENDING',
        },
      });
    }

    // The status guard makes concurrent callers race safely: only one flips the row.
    const flipped = await tx.payment.updateMany({
      where: { id: payment.id, status: { not: 'COMPLETED' } },
      data: { status: 'COMPLETED' },
    });
    if (flipped.count === 0) return false;

    await tx.company.update({
      where: { id: payment.companyId },
      data: { planStatus: 'PAID', paymentStatus: 'PAID' },
    });
    await tx.auditLog.create({
      data: {
        actor: session.customer_email || (session.metadata?.user_id ? `user:${session.metadata.user_id}` : 'stripe'),
        action: 'PAYMENT_RECEIVED',
        entity: `Company:${payment.companyId}`,
        details: `Unlocked Full Executive Report for ${payment.amount} ${payment.currency} (Stripe ${session.id})`,
      },
    });
    return true;
  });
}

/** Marks a still-pending Payment FAILED (async payment failed). Never downgrades a COMPLETED one. */
export async function failCheckout(session: Pick<StripeCheckoutSession, 'id' | 'metadata'>): Promise<boolean> {
  if (!isOurs(session)) return false;
  const res = await prisma.payment.updateMany({
    where: { providerReference: session.id, status: 'PENDING' },
    data: { status: 'FAILED' },
  });
  return res.count > 0;
}

export type WebhookOutcome = 'fulfilled' | 'failed' | 'ignored';

/** Applies one verified Stripe event. Unknown or foreign events are ignored. */
export async function handleStripeEvent(event: {
  type: string;
  data: { object: StripeCheckoutSession };
}): Promise<WebhookOutcome> {
  const session = event.data?.object;
  if (!session || !isOurs(session)) return 'ignored';
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      return (await fulfilCheckout(session)) ? 'fulfilled' : 'ignored';
    case 'checkout.session.async_payment_failed':
      return (await failCheckout(session)) ? 'failed' : 'ignored';
    default:
      return 'ignored';
  }
}

/** Mock mode only: the old simulated purchase, completed instantly. */
export async function simulatePayment(companyId: string, actor: string): Promise<void> {
  const price = fullReportPrice();
  const amount = Math.round(price.amountCents / 100);
  await prisma.$transaction(async (tx) => {
    await tx.payment.create({
      data: {
        companyId,
        amount,
        currency: price.currency.toUpperCase(),
        providerReference: `sim_${Date.now()}`,
        status: 'COMPLETED',
      },
    });
    await tx.company.update({ where: { id: companyId }, data: { planStatus: 'PAID', paymentStatus: 'PAID' } });
    await tx.auditLog.create({
      data: {
        actor,
        action: 'PAYMENT_RECEIVED',
        entity: `Company:${companyId}`,
        details: `Unlocked Full Executive Report for ${amount} ${price.currency.toUpperCase()} (simulated)`,
      },
    });
  });
}
