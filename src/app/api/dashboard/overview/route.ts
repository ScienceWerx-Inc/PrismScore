import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { companyAccess, handleAuthError } from '@/lib/auth/server';
import { inviteIsUsable } from '@/lib/auth/invites';
import { buildOverview, demoOverview, NO_STORE_HEADERS } from '@/lib/dashboard/overview';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { companyId, isDemo } = await companyAccess(new URL(request.url).searchParams.get('companyId'), {
      allowDemo: true,
      roles: ['ADMIN'],
    });

    // The public demo is a fixed sample, never the demo company's database rows,
    // so no email address, invitation token or real name can reach a visitor.
    if (isDemo) return NextResponse.json(demoOverview(), { headers: NO_STORE_HEADERS });

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: {
        id: true,
        name: true,
        industry: true,
        sizeBand: true,
        country: true,
        minExecutiveThreshold: true,
        users: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            execRoleTitle: true,
            alsoTakesClevel: true,
            concernProfiles: { select: { concernType: true } },
            submissions: { where: { assessmentTypeId: 'CLEVEL' }, select: { status: true } },
          },
        },
        invitations: {
          select: { id: true, name: true, email: true, execRole: true, status: true, token: true, expiresAt: true },
        },
        submissions: {
          where: { assessmentTypeId: 'COMPANY', status: 'COMPLETED' },
          select: { result: { select: { totalScore: true, band: true, perDimensionPercentages: true } } },
        },
      },
    });

    if (!company) {
      return NextResponse.json({ error: 'Company not found' }, { status: 404 });
    }

    const result = company.submissions[0]?.result;
    const { users, invitations, submissions: _s, ...companyFields } = company;

    return NextResponse.json(
      buildOverview({
        company: companyFields,
        users,
        // The raw token stays on the server; the admin gets a link only while the invite is open.
        invitations: invitations.map(({ token, expiresAt, ...inv }) => ({
          ...inv,
          ...(inviteIsUsable({ status: inv.status, expiresAt }) ? { assessmentPath: `/assessment/clevel/${token}` } : {}),
        })),
        companyResult: result
          ? {
              totalScore: result.totalScore,
              band: result.band,
              perDimensionPercentages: JSON.parse(result.perDimensionPercentages),
            }
          : null,
      }),
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return handleAuthError(error, 'Dashboard overview error');
  }
}
