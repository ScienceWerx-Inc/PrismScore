import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Stripe payments: signature checks, idempotent fulfilment, foreign-app events. Prisma is faked. */

const db = vi.hoisted(() => {
  const d = {
    payment: { findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    company: { findUnique: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  };
  d.$transaction.mockImplementation(async (fn: (tx: typeof d) => unknown) => fn(d));
  return d;
});
vi.mock('@/lib/db', () => ({ prisma: db }));

import {
  fulfilCheckout,
  fullReportPrice,
  handleStripeEvent,
  paymentsMode,
  verifyStripeSignature,
  type StripeCheckoutSession,
} from '../payments';

const SECRET = 'whsec_test_secret';
const NOW = 1_800_000_000;

function sign(body: string, t = NOW, secret = SECRET) {
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

function session(over: Partial<StripeCheckoutSession> = {}): StripeCheckoutSession {
  return {
    id: 'cs_test_1',
    url: null,
    payment_status: 'paid',
    amount_total: 14900,
    currency: 'usd',
    customer_email: 'owner@nile.example',
    metadata: { app: 'prismscore', company_id: 'c1', user_id: 'u1' },
    ...over,
  };
}

/** In-memory Payment table so idempotency is exercised against real state. */
let payments: Array<{ id: string; companyId: string; amount: number; currency: string; providerReference: string; status: string }>;

beforeEach(() => {
  vi.clearAllMocks();
  payments = [{ id: 'p1', companyId: 'c1', amount: 149, currency: 'USD', providerReference: 'cs_test_1', status: 'PENDING' }];
  db.payment.findFirst.mockImplementation(async ({ where }: { where: { providerReference: string } }) =>
    payments.find((p) => p.providerReference === where.providerReference) ?? null,
  );
  db.payment.create.mockImplementation(async ({ data }: { data: (typeof payments)[number] }) => {
    const row = { ...data, id: `p${payments.length + 1}` };
    payments.push(row);
    return row;
  });
  db.payment.updateMany.mockImplementation(
    async ({ where, data }: { where: { id?: string; providerReference?: string; status: string | { not: string } }; data: { status: string } }) => {
      const rows = payments.filter(
        (p) =>
          (where.id === undefined || p.id === where.id) &&
          (where.providerReference === undefined || p.providerReference === where.providerReference) &&
          (typeof where.status === 'string' ? p.status === where.status : p.status !== where.status.not),
      );
      rows.forEach((p) => (p.status = data.status));
      return { count: rows.length };
    },
  );
  db.company.findUnique.mockResolvedValue({ id: 'c1' });
  delete process.env.FULL_REPORT_PRICE_CENTS;
  delete process.env.PAYMENTS_CURRENCY;
});

describe('verifyStripeSignature', () => {
  const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });

  it('accepts a correct signature within tolerance', () => {
    expect(verifyStripeSignature(body, sign(body), SECRET, NOW)).toBe(true);
    expect(verifyStripeSignature(body, sign(body), SECRET, NOW + 299)).toBe(true);
  });

  it('accepts when one of several v1 signatures matches (secret rotation)', () => {
    const good = sign(body).split(',')[1];
    expect(verifyStripeSignature(body, `t=${NOW},v1=${'0'.repeat(64)},${good}`, SECRET, NOW)).toBe(true);
  });

  it('rejects a tampered body, wrong secret, stale or missing timestamp, and junk', () => {
    expect(verifyStripeSignature(body + ' ', sign(body), SECRET, NOW)).toBe(false);
    expect(verifyStripeSignature(body, sign(body, NOW, 'whsec_other'), SECRET, NOW)).toBe(false);
    expect(verifyStripeSignature(body, sign(body, NOW - 301), SECRET, NOW)).toBe(false);
    expect(verifyStripeSignature(body, sign(body).replace(/^t=\d+,/, ''), SECRET, NOW)).toBe(false);
    expect(verifyStripeSignature(body, null, SECRET, NOW)).toBe(false);
    expect(verifyStripeSignature(body, 't=abc,v1=zz', SECRET, NOW)).toBe(false);
    expect(verifyStripeSignature(body, `t=${NOW},v0=${sign(body).split('v1=')[1]}`, SECRET, NOW)).toBe(false);
    expect(verifyStripeSignature(body, sign(body), '', NOW)).toBe(false);
  });
});

describe('fulfilCheckout', () => {
  it('marks the payment COMPLETED, the company PAID and logs once, however often it is called', async () => {
    expect(await fulfilCheckout(session())).toBe(true);
    expect(await fulfilCheckout(session())).toBe(false);
    expect(await handleStripeEvent({ type: 'checkout.session.completed', data: { object: session() } })).toBe('ignored');

    expect(payments[0].status).toBe('COMPLETED');
    expect(db.company.update).toHaveBeenCalledTimes(1);
    expect(db.company.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { planStatus: 'PAID', paymentStatus: 'PAID' } });
    expect(db.auditLog.create).toHaveBeenCalledTimes(1);
    expect(db.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'PAYMENT_RECEIVED',
      entity: 'Company:c1',
      actor: 'owner@nile.example',
    });
  });

  it('does nothing for an unpaid session', async () => {
    expect(await fulfilCheckout(session({ payment_status: 'unpaid' }))).toBe(false);
    expect(payments[0].status).toBe('PENDING');
    expect(db.company.update).not.toHaveBeenCalled();
  });

  it('rebuilds a missing payment row from the session metadata', async () => {
    payments = [];
    expect(await fulfilCheckout(session({ id: 'cs_test_2' }))).toBe(true);
    expect(payments).toEqual([
      expect.objectContaining({ companyId: 'c1', providerReference: 'cs_test_2', status: 'COMPLETED', amount: 149, currency: 'USD' }),
    ]);
  });

  it('async_payment_succeeded fulfils; async_payment_failed marks FAILED but never downgrades', async () => {
    expect(await handleStripeEvent({ type: 'checkout.session.async_payment_failed', data: { object: session({ payment_status: 'unpaid' }) } })).toBe('failed');
    expect(payments[0].status).toBe('FAILED');

    payments[0].status = 'PENDING';
    expect(await handleStripeEvent({ type: 'checkout.session.async_payment_succeeded', data: { object: session() } })).toBe('fulfilled');
    expect(await handleStripeEvent({ type: 'checkout.session.async_payment_failed', data: { object: session() } })).toBe('ignored');
    expect(payments[0].status).toBe('COMPLETED');
  });
});

