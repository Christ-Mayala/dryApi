'use strict';

/**
 * Rate limiter distribué (Redis) avec fallback mémoire.
 *
 * Utilisé par authRateLimit.js pour protéger login/register/reset.
 *
 * - Si REDIS_ENABLED !== 'true' ou Redis indisponible, on bascule en mémoire
 *   (comportement historique, aucune régression).
 * - La limite et la fenêtre sont configurables.
 * - En cas d'erreur Redis, on ne bloque pas la requête (fail-open sur la
 *   disponibilité, fail-closed sur le comptage n'est pas souhaitable pour
 *   éviter un déni de service global).
 */

const isProd = (process.env.NODE_ENV || '').toLowerCase() === 'production';

let redisClient = null;
let redisReady = false;
let redisInitAttempted = false;

async function initRedis() {
  if (redisInitAttempted) return;
  redisInitAttempted = true;
  if (process.env.REDIS_ENABLED !== 'true') return;
  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  try {
    const { createClient } = require('redis');
    const client = createClient({ url });
    client.on('error', () => { redisReady = false; });
    await client.connect();
    redisClient = client;
    redisReady = true;
  } catch (e) {
    redisClient = null;
    redisReady = false;
    // eslint-disable-next-line no-console
    console.warn('[rateLimit] Redis indisponible, fallback mémoire :', e.message);
  }
}

// Initialisation paresseuse (ne bloque pas le démarrage)
initRedis().catch(() => {});

// Fallback mémoire
const memoryStore = new Map();
function memoryCheck(key, windowMs, max) {
  const now = Date.now();
  const entry = memoryStore.get(key);
  if (!entry || entry.resetAt <= now) {
    memoryStore.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: max - 1 };
  }
  if (entry.count >= max) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }
  entry.count += 1;
  return { allowed: true, remaining: max - entry.count };
}

async function redisCheck(key, windowMs, max) {
  if (!redisReady || !redisClient) return null;
  try {
    const count = await redisClient.incr(key);
    if (count === 1) {
      await redisClient.pExpire(key, windowMs);
    }
    if (count > max) {
      const ttl = await redisClient.pTTL(key);
      return { allowed: false, remaining: 0, resetAt: Date.now() + (ttl > 0 ? ttl : windowMs) };
    }
    return { allowed: true, remaining: max - count };
  } catch (e) {
    redisReady = false;
    return null; // fallback mémoire
  }
}

function getClientIp(req) {
  return req.ip || req.connection?.remoteAddress || req.socket?.remoteAddress || 'unknown-ip';
}

/**
 * Fabrique un middleware de rate limiting.
 * @param {object} opts
 * @param {number} opts.windowMs
 * @param {number} opts.max
 * @param {string} opts.message
 */
function createRateLimiter(opts) {
  const windowMs = opts.windowMs || 15 * 60 * 1000;
  const max = opts.max || (isProd ? 5 : 15);
  const message = opts.message || { success: false, message: 'Trop de tentatives, veuillez réessayer plus tard.' };
  // Chaque limiteur a son propre compteur (sinon connexion et emails se bloquent entre eux).
  const scope = String(opts.name || 'auth').replace(/[^a-zA-Z0-9_-]/g, '') || 'auth';

  return async function rateLimiter(req, res, next) {
    const key = `rl:${scope}:${getClientIp(req)}`;
    let result = await redisCheck(key, windowMs, max);
    if (result === null) {
      result = memoryCheck(key, windowMs, max);
    }
    if (!result.allowed) {
      res.setHeader('Retry-After', Math.ceil((result.resetAt - Date.now()) / 1000));
      return res.status(429).json(message);
    }
    next();
  };
}

module.exports = { createRateLimiter, initRedis };