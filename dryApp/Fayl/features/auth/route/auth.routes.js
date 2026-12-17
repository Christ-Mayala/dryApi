const express = require('express');
const router = express.Router();
const authLimiter = require('../../../../../dry/middlewares/protection/authRateLimit');
const { createRateLimiter } = require('../../../../../dry/middlewares/protection/distributedRateLimiter');
const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const controller = require('../controller/auth.controller');

// Limiteur dedie aux emails (verification, renvoi, mot de passe oublie) :
// evite qu'un utilisateur soit bloque par le quota serre de connexion.
const emailLimiter = createRateLimiter({
  name: 'fayl-email',
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 20 : 60,
  message: {
    success: false,
    message: 'Trop de demandes d’email, veuillez réessayer dans quelques minutes.',
  },
});

router.post('/inscription', authLimiter, controller.register);
router.post('/connexion', authLimiter, controller.login);
router.post('/rafraichir', controller.refresh);
router.post('/deconnexion', protect, controller.logout);
router.get('/moi', protect, controller.me);

// Verification d'email et mot de passe oublie (emails Brevo)
router.post('/verifier-email', emailLimiter, controller.verifierEmail);
router.get('/verifier-email', emailLimiter, controller.verifierEmail);
router.post('/renvoyer-verification', emailLimiter, controller.renvoyerVerification);
router.post('/mot-de-passe-oublie', emailLimiter, controller.motDePasseOublie);
router.post('/reinitialiser-mot-de-passe', emailLimiter, controller.reinitialiserMotDePasse);

// Alias anglais
router.post('/register', authLimiter, controller.register);
router.post('/login', authLimiter, controller.login);
router.post('/verify-email', emailLimiter, controller.verifierEmail);
router.post('/resend-verification', emailLimiter, controller.renvoyerVerification);
router.post('/forgot-password', emailLimiter, controller.motDePasseOublie);
router.post('/reset-password', emailLimiter, controller.reinitialiserMotDePasse);

module.exports = router;
