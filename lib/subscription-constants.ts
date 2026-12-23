export const PLANS = {
    FREE: 'free',
    STANDARD: 'standard',
    PRO: 'pro',
} as const;

export type PlanType = typeof PLANS[keyof typeof PLANS];

export interface PlanLimits {
    maxBooks: number;
    maxSessionsPerMonth: number;
    maxDurationPerSession: number; // in minutes
    hasSessionHistory: boolean;
}

export const PLAN_LIMITS: Record<PlanType, PlanLimits> = {
    [PLANS.FREE]: {
        maxBooks: 2,
        maxSessionsPerMonth: 5,
        maxDurationPerSession: 3,
        hasSessionHistory: false,
    },
    [PLANS.STANDARD]: {
        maxBooks: 10,
        maxSessionsPerMonth: 100,
        maxDurationPerSession: 15,
        hasSessionHistory: true,
    },
    [PLANS.PRO]: {
        maxBooks: 100,
        maxSessionsPerMonth: Infinity,
        maxDurationPerSession: 60,
        hasSessionHistory: true,
    },
};

// Set OWNER_CLERK_ID to your Clerk user ID so your own testing isn't limited.
export const OWNER_LIMITS: PlanLimits = {
    maxBooks: Infinity,
    maxSessionsPerMonth: Infinity,
    maxDurationPerSession: 30,
    hasSessionHistory: true,
};

// A cap across all visitors, because anyone can create several accounts.
// The owner's sessions don't count towards it.
export const MAX_VISITOR_SESSIONS_PER_MONTH = 30;

export const getCurrentBillingPeriodStart = (): Date => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
};
