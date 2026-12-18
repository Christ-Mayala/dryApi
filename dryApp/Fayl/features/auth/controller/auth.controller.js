const crypto = require('crypto');
const asyncHandler = require('express-async-handler');
const { signAccessToken, signRefreshToken, verifyRefreshToken, hashToken } = require('../../../../../dry/utils/auth/jwt.util');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const sanitizeUser = require('../../../../../dry/utils/auth/sanitizeUser');
const logger = require('../../../../../dry/utils/logging/logger');
const faylEmail = require('../services/faylEmail.service');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERIF_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;
const RESET_MAX_ATTEMPTS = 5;
// Message generique : ne revele jamais si un email existe.
const MSG_RESET_GENERIQUE = 'Si cet email correspond à un compte Fayl, un code de réinitialisation vient d’être envoyé.';

const issueTokens = async (User, user) => {
  const token = signAccessToken(user._id);
  const refreshToken = signRefreshToken(user._id);
  const hashed = hashToken(refreshToken);
  await User.updateOne({ _id: user._id }, { $push: { refreshTokens: { $each: [hashed], $slice: -10 } } });
  return { token, refreshToken };
};

const envoyerVerification = async (user, token, origin) => {
  try {
    await faylEmail.sendVerificationEmail({ email: user.email, name: user.name, token, origin });
    return true;
  } catch (error) {
    logger(`Fayl: email de verification non envoye a ${user.email}: ${error.message}`, 'error');
    return false;
  }
};

exports.register = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const name = String(req.body?.name || req.body?.nom || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (!name) throw httpError('Le nom est obligatoire', 400);
  if (!EMAIL_RE.test(email)) throw httpError('Email invalide', 400);
  if (password.length < 8) throw httpError('Le mot de passe doit contenir au moins 8 caracteres', 400);

  const exists = await User.findOne({ email });
  if (exists) throw httpError('Cet email est deja utilise', 409);

  const token = crypto.randomBytes(24).toString('hex');
  const user = await User.create({
    name,
    nom: name,
    email,
    password,
    role: 'user',
    emailVerified: false,
    emailVerificationToken: hashToken(token),
    emailVerificationExpires: new Date(Date.now() + VERIF_TTL_MS),
  });

  const emailEnvoye = await envoyerVerification(user, token, req.get('origin') || req.headers.origin);
  const userData = sanitizeUser(user);
  sendResponse(
    res,
    { user: userData, emailEnvoye },
    emailEnvoye ? 'Compte cree. Verifie ton adresse email.' : 'Compte cree. Envoi de l’email de verification impossible pour le moment.',
    true,
    undefined,
    201
  );
});

exports.login = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (!email || !password) throw httpError('Email et mot de passe requis', 400);

  const user = await User.findOne({ email }).select('+password +loginAttempts +lockUntil');
  if (!user) {
    await new Promise((r) => setTimeout(r, 300));
    throw httpError('Identifiants invalides', 401);
  }
  if (user.lockUntil && user.lockUntil > Date.now()) {
    throw httpError('Compte temporairement verrouille. Reessayez plus tard.', 423);
  }
  const ok = await user.matchPassword(password);
  if (!ok) {
    await user.incLoginAttempts();
    throw httpError('Identifiants invalides', 401);
  }
  if (user.emailVerified === false) {
    throw httpError(
      'Confirme ton adresse email avant de te connecter. Ouvre le lien recu par email ou demande un nouvel envoi.',
      403,
      'EMAIL_NON_VERIFIE'
    );
  }

  await User.updateOne(
    { _id: user._id },
    { $set: { loginAttempts: 0, lastLogin: Date.now() }, $unset: { lockUntil: 1 } }
  );
  const tokens = await issueTokens(User, user);
  const userData = sanitizeUser(user);
  sendResponse(res, { user: userData, ...tokens }, 'Connexion reussie');
});

exports.verifierEmail = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const token = String(req.body?.token || req.query?.token || '').trim();
  if (!token) throw httpError('Lien de verification invalide', 400);

  const user = await User.findOne({
    emailVerificationToken: hashToken(token),
    emailVerificationExpires: { $gt: new Date() },
  }).select('+emailVerificationToken +emailVerificationExpires');
  if (!user) throw httpError('Lien de verification invalide ou expire. Demande un nouvel email.', 400);

  user.emailVerified = true;
  user.emailVerificationToken = undefined;
  user.emailVerificationExpires = undefined;
  await user.save();

  sendResponse(res, sanitizeUser(user), 'Adresse email confirmee. Tu peux te connecter.');
});

