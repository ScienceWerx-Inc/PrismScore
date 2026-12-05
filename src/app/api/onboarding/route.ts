import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { inviteExpiry, newInviteToken } from '@/lib/auth/invites';
import { hashPassword, passwordProblem } from '@/lib/auth/password';
import { attachSession, handleAuthError, normalizeEmail } from '@/lib/auth/server';
import { sendVerificationEmailQuietly } from '@/lib/auth/verifyEmail';
import { sendExecutiveInvite } from '@/lib/auth/inviteEmail';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const {
      companyName,
      industry,
      sizeBand,
      country,
      adminEmail,
      adminRole,
      alsoTakesClevel,
      executives = [],
      password,
    } = body;

    if (!companyName || !adminEmail) {
      return NextResponse.json(
        { error: 'Company name and work email are required.' },
        { status: 400 }
      );
    }

    // Name is optional at sign-up; fall back to the email's local part
    const adminName: string =
      (typeof body.adminName === 'string' && body.adminName.trim()) || String(adminEmail).split('@')[0];

    // Email validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(adminEmail)) {
      return NextResponse.json(
        { error: 'Invalid admin email address.' },
        { status: 400 }
      );
    }

    const pwProblem = passwordProblem(password);
    if (pwProblem) {
      return NextResponse.json({ error: pwProblem }, { status: 400 });
    }

    const normalizedAdmin = normalizeEmail(adminEmail)!;
    const existing = await prisma.user.findUnique({ where: { email: normalizedAdmin } });
    if (existing) {
      return NextResponse.json(
        { error: 'An account with this email already exists. Please sign in instead.', signIn: true },
        { status: 409 }
      );
    }
    if (!Array.isArray(executives) || executives.length > 25) {
      return NextResponse.json({ error: 'Invite at most 25 executives at a time.' }, { status: 400 });
    }

    // Check for duplicate executive emails
    const seenEmails = new Set<string>([adminEmail.toLowerCase()]);
    for (const exec of executives) {
      if (exec.email) {
        const lower = exec.email.toLowerCase().trim();
        if (!emailRegex.test(lower)) {
          return NextResponse.json(
            { error: `Invalid email address format: ${exec.email}` },
            { status: 400 }
          );
        }
        if (seenEmails.has(lower)) {
          return NextResponse.json(
            { error: `Duplicate email address detected within company: ${exec.email}` },
            { status: 400 }
          );
        }
        seenEmails.add(lower);
      }
    }

    // All writes in one transaction: a failure part-way (an invitation, the
    // first submission) used to leave a company and an account behind, so a
    // retry said "already exists" for an account the person never finished.
    // Emails go out only after the commit, so nobody is invited to a workspace
    // that was rolled back. Hashing runs first: scrypt is slow and needs no lock.
    const passwordHash = await hashPassword(password);
    let created;
    try {
      created = await prisma.$transaction(async (tx) => {
        // 1. Company
        const company = await tx.company.create({
          data: {
            name: companyName,
            industry: industry || 'Technology',
            sizeBand: sizeBand || '11-50 employees',
            country: country || 'United States',
            planStatus: 'FREE',
            paymentStatus: 'UNPAID',
            minExecutiveThreshold: 3,
          },
        });

        // 2. Admin user
        const adminUser = await tx.user.create({
          omit: { sessionVersion: false },
          data: {
            email: normalizedAdmin,
            name: adminName,
            role: 'ADMIN',
            passwordHash,
            lastSignInAt: new Date(),
            companyId: company.id,
            execRoleTitle: adminRole || 'CEO',
            alsoTakesClevel: Boolean(alsoTakesClevel),
          },
        });

        // 3. Invite each executive (and the admin, if they also take the C-level) to the diagnostic.
        const invites = [];
        for (const exec of executives) {
          if (exec.email && exec.name) {
            invites.push(
              await tx.invitation.create({
                data: {
                  companyId: company.id,
                  name: exec.name,
                  email: exec.email.toLowerCase().trim(),
                  role: 'EXECUTIVE',
                  execRole: exec.role || 'OTHER',
                  token: newInviteToken(),
                  status: 'PENDING',
                  invitedBy: adminName,
                  expiresAt: inviteExpiry(),
                },
              }),
            );
          }
        }
        if (alsoTakesClevel) {
          // The admin's own diagnostic: same link flow, and they stay the admin when they submit it.
          invites.push(
            await tx.invitation.create({
              data: {
                companyId: company.id,
                name: adminName,
                email: normalizedAdmin,
                role: 'EXECUTIVE',
                execRole: adminRole || 'CEO',
                token: newInviteToken(),
                status: 'PENDING',
                invitedBy: adminName,
                expiresAt: inviteExpiry(),
              },
            }),
          );
        }

        // 4. Empty submission for the company assessment
        const submission = await tx.submission.create({
          data: {
            userId: adminUser.id,
            companyId: company.id,
            assessmentTypeId: 'COMPANY',
            status: 'IN_PROGRESS',
          },
        });

        await tx.auditLog.create({
          data: {
            actor: adminName,
            action: 'COMPANY_CREATED',
            entity: `Company:${company.id}`,
            details: `Created workspace for ${companyName} with ${executives.length} invited executives`,
          },
        });

        return { company, adminUser, invites, submission };
      });
    } catch (error) {
      // Two sign-ups with the same email at once: the second loses the unique index.
      if ((error as { code?: string })?.code === 'P2002') {
        return NextResponse.json(
          { error: 'An account with this email already exists. Please sign in instead.', signIn: true },
          { status: 409 },
        );
      }
      throw error;
    }
    const { company, adminUser, invites, submission } = created;

    // Email the invitations. Email trouble never blocks sign-up; the dashboard can resend.
    let invitesEmailed = 0;
    for (const inv of invites) {
      try {
        const outcome = await sendExecutiveInvite(inv, { companyName, invitedBy: adminName, origin: new URL(request.url).origin });
        if (outcome === 'sent') {
          invitesEmailed += 1;
          await prisma.invitation.update({ where: { id: inv.id }, data: { status: 'SENT', sentAt: new Date() } });
        }
      } catch (e) {
        console.error('[email] executive invite failed:', (e as Error).name);
      }
    }

    // Sign-up never proves the address is theirs; ask them to confirm it.
    await sendVerificationEmailQuietly(adminUser, request.url);

    return attachSession(
      NextResponse.json({
        success: true,
        companyId: company.id,
        userId: adminUser.id,
        submissionId: submission.id,
        invitesCreated: invites.length,
        invitesEmailed,
      }),
      adminUser,
    );
  } catch (error) {
    return handleAuthError(error, 'Onboarding error');
  }
}

