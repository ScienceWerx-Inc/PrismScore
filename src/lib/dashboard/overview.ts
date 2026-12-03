import { calculateCompanyScore, CONCERN_INTERVENTIONS, CONCERN_TYPES, type ConcernKey } from '@/lib/scoring';
import { DEMO_COMPANY_ID } from '@/lib/product';

/**
 * The leadership dashboard payload (`GET /api/dashboard/overview`), built from
 * plain inputs so the real route and the public demo share one shape.
 *
 * Privacy rules:
 * - Invitation tokens never leave the server. An open invitation carries an
 *   `assessmentPath` only when the caller is the company's own admin.
 * - The public demo is a fixed, invented sample (`demoOverview`); it is never
 *   read from the database, so it holds no email address, token or real name.
 */

export const DOMAINS = [
  'AI Fundamentals',
  'Strategic Opportunity',
  'Risk & Legal Exposure',
  'Investment Judgment',
  'Governance & Accountability',
  'Change Leadership',
];

// Illustrative competency levels by executive role.
const SAMPLE_LEVEL_MAP: Record<string, Record<string, string>> = {
  CTO: {
    'AI Fundamentals': 'PROFICIENT',
    'Strategic Opportunity': 'PROFICIENT',
    'Risk & Legal Exposure': 'LEADING',
    'Investment Judgment': 'PRACTICING',
    'Governance & Accountability': 'LEADING',
    'Change Leadership': 'AWARE',
  },
  CFO: {
    'AI Fundamentals': 'AWARE',
    'Strategic Opportunity': 'PRACTICING',
    'Risk & Legal Exposure': 'PROFICIENT',
    'Investment Judgment': 'PROFICIENT',
    'Governance & Accountability': 'PRACTICING',
    'Change Leadership': 'AWARE',
  },
  COO: {
    'AI Fundamentals': 'PRACTICING',
    'Strategic Opportunity': 'PROFICIENT',
    'Risk & Legal Exposure': 'PRACTICING',
    'Investment Judgment': 'PRACTICING',
    'Governance & Accountability': 'PROFICIENT',
    'Change Leadership': 'LEADING',
  },
  CEO: {
    'AI Fundamentals': 'PRACTICING',
    'Strategic Opportunity': 'LEADING',
    'Risk & Legal Exposure': 'PROFICIENT',
    'Investment Judgment': 'LEADING',
    'Governance & Accountability': 'PROFICIENT',
    'Change Leadership': 'LEADING',
  },
};

const AWARENESS_ACCURACY = {
  toolUsagePerception: '50% - 75% estimated adoption',
  groundTruthDifference: '+18% higher than frontline reports (perception gap)',
  policyPerception: 'Execs believe 80% adhere to confidential rules',
  policyReality: 'Ground truth reveals 38% shadow AI usage without redaction',
  alignmentStatus: 'Moderate Misalignment (Leadership overestimates frontline compliance)',
};

const SAMPLE_GAPS = [
  { competency: 'Change Leadership', current: 'AWARE', target: 'LEADING', gap: 3, priority: 'HIGH' },
  { competency: 'AI Fundamentals', current: 'PRACTICING', target: 'LEADING', gap: 2, priority: 'HIGH' },
  { competency: 'Investment Judgment', current: 'PRACTICING', target: 'PROFICIENT', gap: 1, priority: 'MEDIUM' },
];

export interface OverviewUser {
  id: string;
  name: string;
  /** Omitted in the public demo. */
  email?: string;
  role: string;
  execRoleTitle: string | null;
  alsoTakesClevel: boolean;
  /** Completed C-level submissions only matter here. */
  submissions: { status: string }[];
  concernProfiles: { concernType: string }[];
}

export interface OverviewInvitation {
  id: string;
  name: string | null;
  /** Omitted in the public demo. */
  email?: string;
  execRole: string | null;
  status: string;
  /** Path to the invitee's assessment link; only for the company's own admin and open invitations. */
  assessmentPath?: string;
}

export interface OverviewInput {
  company: { id: string; name: string; industry: string; sizeBand: string; country: string; minExecutiveThreshold: number };
  users: OverviewUser[];
  invitations: OverviewInvitation[];
  companyResult: { totalScore: number; band: string; perDimensionPercentages: Record<string, number> } | null;
}

