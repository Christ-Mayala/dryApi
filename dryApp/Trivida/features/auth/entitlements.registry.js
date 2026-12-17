'use strict';

/**
 * Registre central des droits Trivida — unique source de vérité backend.
 *
 * Toute logique de plan (quotas, limites, fonctionnalités) doit passer par
 * ce module. Ne pas dupliquer ces valeurs ailleurs.
 */

const PLANS = Object.freeze({
  free: {
    key: 'free',
    priceMonthly: 0,
    priceYearly: 0,
    aiDailyQuota: 3,
    savingsGoalsLimit: 2,
    historyMonths: 3,
    deviceLimit: 1,
    businessModule: false,
    export: false,
    ocr: false,
    advancedDecision: false,
    advancedPrediction: false,
    collaboration: false,
    businessWorkspace: false,
    aiPerSpace: false,
  },
  premium: {
    key: 'premium',
    priceMonthly: 2000,
    priceYearly: 18000,
    aiDailyQuota: 20,
    savingsGoalsLimit: null,
    historyMonths: null,
    deviceLimit: 3,
    businessModule: true,
    export: true,
    ocr: true,
    advancedDecision: true,
    advancedPrediction: true,
    collaboration: false,
    businessWorkspace: false,
    aiPerSpace: false,
  },
  business: {
    key: 'business',
    priceMonthly: 8000,
    priceYearly: 72000,
    aiDailyQuota: 50,
    savingsGoalsLimit: null,
    historyMonths: null,
    deviceLimit: 3,
    businessModule: true,
    export: true,
    ocr: true,
    advancedDecision: true,
    advancedPrediction: true,
    collaboration: true,
    businessWorkspace: true,
    aiPerSpace: true,
    includedMembers: 3,
  },
});

const PLAN_ORDER = { free: 0, premium: 1, business: 2 };

// Fenêtre de transition pour les comptes historiques marqués premium/business
// sans `premiumUntil` (données antérieures au durcissement). Au-delà de cette
// échéance, un plan payant sans expiration est traité comme Free. Surchargeable
// via `TRIVIDA_LEGACY_PLAN_GRACE_UNTIL` (date ISO, ou "none" pour couper tout
// de suite). Toute valeur invalide retombe sur l'échéance par défaut.
const LEGACY_GRACE_ENV = 'TRIVIDA_LEGACY_PLAN_GRACE_UNTIL';
const DEFAULT_LEGACY_GRACE_UNTIL = '2027-03-31T23:59:59.999Z';

function isLegacyGraceActive(now = new Date()) {
  const raw = process.env[LEGACY_GRACE_ENV];
  if (raw != null && String(raw).trim().toLowerCase() === 'none') return false;

  const parsed = raw != null && String(raw).trim() !== '' ? new Date(raw) : null;
  const deadline =
    parsed && !Number.isNaN(parsed.getTime())
      ? parsed
      : new Date(DEFAULT_LEGACY_GRACE_UNTIL);

  return now < deadline;
}

function normalizePlan(raw) {
  if (!raw) return 'free';
  const v = String(raw).toLowerCase();
  if (v === 'starter') return 'free';
  if (v === 'standard') return 'premium';
  if (v === 'basic') return 'free';
  if (PLANS[v]) return v;
  return 'free';
}

/**
 * Détermine le plan effectif d'un utilisateur, en tenant compte de l'expiration.
 *
 * Règles :
 *  - plan free/basic → free ;
 *  - plan payant avec `premiumUntil` → payant seulement si l'échéance est future ;
 *  - plan payant sans `premiumUntil` (legacy) → honoré uniquement pendant la
 *    fenêtre de transition, sinon Free (voir `LEGACY_GRACE_ENV`).
 *
 * Cette fonction ne mute jamais l'utilisateur ; voir `applyExpiration`.
 */
