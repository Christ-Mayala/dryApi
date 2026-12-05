const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const config = require('../../../../../config/database');

const FREELLM_URL = 'https://dryapi.onrender.com/v1/chat/completions';
const GLOBAL_DAILY_LIMIT = 5;

const getNextMidnight = () => {
    const now = new Date();
    const midnight = new Date(now);
    midnight.setDate(midnight.getDate() + 1);
    midnight.setHours(0, 0, 0, 0);
    midnight.setMinutes(0, 0, 0);
    midnight.setSeconds(0, 0);
    return midnight;
};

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

    // ── Consommation atomique du quota (même logique que /user/ai-request) ──
    const now = new Date();
    const nextMidnight = getNextMidnight();

    await User.findOneAndUpdate(
        { _id: userId, $or: [{ aiRequestsResetAt: null }, { aiRequestsResetAt: { $lte: now } }] },
        { $set: { aiRequestsToday: 0, aiRequestsResetAt: nextMidnight } }
    );

    const consumed = await User.findOneAndUpdate(
        { _id: userId, aiRequestsToday: { $lt: GLOBAL_DAILY_LIMIT } },
        { $inc: { aiRequestsToday: 1 } },
        { returnDocument: 'after', select: 'aiRequestsToday aiRequestsResetAt' }
    );

    if (!consumed) {
        const u = await User.findById(userId).select('aiRequestsToday aiRequestsResetAt');
        return sendResponse(
            res,
            { remaining: 0, dailyLimit: GLOBAL_DAILY_LIMIT, resetAt: u?.aiRequestsResetAt || nextMidnight, quotaExceeded: true },
            'Limite de requêtes IA atteinte. Revenez demain ou ajoutez votre propre clé FreeLLM.',
            false, undefined, 429
        );
    }

    // ── Appel à FreeLLM avec la clé serveur (jamais exposée au client) ──
    let freeLlmResponse;
    try {
        freeLlmResponse = await fetch(FREELLM_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify({ messages }),
        });
    } catch (err) {
        // On ne rembourse pas le quota en cas d'erreur réseau : comportement
        // conservateur, cohérent avec l'existant.
        return sendResponse(res, null, `Erreur réseau vers FreeLLM : ${err.message}`, false, undefined, 502);
    }

    const text = await freeLlmResponse.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { error: { message: text } }; }

    if (!freeLlmResponse.ok) {
        return sendResponse(res, json, json.error?.message || 'Erreur FreeLLM', false, undefined, freeLlmResponse.status);
    }

    const remaining = Math.max(0, GLOBAL_DAILY_LIMIT - (consumed.aiRequestsToday || 0));
    // On renvoie la réponse brute FreeLLM + métadonnées de quota dans l'enveloppe.
    sendResponse(res, { ...json, _quota: { remaining, dailyLimit: GLOBAL_DAILY_LIMIT, resetAt: consumed.aiRequestsResetAt } }, 'OK');
});

module.exports = { chat: exports.chat };