describe('handleStripeEvent: shared Stripe account', () => {
  it("ignores another ScienceWerx app's events without touching the database", async () => {
    const foreign = session({ metadata: { app: 'istartup', company_id: 'c1', user_id: 'u1' } });
    for (const type of ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed']) {
      expect(await handleStripeEvent({ type, data: { object: foreign } })).toBe('ignored');
    }
    expect(await handleStripeEvent({ type: 'checkout.session.completed', data: { object: session({ metadata: null }) } })).toBe('ignored');
    expect(await fulfilCheckout(foreign)).toBe(false);
    expect(db.payment.findFirst).not.toHaveBeenCalled();
    expect(db.payment.updateMany).not.toHaveBeenCalled();
    expect(db.company.update).not.toHaveBeenCalled();
    expect(payments[0].status).toBe('PENDING');
  });

  it('ignores unknown event types', async () => {
    expect(await handleStripeEvent({ type: 'customer.created', data: { object: session() } })).toBe('ignored');
    expect(db.payment.updateMany).not.toHaveBeenCalled();
  });
});

describe('config', () => {
  it('price comes from env with product.ts fallback', () => {
    expect(fullReportPrice()).toMatchObject({ amountCents: 14900, currency: 'usd' });
    process.env.FULL_REPORT_PRICE_CENTS = '19900';
    process.env.PAYMENTS_CURRENCY = 'EUR';
    expect(fullReportPrice()).toMatchObject({ amountCents: 19900, currency: 'eur' });
    process.env.FULL_REPORT_PRICE_CENTS = 'nope';
    expect(fullReportPrice().amountCents).toBe(14900);
  });

  it('mode: stripe with a key, mock outside production, disabled in production without a key', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x');
    expect(paymentsMode()).toBe('stripe');
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    vi.stubEnv('NODE_ENV', 'test');
    expect(paymentsMode()).toBe('mock');
    vi.stubEnv('NODE_ENV', 'production');
    expect(paymentsMode()).toBe('disabled');
    vi.unstubAllEnvs();
  });
});