function getEffectivePlan(user) {
  if (!user) return 'free';

  const plan = normalizePlan(user.premiumPlan);
  if (plan === 'free') return 'free';

  const now = new Date();
  if (user.premiumUntil) {
    const until = new Date(user.premiumUntil);
    return until > now ? plan : 'free';
  }

  // Plan payant sans échéance connue : toléré tant que la fenêtre legacy court.
  return isLegacyGraceActive(now) ? plan : 'free';
}

/**
 * Dérive `isPremium` de la source unique de vérité (`premiumPlan` + échéance).
 * Corrige les comptes où `isPremium` a dérivé (ex. resté true après expiration).
 */
function deriveIsPremium(user) {
  return getEffectivePlan(user) !== 'free';
}

/**
 * Aligne l'état persisté sur le plan effectif sans jamais écrire `null` :
 * un plan payant expiré (ou sorti de la fenêtre legacy) devient `free`.
 * Mute l'objet fourni et retourne `true` si une écriture est nécessaire.
 */
function applyExpiration(user) {
  if (!user) return false;

  const declared = normalizePlan(user.premiumPlan);

  if (declared === 'free') {
    // Normalise l'ancien `null` (et tout libellé inconnu) vers 'free'.
    if (user.premiumPlan !== 'free') {
      user.premiumPlan = 'free';
      user.isPremium = false;
      return true;
    }
    return false;
  }

  if (getEffectivePlan(user) !== 'free') return false;

  user.premiumPlan = 'free';
  user.isPremium = false;
  return true;
}

/**
 * Champs de plan par défaut d'un nouveau compte. Retourne un nouvel objet à
 * chaque appel pour éviter tout partage mutable.
 */
function defaultPlanFields() {
  return { isPremium: false, premiumPlan: 'free', premiumUntil: null };
}

function getEntitlements(user) {
  const planKey = getEffectivePlan(user);
  const plan = PLANS[planKey];
  const now = new Date();
  const premiumUntil = user?.premiumUntil ? new Date(user.premiumUntil) : null;
  const isTrialActive = !!premiumUntil && premiumUntil > now && (planKey === 'premium' || planKey === 'business');

  // Quota IA restant
  const dailyLimit = plan.aiDailyQuota;
  const resetAt = user?.aiRequestsResetAt ? new Date(user.aiRequestsResetAt) : null;
  const used = user?.aiRequestsToday || 0;
  const remaining = Math.max(0, dailyLimit - used);

  return {
    plan: planKey,
    isTrial: isTrialActive,
    premiumUntil: premiumUntil ? premiumUntil.toISOString() : null,
    aiDailyQuota: dailyLimit,
    aiRequestsToday: used,
    aiRequestsRemaining: remaining,
    aiResetAt: resetAt ? resetAt.toISOString() : null,
    limits: {
      savingsGoals: plan.savingsGoalsLimit,
      historyMonths: plan.historyMonths,
      devices: plan.deviceLimit,
    },
    features: {
      business_module: plan.businessModule,
      export: plan.export,
      ocr_scan: plan.ocr,
      multi_device: plan.deviceLimit > 1,
      unlimited_savings_goals: plan.savingsGoalsLimit === null,
      unlimited_history: plan.historyMonths === null,
      ai_advanced: plan.advancedDecision,
      advanced_decision: plan.advancedDecision,
      advanced_prediction: plan.advancedPrediction,
      collaboration: plan.collaboration,
      business_workspace: plan.businessWorkspace,
      ai_per_space: plan.aiPerSpace,
    },
    prices: {
      monthly: plan.priceMonthly,
      annual: plan.priceYearly,
    },
  };
}

function hasFeature(user, feature) {
  const ent = getEntitlements(user);
  return !!ent.features[feature];
}

function hasMinPlan(user, minPlan) {
  const plan = getEffectivePlan(user);
  return PLAN_ORDER[plan] >= PLAN_ORDER[minPlan];
}

module.exports = {
  PLANS,
  PLAN_ORDER,
  normalizePlan,
  getEffectivePlan,
  deriveIsPremium,
  applyExpiration,
  defaultPlanFields,
  getEntitlements,
  hasFeature,
  hasMinPlan,
};