export function buildOverview({ company, users, invitations, companyResult }: OverviewInput) {
  const completedExecs = users.filter(
    (u) =>
      (u.role === 'EXECUTIVE' || (u.role === 'ADMIN' && u.alsoTakesClevel)) &&
      u.submissions.some((s) => s.status === 'COMPLETED'),
  );
  const completedCount = completedExecs.length;
  const minThreshold = company.minExecutiveThreshold || 3;
  const heatmapsUnlocked = completedCount >= minThreshold;

  const heatmapMatrix = completedExecs.map((exec) => {
    const role = exec.execRoleTitle || 'OTHER';
    return { roleTitle: role, executiveName: exec.name, competencies: SAMPLE_LEVEL_MAP[role] || SAMPLE_LEVEL_MAP.COO };
  });

  const concernCounts: Record<string, number> = {
    RISK_LIABILITY: 0,
    LOSS_OF_CONTROL: 0,
    DOUBT_ABOUT_RETURN: 0,
    ROLE_JOB_IMPACT: 0,
    DATA_SECURITY: 0,
    ETHICS: 0,
    LACK_OF_TIME: 0,
    PAST_BAD_EXP: 0,
  };
  for (const exec of completedExecs) {
    for (const cp of exec.concernProfiles) {
      if (concernCounts[cp.concernType] !== undefined) concernCounts[cp.concernType]++;
    }
  }
  // Default sample values if newly created
  if (Object.values(concernCounts).reduce((a, b) => a + b, 0) === 0 && completedCount >= 1) {
    Object.assign(concernCounts, {
      DATA_SECURITY: 2,
      RISK_LIABILITY: 1,
      DOUBT_ABOUT_RETURN: 1,
      LOSS_OF_CONTROL: 1,
      LACK_OF_TIME: 1,
      PAST_BAD_EXP: 1,
    });
  }
  const resistanceMap = Object.entries(concernCounts)
    .map(([key, count]) => {
      const cKey = key as ConcernKey;
      return { key: cKey, label: CONCERN_TYPES[cKey] || key, count, intervention: CONCERN_INTERVENTIONS[cKey] };
    })
    .sort((a, b) => b.count - a.count);

  const executiveGaps = completedExecs.map((exec) => ({
    id: exec.id,
    name: exec.name,
    ...(exec.email ? { email: exec.email } : {}),
    roleTitle: exec.execRoleTitle || 'Executive',
    gaps: SAMPLE_GAPS,
    concerns: exec.concernProfiles.map((cp) => CONCERN_TYPES[cp.concernType as ConcernKey] || cp.concernType),
  }));

  return {
    company: {
      id: company.id,
      name: company.name,
      industry: company.industry,
      sizeBand: company.sizeBand,
      country: company.country,
      users: users.map(({ concernProfiles: _c, ...u }) => u),
    },
    companyResult,
    invitations,
    completedCount,
    minThreshold,
    heatmapsUnlocked,
    domains: DOMAINS,
    // Team aggregates stay hidden until enough executives have completed (anonymity rule)
    heatmapMatrix: heatmapsUnlocked ? heatmapMatrix : [],
    resistanceMap: heatmapsUnlocked ? resistanceMap : [],
    awarenessAccuracy: heatmapsUnlocked ? AWARENESS_ACCURACY : null,
    executiveGaps,
  };
}

const DEMO_SCORE = calculateCompanyScore({ STRATEGY: 12, USE_VALUE: 10, DATA_TECH: 8, GOVERNANCE: 11, PEOPLE: 7 });

function sampleExec(n: number, role: string, concerns: string[], isAdmin = false): OverviewUser {
  return {
    id: `sample-exec-${n}`,
    name: `Sample Executive ${n} (${role})`,
    role: isAdmin ? 'ADMIN' : 'EXECUTIVE',
    execRoleTitle: role,
    alsoTakesClevel: isAdmin,
    submissions: isAdmin ? [] : [{ status: 'COMPLETED' }],
    concernProfiles: concerns.map((concernType) => ({ concernType })),
  };
}

/** The public demo dashboard: invented people, no emails, no invitation links. */
export function demoOverview() {
  return buildOverview({
    company: {
      id: DEMO_COMPANY_ID,
      name: 'Vanguard Systems, Inc.',
      industry: 'Software & Technology',
      sizeBand: '51-200 employees',
      country: 'United States',
      minExecutiveThreshold: 3,
    },
    users: [
      sampleExec(1, 'CEO', [], true),
      sampleExec(2, 'CTO', ['DATA_SECURITY', 'RISK_LIABILITY']),
      sampleExec(3, 'CFO', ['DOUBT_ABOUT_RETURN', 'LOSS_OF_CONTROL']),
      sampleExec(4, 'COO', ['LACK_OF_TIME', 'PAST_BAD_EXP']),
    ],
    invitations: [{ id: 'sample-invite-1', name: 'Sample Executive 5 (CHRO)', execRole: 'CHRO', status: 'SENT' }],
    companyResult: {
      totalScore: DEMO_SCORE.totalScore,
      band: DEMO_SCORE.band,
      perDimensionPercentages: DEMO_SCORE.dimensionPercentages,
    },
  });
}

/** The public demo learning plan (`GET /api/curriculum/generate`): invented people, no certificate codes. */
export function demoCurriculum() {
  const learners = [
    { n: 1, role: 'CEO', isAdmin: true, percent: 100, status: 'READY' },
    { n: 2, role: 'CTO', isAdmin: false, percent: 60, status: 'READY' },
    { n: 3, role: 'CFO', isAdmin: false, percent: 20, status: 'READY' },
    { n: 4, role: 'COO', isAdmin: false, percent: 0, status: 'READY' },
  ].map((l) => ({
    userId: `sample-exec-${l.n}`,
    isTeam: false,
    name: `Sample Executive ${l.n} (${l.role})`,
    role: l.role,
    isAdmin: l.isAdmin,
    assessmentDone: true,
    course: { title: `AI leadership for the ${l.role}`, kind: 'EXECUTIVE', status: l.status, percent: l.percent, certificateCode: null },
  }));
  const reported: Array<[ConcernKey, number]> = [
    ['DATA_SECURITY', 1],
    ['RISK_LIABILITY', 1],
    ['DOUBT_ABOUT_RETURN', 1],
    ['LOSS_OF_CONTROL', 1],
    ['LACK_OF_TIME', 1],
    ['PAST_BAD_EXP', 1],
  ];
  return {
    company: { id: DEMO_COMPANY_ID, name: 'Vanguard Systems, Inc.' },
    learners,
    interventions: reported.map(([key, leaders]) => ({ concern: CONCERN_TYPES[key], leaders, ...CONCERN_INTERVENTIONS[key] })),
  };
}

/** Responses that depend on who is asking must not be stored by shared caches. */
export const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store, max-age=0' };
