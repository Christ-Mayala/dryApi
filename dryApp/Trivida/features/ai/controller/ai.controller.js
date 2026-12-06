const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const config = require('../../../../../config/database');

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

exports.chat = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const userId = req.user._id;

    const messages = req.body?.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
        throw httpError('Le champ messages est requis et doit être un tableau non vide', 400);
    }

    const apiKey = process.env.FREELLM_API_KEY;
    if (!apiKey) {
        return sendResponse(res, null, 'Clé API FreeLLM non configurée côté serveur', false, undefined, 503);
    }

    // ── Consommation atomique du quota ──
    const now = new Date();
    const nextMidnight = getNextMidnight();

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
            { remaining: 0, dailyLimit: limit, baseLimit, bonus, resetAt: u?.aiRequestsResetAt || nextMidnight, quotaExceeded: true },
            'Limite de requêtes IA atteinte. Revenez demain, parrainez un ami pour +1 requête, ou passez à un forfait supérieur.',
            false, undefined, 429
        );
    }

    const baseLimit = getBaseLimitForPlan(consumed.premiumPlan);
    const bonus = Math.min(consumed.aiBonusRequests || 0, MAX_REFERRAL_AI_BONUS);
    const totalLimit = baseLimit + bonus;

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
        return sendResponse(res, null, `Erreur réseau vers FreeLLM : ${err.message}`, false, undefined, 502);
    }

    const text = await freeLlmResponse.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { error: { message: text } }; }

    if (!freeLlmResponse.ok) {
        return sendResponse(res, json, json.error?.message || 'Erreur FreeLLM', false, undefined, freeLlmResponse.status);
    }

    const remaining = Math.max(0, totalLimit - (consumed.aiRequestsToday || 0));
    sendResponse(res, { ...json, _quota: { remaining, dailyLimit: totalLimit, baseLimit, bonus, resetAt: consumed.aiRequestsResetAt } }, 'OK');
});

module.exports = { chat: exports.chat };
