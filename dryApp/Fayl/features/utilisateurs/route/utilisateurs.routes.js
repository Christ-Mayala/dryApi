const express = require('express');
const router = express.Router();
const asyncHandler = require('express-async-handler');
const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const sanitizeUser = require('../../../../../dry/utils/auth/sanitizeUser');

const THEMES = ['clair', 'sombre', 'auto'];
const LANGUES = ['fr'];

router.get(
  '/moi',
  protect,
  asyncHandler(async (req, res) => {
    sendResponse(res, sanitizeUser(req.user), 'Profil utilisateur');
  })
);

router.patch(
  '/moi',
  protect,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const updates = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) throw httpError('Le nom est obligatoire', 400);
      updates.name = name;
      updates.nom = name;
    }

    const prefs = body.preferences;
    if (prefs && typeof prefs === 'object') {
      if (prefs.theme !== undefined) {
        if (!THEMES.includes(prefs.theme)) throw httpError('Theme invalide', 400);
        updates['preferences.theme'] = prefs.theme;
      }
      if (prefs.langue !== undefined) {
        if (!LANGUES.includes(prefs.langue)) throw httpError('Langue invalide', 400);
        updates['preferences.langue'] = prefs.langue;
      }
      if (prefs.reglagesDefaut && typeof prefs.reglagesDefaut === 'object' && !Array.isArray(prefs.reglagesDefaut)) {
        const safe = {};
        let count = 0;
        for (const [key, value] of Object.entries(prefs.reglagesDefaut)) {
          if (!/^[a-zA-Z0-9_]{1,40}$/.test(key)) continue;
          if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean' && value !== null) continue;
          if (count >= 20) break;
          safe[key] = value;
          count += 1;
        }
        updates['preferences.reglagesDefaut'] = safe;
      }
    }

    const User = req.getModel('User');
    const updated = await User.findByIdAndUpdate(
      req.user._id,
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!updated) throw httpError('Utilisateur introuvable', 404);
    sendResponse(res, sanitizeUser(updated), 'Profil mis a jour');
  })
);

module.exports = router;
