const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const config = require('../../../../../config/database');
const { decryptSecret } = require('../../intel/utils/preferencesCrypto');
const { PLANS, getEffectivePlan } = require('../../auth/entitlements.registry');
const { getMemberRole } = require('../../workspace/workspace.service');
const WorkspaceSchema = require('../../workspace/model/workspace.schema');

const FREELLM_URL = 'https://dryapi.onrender.com/v1/chat/completions';

// ── Quotas quotidiens par plan (clé globale FreeLLM) ──
const PLAN_DAILY_LIMITS = {
    free: 3,
    basic: 3,
    premium: 20,
    business: 50,
};
const getBaseLimitForPlan = (plan) => {
    const limit = PLAN_DAILY_LIMITS[plan];
    return typeof limit === 'number' ? limit : PLAN_DAILY_LIMITS.free;
};

// Plafond du bonus de parrainage (évite une accumulation illimitée).
const MAX_REFERRAL_AI_BONUS = 5;

const getNextMidnight = () => {
    const now = new Date();
    const midnight = new Date(now);
    midnight.setDate(midnight.getDate() + 1);
    midnight.setHours(0, 0, 0, 0);
    midnight.setMinutes(0, 0, 0);
    midnight.setSeconds(0, 0);
    return midnight;
};

// Expression atomique : limite effective = quota du plan + bonus (plafonné).
// Calculée côté MongoDB dans la même opération que le $inc, ce qui élimine
// la race TOCTOU (lecture séparée du bonus/plan puis condition stale).
const buildLimitExpr = () => ({
    $add: [
        {
            $switch: {
                branches: [
                    { case: { $eq: ['$premiumPlan', 'premium'] }, then: 20 },
                    { case: { $eq: ['$premiumPlan', 'business'] }, then: 50 },
                ],
                default: 3,
            },
        },
        {
            $min: [
                { $ifNull: ['$aiBonusRequests', 0] },
                MAX_REFERRAL_AI_BONUS,
            ],
        },
    ],
});

// ── Quota IA mutualisé par espace (A-BIZ-3) ──
// Si l'utilisateur appartient à un workspace dont le propriétaire a l'option
// `aiPerSpace` (offre Business) et qu'il est membre actif, la consommation est
// décomptée sur le compteur de l'espace (mutualisé entre tous les membres) avec
// la limite du plan du propriétaire. Sinon, le quota personnel s'applique.
async function resolveWorkspaceAiScope(req) {
    try {
        const User = req.getModel('User');
        const Workspace = req.getModel('TrividaWorkspace', WorkspaceSchema);
        const userId = req.user._id;

        const workspaces = await Workspace.find({
            $or: [{ ownerId: userId }, { 'members.userId': userId }],
        }).lean();
        if (!workspaces || workspaces.length === 0) return null;

        for (const ws of workspaces) {
            const owner = await User.findById(ws.ownerId).lean();
            const ownerPlan = getEffectivePlan(owner);
            if (!PLANS[ownerPlan]?.aiPerSpace) continue;
            if (!getMemberRole(ws, userId)) continue; // invitation non acceptée
            return { workspace: ws, ownerPlan, limit: PLANS[ownerPlan].aiDailyQuota };
        }
        return null;
    } catch (error) {
        console.warn('[AI] Contexte workspace indisponible:', error.message);
        return null;
    }
}

