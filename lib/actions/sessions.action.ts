'use server';

import {auth} from "@clerk/nextjs/server";
import {EndSessionResult, StartSessionResult} from "@/types";
import {connectToDatabase} from "@/database/mongoose";
import VoiceSession from "@/database/models/voiceSession.model";
import {getCurrentBillingPeriodStart, MAX_VISITOR_SESSIONS_PER_MONTH} from "@/lib/subscription-constants";
import {getPlanLimits, isOwner} from "@/lib/subscription.server";

// The user always comes from the session, because Server Actions can be called directly.
export const startVoiceSession = async (bookId: string): Promise<StartSessionResult> => {
    try {
        const { userId } = await auth();
        if (!userId) {
            return { success: false, error: 'Please sign in to start a conversation.' };
        }

        await connectToDatabase();

        const limits = await getPlanLimits();
        const billingPeriodStart = getCurrentBillingPeriodStart();

        const sessionCount = await VoiceSession.countDocuments({ clerkId: userId, billingPeriodStart });
        if (sessionCount >= limits.maxSessionsPerMonth) {
            return {
                success: false,
                error: `You've used all ${limits.maxSessionsPerMonth} of your conversations this month.`,
            };
        }

        if (!isOwner(userId)) {
            const visitorSessions = await VoiceSession.countDocuments({
                clerkId: { $ne: process.env.OWNER_CLERK_ID ?? '' },
                billingPeriodStart,
            });
            if (visitorSessions >= MAX_VISITOR_SESSIONS_PER_MONTH) {
                return {
                    success: false,
                    error: "BookMeetsAI has reached its limit of free conversations this month. Please try again next month.",
                };
            }
        }

        const session = await VoiceSession.create({
            clerkId: userId,
            bookId,
            startedAt: new Date(),
            billingPeriodStart,
            durationSeconds: 0,
        });

        return {
            success: true,
            sessionId: session._id.toString(),
            maxDurationMinutes: limits.maxDurationPerSession,
        }
    } catch (e) {
        console.error('Error starting voice session', e);
        return { success: false, error: 'Failed to start voice session. Please try again later.' }
    }
}

export const endVoiceSession = async (sessionId: string): Promise<EndSessionResult> => {
    try {
        const { userId } = await auth();
        if (!userId) return { success: false, error: 'Unauthorized' };

        await connectToDatabase();

        const session = await VoiceSession.findOne({ _id: sessionId, clerkId: userId });
        if (!session) return { success: false, error: 'Voice session not found.' };

        const endedAt = new Date();
        session.endedAt = endedAt;
        session.durationSeconds = Math.round((endedAt.getTime() - session.startedAt.getTime()) / 1000);
        await session.save();

        return { success: true }
    } catch (e) {
        console.error('Error ending voice session', e);
        return { success: false, error: 'Failed to end voice session. Please try again later.' }
    }
}

// Removes a session whose call never connected, so it doesn't count against the user.
export const cancelVoiceSession = async (sessionId: string): Promise<EndSessionResult> => {
    try {
        const { userId } = await auth();
        if (!userId) return { success: false, error: 'Unauthorized' };

        await connectToDatabase();
        await VoiceSession.deleteOne({ _id: sessionId, clerkId: userId });

        return { success: true }
    } catch (e) {
        console.error('Error cancelling voice session', e);
        return { success: false, error: 'Failed to cancel voice session.' }
    }
}
