const express = require('express');
const multer = require('multer');
const router = express.Router();

// 1. Import des contrôleurs (login, register, profil)
const { login, register, getMe, updateMe, changePassword, requestPasswordReset, verifyResetCode, resetPassword, refresh, logout } = require('./auth.controller');
const { getAiQuota, consumeAiRequest } = require('./aiQuota.controller');
const entitlementsController = require('../../../dryApp/Trivida/features/auth/controller/entitlements.controller');


const upload = require('../../services/cloudinary/cloudinary.service');
const sendResponse = require('../../utils/http/response');

// 2. Import du middleware d'auth et du rate limit spécifique
const { protect } = require('../../middlewares/protection/auth.middleware');
const authLimiter = require('../../middlewares/protection/authRateLimit');
const { withAudit } = require('../../middlewares/audit');

/**
 * Enveloppe multer pour renvoyer les erreurs de televersement d'avatar en JSON
 * clair (400) au lieu de laisser remonter une erreur non geree (500).
 */
const televerserAvatar = (req, res, next) => {
  upload.single('avatar')(req, res, (erreur) => {
    if (!erreur) return next();

    if (erreur instanceof multer.MulterError && erreur.code === 'LIMIT_FILE_SIZE') {
      return sendResponse(
        res,
        null,
        "L'image de profil depasse la taille maximale autorisee (10 Mo).",
        false,
        undefined,
        400
      );
    }

    return sendResponse(
      res,
      null,
      erreur.message || "Echec du televersement de l'image de profil.",
      false,
      undefined,
      400
    );
  });
};

// --- ROUTES ---

// Authentification (protégées par un rate-limit spécifique)
router.post('/login', authLimiter, login);
router.post('/register', authLimiter, register);
router.post('/refresh', refresh);
router.post('/logout', protect, withAudit('LOGOUT'), logout);

// Profil (protégé par JWT, utilisé par le frontend pour recharger la session)
router.get('/profile', protect, withAudit('GET_PROFILE'), getMe);
router.patch('/profile', protect, withAudit('UPDATE_PROFILE'), televerserAvatar, updateMe);

// Changement de mot de passe (protégé)
router.patch('/password', protect, withAudit('CHANGE_PASSWORD'), changePassword);

// Réinitialisation de mot de passe (publique)
// SECURITE : /verify vérifie un code a 6 chiffres (~900k combinaisons) contre
// la base — sans rate-limit, ce endpoint était brute-forçable sans aucune
// limite (contrairement a /request et /reset, deja proteges). authLimiter
// ajouté pour fermer ce trou, sans changer le format de code ni casser les
// clients existants qui appellent deja cette route.
router.post('/password-reset/request', authLimiter, requestPasswordReset);
router.post('/password-reset/verify', authLimiter, verifyResetCode);
router.post('/password-reset/reset', authLimiter, resetPassword);


// IA Quota (protege par JWT + audit)
router.get('/ai-quota', protect, withAudit('TRIVIDA_AI_QUOTA'), getAiQuota);

// Droits effectifs (source de vérité backend)
router.get('/entitlements', protect, withAudit('TRIVIDA_ENTITLEMENTS'), entitlementsController.getEntitlements);
router.post('/ai-request', protect, withAudit('TRIVIDA_AI_REQUEST'), consumeAiRequest);

// REMOVED: exposition de FREELLM_API_KEY (fuite de secret). IA globale via proxy /api/v1/trivida/ai/chat.

// Historique des paiements
router.get('/payments', protect, async (req, res) => {
  try {
    const User = req.getModel('User');
    const user = await User.findById(req.user._id).select('paymentHistory').lean();
    const history = (user?.paymentHistory || []).slice().reverse(); // plus récent en premier
    const sendResponse = require('../../utils/http/response');
    sendResponse(res, history, 'Historique des paiements');
  } catch (err) {
    const sendResponse = require('../../utils/http/response');
    sendResponse(res, null, 'Erreur serveur', false, undefined, 500);
  }
});


module.exports = router;
