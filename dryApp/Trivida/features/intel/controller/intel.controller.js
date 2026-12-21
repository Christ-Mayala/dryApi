const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const { encryptSecret, decryptSecret } = require('../utils/preferencesCrypto');

// Champs "profil" renvoyés au propriétaire du compte (jamais à un autre user).
function buildPreferencesPayload(user) {
  return {
    country: user.preferences?.country || null,
    currency: user.preferences?.currency || null,
    monthlyBudget: user.preferences?.monthlyBudget || 0,
    language: user.preferences?.language || 'fr',
    theme: user.preferences?.theme || 'auto',
    notifications: user.preferences?.notifications !== false,
    badges: user.badges || [],
    hasApiKey: !!user.apiKeyEnc,
    // La clé n'est déchiffrée que pour son propriétaire authentifié.
    apiKey: decryptSecret(user.apiKeyEnc),
    stats: {
      streak: Number(user.intelProfile?.streak) || 0,
      healthScore: Number(user.intelProfile?.healthScore) || 0,
      lastStreakMilestone: Number(user.intelProfile?.lastStreakMilestone) || 0,
      lastInsightAt: user.intelProfile?.lastInsightAt || null,
    },
  };
}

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

  // Récupérer le profil existant pour conserver createdAt et les stats non fournies
  const existing = await User.findById(req.user._id).select('intelProfile').lean();
  const prev = existing?.intelProfile || {};

  const intelProfile = {
    mainGoal,
    blockers: Array.isArray(blockers) ? blockers : [],
    monthlyTargetAmount,
    habits: Array.isArray(habits) ? habits : [],
    healthScore: Number.isFinite(Number(req.body.healthScore))
      ? Number(req.body.healthScore)
      : Number(prev.healthScore) || 0,
    streak: Number.isFinite(Number(req.body.streak))
      ? Number(req.body.streak)
      : Number(prev.streak) || 0,
    lastStreakMilestone: Number.isFinite(Number(req.body.lastStreakMilestone))
      ? Number(req.body.lastStreakMilestone)
      : Number(prev.lastStreakMilestone) || 0,
    lastInsightAt: req.body.lastInsightAt
      ? new Date(req.body.lastInsightAt)
      : prev.lastInsightAt || null,
    createdAt: prev.createdAt || new Date(),
    updatedAt: new Date(),
  };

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
// Pays, devise, budget mensuel, badges, clé API et stats de l'utilisateur
// connecté. Ces données servent à restaurer le profil sur un nouveau téléphone.
// ─────────────────────────────────────────────────────────────────────────────
exports.getPreferences = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const user = await User.findById(req.user._id)
    .select('+apiKeyEnc preferences badges intelProfile')
    .lean();

  if (!user) throw httpError('Utilisateur introuvable', 404);

  // Version de l'app installée (en-tête X-App-Version) : sert à cibler les
  // relances « mettre à jour l'app » depuis l'admin. Une seule écriture quand
  // la version change.
  const reqHeaders = (req && req.headers) || {};
  const headerVersion = String(reqHeaders['x-app-version'] || '').trim().slice(0, 20);
  if (headerVersion && headerVersion !== user.appVersion && /^\d+\.\d+\.\d+/.test(headerVersion)) {
    User.updateOne(
      { _id: req.user._id },
      { $set: { appVersion: headerVersion, appVersionAt: new Date() } }
    ).catch(() => {});
  }

  return sendResponse(res, buildPreferencesPayload(user), 'Préférences récupérées');
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/trivida/intel/preferences
// Met à jour partiellement les préférences. Les badges sont FUSIONNÉS : une
// liste partielle envoyée par un appareil n'efface jamais ceux d'un autre.
// La clé API est chiffrée au repos (AES-256-GCM).
// ─────────────────────────────────────────────────────────────────────────────
exports.upsertPreferences = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const { country, currency, monthlyBudget, badges, language, theme, notifications, apiKey, stats } = req.body || {};
  const updates = {};
  const unset = {};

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
  if (typeof language === 'string' && language.trim()) {
    updates['preferences.language'] = language.trim().slice(0, 10);
  }
  if (typeof theme === 'string' && ['light', 'dark', 'auto'].includes(theme)) {
    updates['preferences.theme'] = theme;
  }
  if (typeof notifications === 'boolean') {
    updates['preferences.notifications'] = notifications;
  }

  // Clé API personnelle : chaîne non vide = enregistrer (chiffrée), chaîne
  // vide ou null = effacer.
  if (apiKey !== undefined && apiKey !== null) {
    if (typeof apiKey !== 'string') {
      throw httpError('apiKey doit être une chaîne', 400);
    }
    const trimmed = apiKey.trim();
    if (trimmed.length === 0) {
      unset.apiKeyEnc = 1;
    } else if (trimmed.length > 500) {
      throw httpError('apiKey trop longue', 400);
    } else {
      updates.apiKeyEnc = encryptSecret(trimmed);
    }
  }

  if (stats && typeof stats === 'object') {
    const streak = Number(stats.streak);
    if (Number.isFinite(streak) && streak >= 0) updates['intelProfile.streak'] = streak;
    const healthScore = Number(stats.healthScore);
    if (Number.isFinite(healthScore) && healthScore >= 0) updates['intelProfile.healthScore'] = Math.min(100, healthScore);
    const milestone = Number(stats.lastStreakMilestone);
    if (Number.isFinite(milestone) && milestone >= 0) updates['intelProfile.lastStreakMilestone'] = milestone;
    if (stats.lastInsightAt) {
      const d = new Date(stats.lastInsightAt);
      if (!Number.isNaN(d.getTime())) updates['intelProfile.lastInsightAt'] = d;
    }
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

  const hasUpdates = Object.keys(updates).length > 0;
  if (!hasUpdates && Object.keys(unset).length === 0) {
    throw httpError('Aucune donnée à mettre à jour', 400);
  }

  const updateDoc = {};
  if (hasUpdates) updateDoc.$set = updates;
  if (Object.keys(unset).length > 0) updateDoc.$unset = unset;

  await User.findByIdAndUpdate(req.user._id, updateDoc);

  const updated = await User.findById(req.user._id)
    .select('+apiKeyEnc preferences badges intelProfile')
    .lean();

  if (!updated) throw httpError('Utilisateur introuvable', 404);

  return sendResponse(res, buildPreferencesPayload(updated), 'Préférences enregistrées');
});
