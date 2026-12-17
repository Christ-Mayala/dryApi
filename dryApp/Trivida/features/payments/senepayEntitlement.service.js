'use strict';

/**
 * Service deterministe d'entitlement SenePay (Phase 6, Mission 3).
 *
 * Objectif : sortir du routeur toute logique de prix et d'idempotence afin
 * qu'elle soit testable unitairement et strictement derivee du registre
 * backend (`entitlements.registry.js`). Aucune valeur de prix n'est dupliquee
 * ici : free/premium/business viennent du registre.
 *
 * Regles metier :
 *  - Seuls premium et business sont achetables (free/jamais).
 *  - Le montant client doit egaler EXACTEMENT le prix serveur du plan/mode.
 *  - L'activation est idempotente : un orderReference/transactionId deja
 *    enregistre ne doit jamais relancer l'effet de bord.
 */

const { PLANS, normalizePlan } = require('../auth/entitlements.registry');

const DAY_MS = 24 * 60 * 60 * 1000;

/** Devise de facturation des plans (registre backend). */
const PLAN_CURRENCY = 'XAF';

/** Plans reellement vendables (jamais free). */
const PURCHASABLE_PLANS = Object.freeze(['premium', 'business']);

/** Normalise le mode de facturation ; tout ce qui n'est pas "annual" = mensuel. */
function normalizeBillingMode(raw) {
  return String(raw || '').toLowerCase() === 'annual' ? 'annual' : 'monthly';
}

/**
 * Resout le prix serveur d'un plan/mode.
 * @returns {{plan:string,billingMode:string,price:number}|null} null si non vendable.
 */
function resolvePlanPrice(rawPlan, rawBillingMode) {
  const plan = normalizePlan(rawPlan);
  if (!PURCHASABLE_PLANS.includes(plan)) return null;

  const billingMode = normalizeBillingMode(rawBillingMode);
  const registryPlan = PLANS[plan];
  if (!registryPlan) return null;

  const price = billingMode === 'annual' ? registryPlan.priceYearly : registryPlan.priceMonthly;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null;

  return { plan, billingMode, price };
}

/**
 * Valide qu'un montant fourni par le client correspond au prix serveur.
 * @returns {{ok:true,plan:string,billingMode:string,price:number,amount:number}
 *          |{ok:false,reason:string,expected?:number,got?:any}}
 */
function validatePlanAmount(rawPlan, rawBillingMode, rawAmount, rawCurrency) {
  const resolved = resolvePlanPrice(rawPlan, rawBillingMode);
  if (!resolved) {
    return { ok: false, reason: 'plan_not_purchasable' };
  }

  // Devise : si fournie, elle doit correspondre à la devise du registre.
  // Empêche de payer 2000 unités d'une devise plus faible que le XAF.
  if (rawCurrency !== undefined && rawCurrency !== null && rawCurrency !== '') {
    if (String(rawCurrency).toUpperCase() !== PLAN_CURRENCY) {
      return { ok: false, reason: 'currency_mismatch', expected: PLAN_CURRENCY, got: rawCurrency };
    }
  }

  const amount = Number(rawAmount);
  if (rawAmount === null || rawAmount === undefined || rawAmount === '' || !Number.isFinite(amount)) {
    return { ok: false, reason: 'amount_invalid', expected: resolved.price, got: rawAmount };
  }

  if (amount !== resolved.price) {
    return { ok: false, reason: 'amount_mismatch', expected: resolved.price, got: amount };
  }

  return { ok: true, ...resolved, amount };
}

/**
 * Verifie que la session/token de paiement appartient bien a l'utilisateur
 * qui demande l'activation. Empeche un utilisateur d'activer SON compte avec
 * le token de paiement d'un autre.
 *
 * - metadata.userId absent (sessions historiques) : on autorise (compatibilite),
 *   la deduplication orderReference/transactionId reste la garde finale.
 * - metadata.userId present : doit correspondre exactement.
 *
 * @returns {{ok:true}|{ok:false,reason:string}}
 */
function isSessionOwnedBy(sessionMeta, userId) {
  if (!sessionMeta || sessionMeta.userId === undefined || sessionMeta.userId === null || sessionMeta.userId === '') {
    return { ok: true, legacy: true };
  }
  if (!userId || String(sessionMeta.userId) !== String(userId)) {
    return { ok: false, reason: 'session_not_owned' };
  }
  return { ok: true };
}

/** Duree d'abonnement en jours selon le mode (defaut mensuel). */
function subscriptionDays(rawBillingMode) {
  return normalizeBillingMode(rawBillingMode) === 'annual' ? 365 : 30;
}

/**
 * Detecte un paiement deja enregistre dans l'historique.
 * Un match sur orderReference ou transactionId (non vides) = doublon.
 */
function findDuplicatePayment(history, { orderReference, transactionId } = {}) {
  if (!Array.isArray(history) || history.length === 0) return false;
  return history.some((entry) => {
    if (!entry) return false;
    if (orderReference && entry.orderReference && entry.orderReference === orderReference) return true;
    if (transactionId && entry.transactionId && entry.transactionId === transactionId) return true;
    return false;
  });
}

/**
 * Calcule la nouvelle date de fin d'abonnement.
 * Prolonge depuis la fin future existante (ne raccourcit jamais) ; sinon
 * part de `now`. Les dates passees ou absentes repartent de `now`.
 */
function computePremiumUntil(nowMs, currentUntil, days) {
  const now = Number(nowMs);
  let base = now;
  if (currentUntil) {
    const current = new Date(currentUntil).getTime();
    if (Number.isFinite(current) && current > now) base = current;
  }
  const duration = Number(days);
  const safeDays = Number.isFinite(duration) && duration > 0 ? duration : 0;
  return new Date(base + safeDays * DAY_MS);
}

/**
 * Construit un filtre de mise a jour atomique idempotent.
 * La garde `$ne` garantit qu'un rejeu ne matchera aucune ligne modifiee.
 */
function buildIdempotentFilter(userId, { orderReference, transactionId } = {}) {
  const filter = { _id: userId };
  if (orderReference) filter['paymentHistory.orderReference'] = { $ne: orderReference };
  if (transactionId) filter['paymentHistory.transactionId'] = { $ne: transactionId };
  return filter;
}

module.exports = {
  DAY_MS,
  PLAN_CURRENCY,
  PURCHASABLE_PLANS,
  normalizeBillingMode,
  resolvePlanPrice,
  validatePlanAmount,
  isSessionOwnedBy,
  subscriptionDays,
  findDuplicatePayment,
  computePremiumUntil,
  buildIdempotentFilter,
};
