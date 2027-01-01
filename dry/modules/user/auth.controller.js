const asyncHandler = require('express-async-handler');
const { signAccessToken, signRefreshToken, verifyToken, verifyRefreshToken, hashToken } = require('../../utils/auth/jwt.util');
const crypto = require('crypto');
const sendResponse = require('../../utils/http/response');
const emailService = require('../../services/auth/email.service');
const config = require('../../../config/database');
const { httpError } = require('../../utils/http/httpError');
const sanitizeUser = require('../../utils/auth/sanitizeUser');

// --- LOGIN ---
exports.login = asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const User = req.getModel('User'); // Modèle Dynamique

    const user = await User.findOne({ email }).select('+password +loginAttempts +lockUntil +refreshTokens');

    if (!user) {
        // Anti-timing attack
        await new Promise(resolve => setTimeout(resolve, 500));
        throw httpError('Identifiants invalides', 401);
    }

    // Vérif Verrouillage — les admins ne sont PAS exemptés : un compte admin
    // compromis a un impact bien plus grand qu'un compte utilisateur normal,
    // il doit au moins avoir la même protection anti brute-force.
    if (user.lockUntil && user.lockUntil > Date.now()) {
        throw httpError('Compte temporairement verrouillé. Trop de tentatives.', 423);
    }

    // Vérif Password
    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
        await user.incLoginAttempts();
        throw httpError('Identifiants invalides', 401);
    }

    // Reset tentatives
    await user.constructor.updateOne(
        { _id: user._id },
        { $set: { loginAttempts: 0, lastLogin: Date.now(), lastIp: req.ip }, $unset: { lockUntil: 1 } }
    );

    const token = signAccessToken(user._id);
    const refreshToken = signRefreshToken(user._id);
    const hashedRt = hashToken(refreshToken);

    // Stockage du RT haché
    if (!user.refreshTokens) user.refreshTokens = [];
    user.refreshTokens.push(hashedRt);
    if (user.refreshTokens.length > 10) {
        user.refreshTokens = user.refreshTokens.slice(-10);
    }
    await user.save();
    
    // Nettoyage user pour réponse (liste des champs interdits centralisée dans
    // sanitizeUser : `toObject()` ne passe pas par le transform de `toJSON`).
    const userData = sanitizeUser(user);

    sendResponse(res, { token, refreshToken, user: userData }, 'Connexion réussie');  
});

// --- REGISTER ---
exports.register = asyncHandler(async (req, res) => {
    const User = req.getModel('User');

    // Vérifier si les inscriptions sont autorisées
    const settingsSchema = require('../../../dryApp/SCIM/features/admin/model/systemSettings.schema.js');
    const SystemSettings = req.getModel('SystemSettings', settingsSchema);
    const allowRegistration = await SystemSettings.findOne({ key: 'allowRegistration' });

    if (allowRegistration && allowRegistration.value === false) {
        return res.status(403).json({
            success: false,
            message: 'Les inscriptions sont temporairement désactivées sur cette plateforme.',
        });
    }

    // Liste blanche : seuls les champs d'inscription attendus sont acceptes.
    const allowed = ['name', 'nom', 'email', 'password', 'telephone'];
    const payload = {};
    for (const key of allowed) {
        if (req.body && req.body[key] !== undefined) payload[key] = req.body[key];
    }

    if (!payload.name && payload.nom) {
        payload.name = payload.nom;
    }
    if (!payload.nom && payload.name) {
        payload.nom = payload.name;
    }

    const userExists = await User.findOne({ email: payload.email });
    if (userExists) throw httpError('Cet email est déjà utilisé', 409);

    // Role et statut imposes par le serveur.
    payload.role = 'user';
    payload.status = 'active';

    // Offre de lancement : 7 jours Premium pour tous les nouveaux comptes.
    payload.isPremium = true;
    payload.premiumPlan = 'starter';
    payload.premiumUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const user = await User.create(payload);
    const token = signAccessToken(user._id);
    const refreshToken = signRefreshToken(user._id);
    const hashedRt = hashToken(refreshToken);

    // Stockage du RT haché
    user.refreshTokens = [hashedRt];
    await user.save();

    const shouldSend = (config.SEND_WELCOME_EMAIL_ON_REGISTER || 'true') === 'true';
    if (shouldSend && user?.email) {
        const appName = req.appName || config.APP_NAME || 'La STREET';
        Promise.resolve(
            emailService.sendGenericEmail({
                email: user.email,
                subject: `Bienvenue sur ${appName}`,
                html: emailService.generateWelcomeTemplate(user.name || '', appName),
            })
        ).catch(() => {});
    }
    const userData = sanitizeUser(user);
    sendResponse(res, { ...userData, token, refreshToken, user: userData }, 'Inscription réussie');
});