exports.chat = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const userId = req.user._id;

    const messages = req.body?.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
        throw httpError('Le champ messages est requis et doit être un tableau non vide', 400);
    }

    // ── Clé personnelle de l'utilisateur (Paramètres > IA) ──
    // Priorité : clé envoyée dans la requête (saisie fraîche, push prefs
    // possiblement échoué) → clé chiffrée stockée sur le compte → clé globale.
    // Une clé personnelle est ILLIMITÉE : elle ne consomme pas le quota quotidien.
    let userApiKey = null;
    const bodyKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    if (bodyKey) {
        userApiKey = bodyKey;
    } else {
        try {
            const me = await User.findById(userId).select('+apiKeyEnc').lean();
            if (me?.apiKeyEnc) userApiKey = decryptSecret(me.apiKeyEnc) || null;
        } catch (err) {
            console.warn('[AI] Clé personnelle illisible, clé globale utilisée:', err.message);
        }
    }
    const usingPersonalKey = !!userApiKey;

    const apiKey = userApiKey || process.env.FREELLM_API_KEY;
    if (!apiKey) {
        return sendResponse(res, null, 'Clé API FreeLLM non configurée côté serveur', false, undefined, 503);
    }

    // ── Consommation atomique du quota ──
    const now = new Date();
    const nextMidnight = getNextMidnight();

    // Quota espace (A-BIZ-3) si applicable, sinon quota personnel.
    const scope = usingPersonalKey ? null : await resolveWorkspaceAiScope(req);
    let quotaState;

    if (usingPersonalKey) {
        // Clé personnelle : aucun décompte (crédit de l'utilisateur, offre « Illimité »).
        quotaState = { scope: 'personal_key', baseLimit: 0, bonus: 0, totalLimit: 0, used: 0, resetAt: null };
    } else if (scope) {
        const Workspace = req.getModel('TrividaWorkspace', WorkspaceSchema);
        const wsId = scope.workspace._id != null ? scope.workspace._id : scope.workspace.id;
        const limit = scope.limit;

        // Reset atomique si minuit passé (idempotent).
        await Workspace.findOneAndUpdate(
            { _id: wsId, $or: [{ 'aiUsage.resetAt': null }, { 'aiUsage.resetAt': { $lte: now } }] },
            { $set: { 'aiUsage.requestsToday': 0, 'aiUsage.resetAt': nextMidnight } }
        );

        const claimed = await Workspace.findOneAndUpdate(
            { _id: wsId, $expr: { $lt: [{ $ifNull: ['$aiUsage.requestsToday', 0] }, limit] } },
            { $inc: { 'aiUsage.requestsToday': 1 } },
            { returnDocument: 'after', select: 'aiUsage' }
        );

        if (!claimed) {
            const current = await Workspace.findById(wsId).select('aiUsage').lean();
            return sendResponse(
                res,
                {
                    remaining: 0, dailyLimit: limit, baseLimit: limit, bonus: 0,
                    scope: 'workspace', workspaceId: wsId,
                    resetAt: current?.aiUsage?.resetAt || nextMidnight, quotaExceeded: true,
                },
                'Limite de requêtes IA de l’espace atteinte. Réessayez demain ou passez à un forfait supérieur.',
                false, undefined, 429
            );
        }

        quotaState = {
            scope: 'workspace',
            workspaceId: wsId,
            baseLimit: limit,
            bonus: 0,
            totalLimit: limit,
            used: claimed.aiUsage?.requestsToday || 0,
            resetAt: claimed.aiUsage?.resetAt || nextMidnight,
        };
    } else {
        // Reset atomique si minuit passé (idempotent).
        await User.findOneAndUpdate(
            { _id: userId, $or: [{ aiRequestsResetAt: null }, { aiRequestsResetAt: { $lte: now } }] },
            { $set: { aiRequestsToday: 0, aiRequestsResetAt: nextMidnight } }
        );

        // Incrémentation atomique : la condition $expr calcule la limite effective
        // (plan + bonus plafonné) DANS la même opération que le $inc.
        const consumed = await User.findOneAndUpdate(
            {
                _id: userId,
                $expr: {
                    $lt: [
                        { $ifNull: ['$aiRequestsToday', 0] },
                        buildLimitExpr(),
                    ],
                },
            },
            { $inc: { aiRequestsToday: 1 } },
            { returnDocument: 'after', select: 'aiRequestsToday aiRequestsResetAt premiumPlan aiBonusRequests' }
        );

        if (!consumed) {
            const u = await User.findById(userId).select('aiRequestsToday aiRequestsResetAt premiumPlan aiBonusRequests');
            const baseLimit = getBaseLimitForPlan(u?.premiumPlan);
            const bonus = Math.min(u?.aiBonusRequests || 0, MAX_REFERRAL_AI_BONUS);
            const limit = baseLimit + bonus;
            return sendResponse(
                res,
                { remaining: 0, dailyLimit: limit, baseLimit, bonus, scope: 'user', resetAt: u?.aiRequestsResetAt || nextMidnight, quotaExceeded: true },
                'Limite de requêtes IA atteinte. Revenez demain, parrainez un ami pour +1 requête, ou passez à un forfait supérieur.',
                false, undefined, 429
            );
        }

        const baseLimit = getBaseLimitForPlan(consumed.premiumPlan);
        const bonus = Math.min(consumed.aiBonusRequests || 0, MAX_REFERRAL_AI_BONUS);
        quotaState = {
            scope: 'user',
            baseLimit,
            bonus,
            totalLimit: baseLimit + bonus,
            used: consumed.aiRequestsToday || 0,
            resetAt: consumed.aiRequestsResetAt || nextMidnight,
        };
    }

    // ── Appel à FreeLLM ──
    let freeLlmResponse;
    try {
        freeLlmResponse = await fetch(FREELLM_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify({ messages, max_tokens: 2048 }),
        });
    } catch (err) {
        console.error('[AI] Network error to FreeLLM:', err.message);
        const isTimeout = /timeout|abort|timed out/i.test(err?.message || '');
        const safeMessage = isTimeout
            ? 'Le service IA met trop de temps à répondre. Réessayez dans un instant.'
            : "Le service IA est indisponible pour le moment. Réessayez plus tard.";
        return sendResponse(res, null, safeMessage, false, undefined, 502);
    }

    const text = await freeLlmResponse.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { error: { message: text } }; }

    if (!freeLlmResponse.ok) {
        const upstreamMsg = json?.error?.message || json?.message || 'Erreur FreeLLM';
        console.error('[AI] FreeLLM error:', freeLlmResponse.status, upstreamMsg);
        const isTimeout = /timeout|all providers exhausted/i.test(upstreamMsg);
        const safeMessage = freeLlmResponse.status === 429
            ? 'Le service IA est temporairement saturé. Réessayez dans quelques instants.'
            : isTimeout
                ? 'Le service IA met trop de temps à répondre. Réessayez dans un instant.'
                : "Le service IA est indisponible pour le moment. Réessayez plus tard.";
        return sendResponse(res, null, safeMessage, false, undefined, freeLlmResponse.status >= 400 ? freeLlmResponse.status : 502);
    }

    const quota = usingPersonalKey
        ? { remaining: -1, dailyLimit: -1, unlimited: true, scope: 'personal_key', baseLimit: 0, bonus: 0, resetAt: null }
        : {
            remaining: Math.max(0, quotaState.totalLimit - quotaState.used),
            dailyLimit: quotaState.totalLimit,
            baseLimit: quotaState.baseLimit,
            bonus: quotaState.bonus,
            scope: quotaState.scope,
            resetAt: quotaState.resetAt,
          };
    if (!usingPersonalKey && quotaState.workspaceId) quota.workspaceId = quotaState.workspaceId;
    sendResponse(res, { ...require('./conversation').validateProposal(messages,json), _quota: quota }, 'OK');
});

module.exports = { chat: exports.chat };
