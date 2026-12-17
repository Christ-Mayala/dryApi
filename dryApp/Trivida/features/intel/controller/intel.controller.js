const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/trivida/intel/profile
// Retourne l'IntelProfile de l'utilisateur connecté
// ─────────────────────────────────────────────────────────────────────────────
exports.getProfile = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const user = await User.findById(req.user._id).select('intelProfile').lean();

  if (!user) throw httpError('Utilisateur introuvable', 404);

  return sendResponse(
    res,
    user.intelProfile || null,
    'Profil Intel récupéré'
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/trivida/intel/profile
// Crée ou met à jour l'IntelProfile de l'utilisateur connecté
// ─────────────────────────────────────────────────────────────────────────────
exports.upsertProfile = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const { mainGoal, blockers, monthlyTargetAmount, habits } = req.body;

  // Validation obligatoire
  if (!mainGoal) {
    throw httpError('Le champ mainGoal est obligatoire', 400);
  }
  if (monthlyTargetAmount === undefined || monthlyTargetAmount === null) {
    throw httpError('Le champ monthlyTargetAmount est obligatoire', 400);
  }
  if (typeof monthlyTargetAmount !== 'number' || monthlyTargetAmount <= 0) {
    throw httpError('monthlyTargetAmount doit être un nombre positif supérieur à 0', 400);
  }

  const validGoals = ['maison', 'voiture', 'voyage', 'entreprise', 'emploi', 'etudes', 'famille', 'sante', 'investir', 'custom', 'general'];
  if (!validGoals.includes(mainGoal)) {
    throw httpError(`mainGoal invalide. Valeurs acceptées : ${validGoals.join(', ')}`, 400);
  }

  const intelProfile = {
    mainGoal,
    blockers: Array.isArray(blockers) ? blockers : [],
    monthlyTargetAmount,
    habits: Array.isArray(habits) ? habits : [],
    updatedAt: new Date(),
  };

  // Récupérer le profil existant pour conserver createdAt
  const existing = await User.findById(req.user._id).select('intelProfile').lean();
  if (existing?.intelProfile?.createdAt) {
    intelProfile.createdAt = existing.intelProfile.createdAt;
  } else {
    intelProfile.createdAt = new Date();
  }

  // Mise à jour atomique sur le champ intelProfile embedded
  const updated = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { intelProfile } },
    { new: true, select: 'intelProfile' }
  );

  if (!updated) throw httpError('Utilisateur introuvable', 404);

  return sendResponse(res, updated.intelProfile, 'Profil Intel mis à jour');
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/trivida/intel/preferences
// Pays, devise, budget mensuel et badges de l'utilisateur connecté.
// Ces données servent à restaurer le profil sur un nouveau téléphone.
// ─────────────────────────────────────────────────────────────────────────────
exports.getPreferences = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const user = await User.findById(req.user._id).select('preferences badges').lean();

  if (!user) throw httpError('Utilisateur introuvable', 404);

  return sendResponse(
    res,
    {
      country: user.preferences?.country || null,
      currency: user.preferences?.currency || null,
      monthlyBudget: user.preferences?.monthlyBudget || 0,
      badges: user.badges || [],
    },
    'Préférences récupérées'
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/trivida/intel/preferences
// Met à jour partiellement les préférences. Les badges sont FUSIONNÉS : une
// liste partielle envoyée par un appareil n'efface jamais ceux d'un autre.
// ─────────────────────────────────────────────────────────────────────────────
exports.upsertPreferences = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const { country, currency, monthlyBudget, badges } = req.body || {};
  const updates = {};

  if (typeof country === 'string' && country.trim()) {
    updates['preferences.country'] = country.trim();
  }
  if (typeof currency === 'string' && currency.trim()) {
    updates['preferences.currency'] = currency.trim().toUpperCase();
  }
  if (monthlyBudget !== undefined && monthlyBudget !== null) {
    const amount = Number(monthlyBudget);
    if (!Number.isFinite(amount) || amount < 0) {
      throw httpError('monthlyBudget doit être un nombre positif ou nul', 400);
    }
    updates['preferences.monthlyBudget'] = amount;
  }

  if (Array.isArray(badges)) {
    const existing = await User.findById(req.user._id).select('badges').lean();
    const byId = new Map();
    for (const badge of [...(existing?.badges || []), ...badges]) {
      const id = typeof badge === 'string' ? badge : badge?.id;
      if (!id) continue;
      const previous = byId.get(id) || {};
      byId.set(id, {
        id: String(id),
        earnedAt: Number(badge?.earnedAt || previous.earnedAt || 0),
        lostAt: Number(badge?.lostAt || previous.lostAt || 0),
      });
    }
    updates.badges = [...byId.values()];
  }

  if (Object.keys(updates).length === 0) {
    throw httpError('Aucune donnée à mettre à jour', 400);
  }

  const updated = await User.findByIdAndUpdate(
    req.user._id,
    { $set: updates },
    { new: true, select: 'preferences badges' }
  );

  if (!updated) throw httpError('Utilisateur introuvable', 404);

  return sendResponse(
    res,
    {
      country: updated.preferences?.country || null,
      currency: updated.preferences?.currency || null,
      monthlyBudget: updated.preferences?.monthlyBudget || 0,
      badges: updated.badges || [],
    },
    'Préférences enregistrées'
  );
});