// --- REFRESH TOKEN ---
exports.refresh = asyncHandler(async (req, res) => {
    const { refreshToken } = req.body;
    if (!refreshToken) throw httpError('Refresh token manquant', 400);

    try {
        const decoded = verifyRefreshToken(refreshToken);
        const hashedRt = hashToken(refreshToken);
        const User = req.getModel('User');
        const user = await User.findById(decoded.id).select('+refreshTokens');

        if (!user) throw httpError('Utilisateur introuvable', 404);

        // Vérification du RT haché dans la liste
        if (!user.refreshTokens || !user.refreshTokens.includes(hashedRt)) {
            throw httpError('Refresh token invalide ou révoqué', 401);
        }

        // Rotation du token
        user.refreshTokens = user.refreshTokens.filter(t => t !== hashedRt);

        const newToken = signAccessToken(user._id);
        const newRefreshToken = signRefreshToken(user._id);
        const hashedNewRt = hashToken(newRefreshToken);

        user.refreshTokens.push(hashedNewRt);
        if (user.refreshTokens.length > 10) {
            user.refreshTokens = user.refreshTokens.slice(-10);
        }
        await user.save();

        sendResponse(res, { token: newToken, refreshToken: newRefreshToken }, 'Token rafraîchi');
    } catch (error) {
        // Préserve le statusCode s'il existe déjà (ex: httpError ci-dessus) —
        // sinon un token JWT malformé/expiré reste une erreur client (401).
        throw httpError(error.message || 'Refresh token invalide ou expiré', error.statusCode || 401);
    }
});

// --- GET ME (Profil) ---
exports.getMe = asyncHandler(async (req, res) => {
    sendResponse(res, req.user, 'Profil utilisateur');
});

// --- UPDATE ME ---
exports.updateMe = asyncHandler(async (req, res) => {
    if (!req.user?._id) throw httpError('Non autorisé', 401);

    const User = req.getModel('User');

    const body = req.body || {};
    const updates = {};

    if (body.name !== undefined) updates.name = String(body.name || '').trim();
    if (body.nom !== undefined) updates.nom = String(body.nom || '').trim();
    if (body.telephone !== undefined) updates.telephone = String(body.telephone || '').trim();
    if (body.smsMarketingOptIn !== undefined) {
        if (typeof body.smsMarketingOptIn !== 'boolean') {
            throw httpError('Le consentement SMS doit être un booléen.', 422);
        }
        updates.smsMarketingOptIn = body.smsMarketingOptIn;
        updates.smsMarketingOptInAt = body.smsMarketingOptIn ? new Date() : null;
    }
    if (body.email !== undefined) updates.email = String(body.email || '').trim();
    // Le mot de passe ne se change PAS par une simple mise à jour de profil :
    // cela permettrait à un jeton d'accès volé de changer le mot de passe sans
    // connaître l'ancien. Les flux dédiés (`/password`, reset par code) exigent
    // le mot de passe actuel ou un code envoyé par email.

    // Unicité de l'email : sans ce contrôle, deux comptes pouvaient partager
    // le même email et `login` (findOne) choisissait arbitrairement lequel
    // authentifier. On refuse donc un email déjà pris par un autre compte.
    if (updates.email && updates.email !== String(req.user.email || '').trim()) {
        const existing = await User.findOne({
            email: updates.email,
            _id: { $ne: req.user._id },
        }).select('_id').lean();
        if (existing) throw httpError('Cet email est déjà utilisé', 409);
    }

    if (req.file) {
        const url = req.file?.path || req.file?.secure_url || req.file?.url || '';
        const publicId = req.file?.filename || req.file?.public_id || '';
        if (url) updates.avatarUrl = url;
        if (publicId) updates.avatarPublicId = publicId;
    }

    const updated = await User.findByIdAndUpdate(req.user._id, { $set: updates }, { new: true, runValidators: true });
    if (!updated) throw httpError('Utilisateur introuvable', 404);

    const userData = sanitizeUser(updated);

    sendResponse(res, userData, 'Profil mis à jour');
});

// --- REQUEST PASSWORD RESET ---
exports.requestPasswordReset = asyncHandler(async (req, res) => {
    const { email } = req.body;
    const User = req.getModel('User');

    const user = await User.findOne({ email });
    if (!user) {
        // Anti-timing attack - ne pas révéler si l'email existe
        return sendResponse(res, { message: 'Si cet email existe, un code de réinitialisation a été envoyé' }, 'Code envoyé');
    }

    // Générer code de 6 chiffres
    const resetCode = crypto.randomInt(100000, 999999).toString();
    const resetCodeExpires = Date.now() + 15 * 60 * 1000; // 15 minutes

    await User.findByIdAndUpdate(user._id, {
        resetCode,
        resetCodeExpires,
        passwordChangedAt: undefined // Marquer l'ancien mot de passe comme invalide
    });

    // Envoyer email — détaché pour ne pas bloquer la réponse HTTP
    // L'email part en arrière-plan, la réponse est immédiate côté client
    const appLabel = req.appName || config.APP_NAME || 'Trivida';
    Promise.resolve(
      emailService.sendGenericEmail({
        email: user.email,
        subject: `Code de vérification — ${appLabel}`,
        html: emailService.generatePasswordResetTemplate(resetCode, appLabel),
      })
    ).catch((emailError) => {
      console.error('Erreur envoi email reset (non-bloquant):', emailError.message);
    });

    // Répondre immédiatement — même si l'email met du temps ou échoue
    sendResponse(res, { message: 'Si cet email existe, un code de réinitialisation a été envoyé' }, 'Code envoyé');
});

