import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The public demo must never expose personal data: no email addresses, no
 * invitation tokens or links, no certificate codes. Prisma and cookies are faked;
 * the fake database deliberately holds real-looking emails and tokens so any
 * leak shows up in the response body.
 */

const { db, cookieJar } = vi.hoisted(() => ({
  db: {
    user: { findUnique: vi.fn() },
    company: { findUnique: vi.fn() },
    submission: { findUnique: vi.fn() },
    lessonProgress: { groupBy: vi.fn() },
  },
  cookieJar: { value: undefined as string | undefined },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('next/headers', () => ({
  cookies: () => ({ get: () => (cookieJar.value ? { value: cookieJar.value } : undefined) }),
}));

import { GET as overview } from '@/app/api/dashboard/overview/route';
import { GET as curriculum } from '@/app/api/curriculum/generate/route';
import { GET as threeSixty } from '@/app/api/three-sixty/route';
import { GET as report } from '@/app/api/report/company/[submissionId]/route';
import { issueToken } from '../auth/token';
import { sessionSecret } from '../auth/server';
import { DEMO_COMPANY_ID, DEMO_SUBMISSION_ID } from '../product';

const FOREIGN = 'company-acme';
const LEAKY_TOKEN = 'live-invite-token-0123456789abcdef';

const leakyCompany = {
  id: FOREIGN,
  name: 'Acme',
  industry: 'Retail',
  sizeBand: '11-50 employees',
  country: 'US',
  minExecutiveThreshold: 3,
  users: [
    {
      id: 'u-admin',
      name: 'Real Admin',
      email: 'admin@acme.test',
      role: 'ADMIN',
      execRoleTitle: 'CEO',
      alsoTakesClevel: false,
      concernProfiles: [],
      submissions: [],
    },
    {
      id: 'u-cto',
      name: 'Real CTO',
      email: 'cto@acme.test',
      role: 'EXECUTIVE',
      execRoleTitle: 'CTO',
      alsoTakesClevel: false,
      concernProfiles: [{ concernType: 'DATA_SECURITY' }],
      submissions: [{ status: 'COMPLETED' }],
    },
  ],
  invitations: [
    { id: 'inv-open', name: 'Open', email: 'open@acme.test', execRole: 'CFO', status: 'SENT', token: LEAKY_TOKEN, expiresAt: null },
    { id: 'inv-done', name: 'Done', email: 'done@acme.test', execRole: 'COO', status: 'ACCEPTED', token: 'used-token-0123456789abcdef', expiresAt: null },
  ],
  submissions: [{ result: { totalScore: 300, band: 'Established', perDimensionPercentages: '{"STRATEGY":60}' } }],
};

function req(path: string) {
  return new Request(`https://prismscore.test${path}`);
}

function keysDeep(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => keysDeep(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      keysDeep(v, out);
    }
  }
  return out;
}

async function expectNoPersonalData(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toContain('no-store');
  const body = await res.json();
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/@/);
  expect(text).not.toContain(LEAKY_TOKEN);
  expect(text).not.toMatch(/\/assessment\/clevel\//);
  const keys = keysDeep(body);
  expect(keys.filter((k) => /token|email|assessmentPath|certificateCode/i.test(k) && k !== 'certificateCode')).toEqual([]);
  expect(text).not.toMatch(/"certificateCode":"/);
  return body;
}

function signInAs(user: { id: string; role: string; companyId: string }) {
  db.user.findUnique.mockResolvedValue({
    ...user,
    name: 'Signed In',
    email: 'signed-in@acme.test',
    passwordHash: 'scrypt$x$y',
    sessionVersion: 0,
  });
  cookieJar.value = issueToken({ userId: user.id, sessionVersion: 0, expiresAt: Date.now() + 60_000 }, sessionSecret());
}

beforeEach(() => {
  vi.clearAllMocks();
  cookieJar.value = undefined;
  db.company.findUnique.mockResolvedValue(leakyCompany);
  db.lessonProgress.groupBy.mockResolvedValue([]);
});

describe('dashboard overview, signed out', () => {
  it.each(['', `?companyId=${DEMO_COMPANY_ID}`])('serves the fixed sample with no emails or tokens (%s)', async (query) => {
    const body = await expectNoPersonalData(await overview(req(`/api/dashboard/overview${query}`)));
    expect(db.company.findUnique).not.toHaveBeenCalled();
    expect(body.company.id).toBe(DEMO_COMPANY_ID);
    expect(body.company.users.length).toBeGreaterThan(0);
    expect(body.company.users.every((u: { name: string }) => u.name.startsWith('Sample '))).toBe(true);
    expect(body.invitations.every((i: { name: string }) => i.name.startsWith('Sample '))).toBe(true);
    // Shape the dashboard page relies on.
    expect(body.heatmapsUnlocked).toBe(true);
    expect(body.heatmapMatrix).toHaveLength(3);
    expect(body.executiveGaps).toHaveLength(3);
    expect(body.companyResult.band).toBeTruthy();
  });

  it('refuses another company with 401', async () => {
    const res = await overview(req(`/api/dashboard/overview?companyId=${FOREIGN}`));
    expect(res.status).toBe(401);
    expect(db.company.findUnique).not.toHaveBeenCalled();
  });
});

describe('dashboard overview, signed-in admin', () => {
  beforeEach(() => signInAs({ id: 'u-admin', role: 'ADMIN', companyId: FOREIGN }));

  it('never sends raw invitation tokens; open invitations carry a link', async () => {
    const res = await overview(req('/api/dashboard/overview'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.json();
    expect(keysDeep(body).filter((k) => /token/i.test(k))).toEqual([]);
    const byId = Object.fromEntries(body.invitations.map((i: { id: string }) => [i.id, i]));
    expect(byId['inv-open'].assessmentPath).toBe(`/assessment/clevel/${LEAKY_TOKEN}`);
    expect(byId['inv-done'].assessmentPath).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('used-token');
    // The admin still sees their own team's emails.
    expect(byId['inv-open'].email).toBe('open@acme.test');
  });

  it('gets the fixed sample when opening the demo company', async () => {
    await expectNoPersonalData(await overview(req(`/api/dashboard/overview?companyId=${DEMO_COMPANY_ID}`)));
    expect(db.company.findUnique).not.toHaveBeenCalled();
  });
});

describe('other demo-enabled routes, signed out', () => {
  it('curriculum: fixed sample, no codes or emails; another company is 401', async () => {
    const body = await expectNoPersonalData(await curriculum(req('/api/curriculum/generate')));
    expect(db.company.findUnique).not.toHaveBeenCalled();
    expect(body.learners.every((l: { name: string }) => l.name.startsWith('Sample '))).toBe(true);
    expect((await curriculum(req(`/api/curriculum/generate?companyId=${FOREIGN}`))).status).toBe(401);
  });

  it('360 overview: aggregates only; another company is 401', async () => {
    db.company.findUnique.mockResolvedValue({ ...leakyCompany, users: [], invitations: [{ id: 'i' }], submissions: [] });
    await expectNoPersonalData(await threeSixty(req('/api/three-sixty')));
    expect((await threeSixty(req(`/api/three-sixty?companyId=${FOREIGN}`))).status).toBe(401);
  });

  it('report: only the published sample, without the submitter', async () => {
    db.submission.findUnique.mockImplementation(async ({ where, select }: { where: { id: string }; select?: unknown }) => {
      if (select) return { companyId: where.id === 'foreign-sub' ? FOREIGN : DEMO_COMPANY_ID, assessmentTypeId: 'COMPANY' };
      return {
        id: where.id,
        userId: 'demo-user-elena',
        companyId: DEMO_COMPANY_ID,
        status: 'COMPLETED',
        company: { id: DEMO_COMPANY_ID, name: 'Vanguard Systems, Inc.', planStatus: 'PAID' },
        user: { name: 'Elena Vance', execRoleTitle: 'CEO' },
        result: { totalScore: 328.3, band: 'Established', perDimensionPercentages: '{"STRATEGY":80}', priorityActions: '[]' },
        responses: [],
      };
    });
    const params = (submissionId: string) => ({ params: { submissionId } });

    const body = await expectNoPersonalData(await report(req('/api/report'), params(DEMO_SUBMISSION_ID)));
    expect(body.submission.userId).toBeUndefined();
    expect(body.submission.user.name).toBe('Sample Administrator');

    expect((await report(req('/api/report'), params('other-demo-sub'))).status).toBe(404);
    expect((await report(req('/api/report'), params('foreign-sub'))).status).toBe(401);
  });
});