exports.renvoyerVerification = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw httpError('Email invalide', 400);

  const user = await User.findOne({ email });
  if (user && user.emailVerified !== true) {
    const token = crypto.randomBytes(24).toString('hex');
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          emailVerified: false,
          emailVerificationToken: hashToken(token),
          emailVerificationExpires: new Date(Date.now() + VERIF_TTL_MS),
        },
      }
    );
    await envoyerVerification(user, token, req.get('origin') || req.headers.origin);
  }
  sendResponse(res, { email }, 'Si ce compte existe et n’est pas encore verifie, un nouvel email vient d’etre envoye.');
});

exports.motDePasseOublie = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw httpError('Email invalide', 400);

  const user = await User.findOne({ email });
  if (user) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          faylResetCode: hashToken(code),
          faylResetCodeExpires: new Date(Date.now() + RESET_TTL_MS),
          faylResetAttempts: 0,
        },
      }
    );
    try {
      await faylEmail.sendPasswordResetEmail({ email: user.email, name: user.name, code, origin: req.get('origin') || req.headers.origin });
    } catch (error) {
      logger(`Fayl: email de reinitialisation non envoye a ${user.email}: ${error.message}`, 'error');
    }
  }
  sendResponse(res, { email }, MSG_RESET_GENERIQUE);
});

exports.reinitialiserMotDePasse = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const password = String(req.body?.password || req.body?.nouveauMotDePasse || '');

  if (!EMAIL_RE.test(email)) throw httpError('Email invalide', 400);
  if (!/^\d{6}$/.test(code)) throw httpError('Code de reinitialisation invalide (6 chiffres).', 400);
  if (password.length < 8) throw httpError('Le mot de passe doit contenir au moins 8 caracteres', 400);

  const user = await User.findOne({ email }).select('+faylResetCode +faylResetCodeExpires +faylResetAttempts');
  const expire = !user?.faylResetCode || !user?.faylResetCodeExpires || new Date(user.faylResetCodeExpires) < new Date();
  if (!user || expire) throw httpError('Code invalide ou expire. Demande un nouveau code.', 400);
  if ((user.faylResetAttempts || 0) >= RESET_MAX_ATTEMPTS) {
    await User.updateOne({ _id: user._id }, { $unset: { faylResetCode: 1, faylResetCodeExpires: 1, faylResetAttempts: 1 } });
    throw httpError('Trop de tentatives. Demande un nouveau code.', 429);
  }
  if (hashToken(code) !== user.faylResetCode) {
    await User.updateOne({ _id: user._id }, { $inc: { faylResetAttempts: 1 } });
    const restantes = RESET_MAX_ATTEMPTS - ((user.faylResetAttempts || 0) + 1);
    throw httpError(`Code invalide. ${Math.max(0, restantes)} tentative(s) restante(s).`, 400);
  }

  user.password = password;
  user.passwordChangedAt = new Date();
  user.faylResetCode = undefined;
  user.faylResetCodeExpires = undefined;
  user.faylResetAttempts = 0;
  user.emailVerified = true;
  user.refreshTokens = [];
  await user.save();

  await faylEmail.sendPasswordChangedEmail({ email: user.email, name: user.name, origin: req.get('origin') || req.headers.origin });
  sendResponse(res, { email: user.email }, 'Mot de passe modifie. Tu peux te connecter.');
});

exports.refresh = asyncHandler(async (req, res) => {
  const refreshToken = String(req.body?.refreshToken || '');
  if (!refreshToken) throw httpError('Jeton de rafraichissement manquant', 400);

  let decoded;
  try {
    decoded = verifyRefreshToken(refreshToken);
  } catch (e) {
    throw httpError('Session expiree', 401);
  }

  const User = req.getModel('User');
  const user = await User.findById(decoded.id).select('+refreshTokens');
  if (!user) throw httpError('Utilisateur introuvable', 404);

  const hashed = hashToken(refreshToken);
  if (!user.refreshTokens || !user.refreshTokens.includes(hashed)) {
    throw httpError('Session invalide', 401);
  }

  const token = signAccessToken(user._id);
  const newRefresh = signRefreshToken(user._id);
  const newHashed = hashToken(newRefresh);
  await User.updateOne({ _id: user._id }, { $pull: { refreshTokens: hashed } });
  await User.updateOne({ _id: user._id }, { $push: { refreshTokens: { $each: [newHashed], $slice: -10 } } });

  sendResponse(res, { token, refreshToken: newRefresh }, 'Session renouvelee');
});

exports.logout = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  await User.updateOne({ _id: req.user._id }, { $set: { refreshTokens: [] } });
  sendResponse(res, null, 'Deconnexion reussie');
});

exports.me = asyncHandler(async (req, res) => {
  sendResponse(res, sanitizeUser(req.user), 'Profil utilisateur');
});
