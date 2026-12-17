# 47 — Durcissement sécurité : rate limiting distribué (Mission 10)

**Date :** 2026-12-06

## 1. Objectif
Rendre le rate limiting des routes d'authentification distribué (Redis) avec fallback mémoire, sans régression quand Redis est indisponible (cas par défaut `REDIS_ENABLED=false`).

## 2. Modifications
- `dry/middlewares/protection/distributedRateLimiter.js` (nouveau) : fabrique `createRateLimiter({ windowMs, max, message })`. Utilise Redis (`incr` + `pExpire` + `pTTL`) si `REDIS_ENABLED=true` et connexion réussie ; sinon fallback mémoire (`Map`). Fail-open sur erreur Redis (pas de déni de service global). Limite par IP.
- `dry/middlewares/protection/authRateLimit.js` réécrit pour utiliser la nouvelle fabrique (comportement historique préservé : 5 en prod / 15 sinon, fenêtre 15 min).
- Le verrouillage de compte (loginAttempts/lockUntil, 423) et le délai anti-timing existent déjà dans `auth.controller.js`.

## 3. Tests
- Backend `npm run test:unit` : 34 suites / 360 tests (verts).
- Backend `npm run test:security` : 25/25 (verts).
- `npm run test:retention` : 7/7 (verts).

## 4. Limites
- Redis désactivé par défaut ; le fallback mémoire n'est pas partagé entre instances (limite connue, documentée). Pour activer : `REDIS_ENABLED=true` + `REDIS_URL`.
- Le PIN (SHA-256) et la révocation de tokens restent à traiter (missions suivantes).
- Aucun test dédié au rate limiter distribué (test d'intégration Redis à ajouter si Redis est activé en CI).