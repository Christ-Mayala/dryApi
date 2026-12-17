const sendResponse = require('../../../../../dry/utils/http/response');
const { hasFeature, hasMinPlan, getEffectivePlan } = require('../entitlements.registry');

/**
 * Exige une fonctionnalité (ex: 'business_module', 'export').
 */
function requireFeature(feature) {
  return (req, res, next) => {
    if (!req.user) return sendResponse(res, null, 'Non authentifié', false, undefined, 401);
    if (!hasFeature(req.user, feature)) {
      return sendResponse(res, { feature, requiredPlan: 'premium' }, 'Fonctionnalité réservée à un abonnement supérieur', false, undefined, 403);
    }
    next();
  };
}

/**
 * Exige un plan minimum ('premium' ou 'business').
 */
function requirePlan(minPlan) {
  return (req, res, next) => {
    if (!req.user) return sendResponse(res, null, 'Non authentifié', false, undefined, 401);
    if (!hasMinPlan(req.user, minPlan)) {
      return sendResponse(res, { plan: getEffectivePlan(req.user), required: minPlan }, 'Abonnement insuffisant', false, undefined, 403);
    }
    next();
  };
}

module.exports = { requireFeature, requirePlan };