// --- VERIFY RESET CODE ---
exports.verifyResetCode = asyncHandler(async (req, res) => {
    const { email, code } = req.body;
    const User = req.getModel('User');

    const user = await User.findOne({ 
        email,
        resetCode: code,
        resetCodeExpires: { $gt: Date.now() }
    });

    if (!user) {
        throw httpError('Code invalide ou expiré', 400);
    }

    sendResponse(res, { valid: true }, 'Code valide');
});

// --- RESET PASSWORD ---
exports.resetPassword = asyncHandler(async (req, res) => {    // Accepte 'password' (mobile) ou 'newPassword' (ancien format)
    const newPassword = req.body.newPassword || req.body.password;
    const { email, code } = req.body;
    const User = req.getModel('User');

    if (!newPassword) {
        throw httpError('Nouveau mot de passe requis', 400);
    }

    const user = await User.findOne({ 
        email,
        resetCode: code,
        resetCodeExpires: { $gt: Date.now() }
    });

    if (!user) {
        throw httpError('Code invalide ou expiré', 400);
    }

    // Mettre à jour le mot de passe
    user.password = newPassword;
    user.resetCode = undefined;
    user.resetCodeExpires = undefined;
    user.passwordChangedAt = Date.now();
    await user.save();

    // Envoyer email confirmation — détaché pour ne pas bloquer la réponse HTTP
    const appLabel = req.appName || config.APP_NAME || 'Trivida';
    Promise.resolve(
      emailService.sendGenericEmail({
        email: user.email,
        subject: `Mot de passe mis à jour — ${appLabel}`,
        html: emailService.generatePasswordResetConfirmationTemplate(appLabel),
      })
    ).catch((emailError) => {
      console.error('Erreur envoi email confirmation (non-bloquant):', emailError.message);
    });

    sendResponse(res, { message: 'Mot de passe réinitialisé avec succès' }, 'Succès');
});

// --- CHANGE PASSWORD ---
/**
 * Prévient les administrateurs (et l'inviteur) qu'un membre invité vient
 * d'accepter l'invitation en remplaçant son mot de passe provisoire.
 * Non bloquant : toute erreur est ignorée silencieusement.
 */
async function notifierAcceptationInvitation(req, utilisateur) {
    try {
        const email = String(utilisateur?.email || '').trim().toLowerCase();
        if (!email) return;

        const Membre = req.getModel('Membre');
        const Notification = req.getModel('Notification');
        if (!Membre || !Notification) return;

        const membre = await Membre.findOne({ email }).lean();
        if (!membre) return;

        await Membre.findByIdAndUpdate(membre._id, { $set: { derniereConnexion: new Date() } });

        const admins = await Membre.find({ role: 'admin' }).lean();
        const destinataires = new Set();
        for (const admin of admins) {
            if (admin.utilisateurId) destinataires.add(String(admin.utilisateurId));
        }
        if (membre.createdBy) destinataires.add(String(membre.createdBy));
        if (destinataires.size === 0) return;

        const nom = utilisateur.name || utilisateur.nom || email;
        await Promise.all(
            [...destinataires].map((destinataireId) =>
                Notification.create({
                    destinataireId,
                    type: 'systeme',
                    titre: 'Invitation acceptée',
                    message: `${nom} a accepté l'invitation et rejoint l'espace de travail.`,
                    lu: false,
                })
            )
        );
    } catch (_) {
        // Notification non bloquante : le changement de mot de passe reste valide.
    }
}

exports.changePassword = asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    const User = req.getModel('User');

    const user = await User.findById(req.user._id).select('+password');
    if (!user) {
        throw httpError('Utilisateur introuvable', 404);
    }

    // Vérif password actuel
    const isMatch = await user.matchPassword(currentPassword);
    if (!isMatch) {
        throw httpError('Mot de passe actuel incorrect', 401);
    }

    // Invitation en attente : le premier changement de mot de passe vaut acceptation.
    const invitationEnAttente = user.mustChangePassword === true;

    // Maj password
    user.password = newPassword;
    user.passwordChangedAt = Date.now();
    // Le mot de passe provisoire est remplacé : on lève l'obligation.
    user.mustChangePassword = false;
    await user.save();

    if (invitationEnAttente) {
        await notifierAcceptationInvitation(req, user);
    }

    sendResponse(res, null, 'Mot de passe mis à jour avec succès');
});

// --- LOGOUT ---
exports.logout = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    await User.findByIdAndUpdate(req.user._id, { $set: { refreshTokens: [] } });
    sendResponse(res, null, 'Déconnexion réussie');
});
