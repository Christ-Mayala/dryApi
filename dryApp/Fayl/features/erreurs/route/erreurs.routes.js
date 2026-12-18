const express = require('express');
const router = express.Router();
const sendResponse = require('../../../../../dry/utils/http/response');
const { sendAlert } = require('../../../../../dry/services/alert/alert.service');

// Limite simple en mémoire pour éviter le spam (par IP).
const recent = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 5;

const rateLimit = (req, res, next) => {
  const ip = req.ip || req.connection?.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = recent.get(ip) || { count: 0, reset: now + RATE_WINDOW_MS };
  if (now > entry.reset) {
    entry.count = 0;
    entry.reset = now + RATE_WINDOW_MS;
  }
  entry.count += 1;
  recent.set(ip, entry);
  if (entry.count > RATE_MAX) {
    return sendResponse(res, null, 'Trop de rapports, réessaie plus tard.', false, undefined, 429);
  }
  next();
};

router.post('/', rateLimit, async (req, res) => {
  try {
    const body = req.body || {};
    const message = String(body.message || 'Erreur frontend').slice(0, 500);
    const stack = String(body.stack || '').slice(0, 4000);
    const url = String(body.url || '').slice(0, 500);
    const userAgent = String(body.userAgent || '').slice(0, 300);

    const severity = body.fatal ? 'critical' : 'warning';

    await sendAlert(
      {
        event: 'FAYL_FRONTEND_ERROR',
        message,
        status: 'CLIENT_ERROR',
        timestamp: new Date().toISOString(),
        url,
        request: { userAgent, url },
        errorDetails: { message, stack },
        details: { source: 'frontend', url, userAgent },
      },
      severity
    );

    return sendResponse(res, { ok: true }, 'Rapport reçu');
  } catch (error) {
    return sendResponse(res, null, error.message || 'Erreur serveur', false, undefined, 500);
  }
});

module.exports = router;