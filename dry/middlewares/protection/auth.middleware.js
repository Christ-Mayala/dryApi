const asyncHandler = require('express-async-handler');
const { verifyToken } = require('../../utils/auth/jwt.util');
const getModel = require('../../core/factories/modelFactory');
// Mise a jour chemin response (On remonte de middlewares/protection -> middlewares -> dry -> utils)
const sendResponse = require('../../utils/http/response');

const getTokenFromRequest = (req, allowQuery = false) => {
    // 1. Chercher dans le header Authorization (Bearer token) en priorité
    // C'est le plus fiable car il est envoyé explicitement par le frontend (Dual-mode)
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        return req.headers.authorization.split(' ')[1];
    }
    // 2. Fallback sur les cookies (HttpOnly)
    if (req.cookies && req.cookies.jwt) {
        return req.cookies.jwt;
    }
    // 3. Fallback sur la query (si explicitement autorisé)
    if (allowQuery && req.query && typeof req.query.token === 'string') {
        return req.query.token;
    }
    return null;
};

const resolveUserFromToken = async (req, res, token) => {
    try {
        const decoded = verifyToken(token);

        // Utiliser req.getModel si disponible (contexte multi-tenant)
        // Sinon fallback sur getModel avec l'appName de la requête ou 'Trivida' par défaut
        let User;
        if (typeof req.getModel === 'function') {
            User = req.getModel('User');
        } else {
            const appName = req.appName || 'Trivida';
            console.warn(`[protect] req.getModel non injecté pour ${req.originalUrl} — fallback sur getModel('${appName}')`);
            User = getModel(appName, 'User');
        }

        req.user = await User.findById(decoded.id).select('-password');

        if (!req.user) return sendResponse(res, null, 'Utilisateur introuvable', false, undefined, 401);
        
        // 🔥 Auto-expiration du mode Premium — ne JAMAIS écrire `premiumPlan = null`.
        // Trivida normalise vers 'free' via sa source de vérité (A8).
        if ((req.appName || 'Trivida') === 'Trivida') {
            const { applyExpiration } = require('../../../dryApp/Trivida/features/auth/entitlements.registry');
            if (applyExpiration(req.user) && typeof req.user.save === 'function') {
                await req.user.save();
            }
        } else if (req.user.isPremium && req.user.premiumUntil && req.user.premiumUntil < new Date()) {
            req.user.isPremium = false;
            if (req.user.premiumPlan !== undefined) req.user.premiumPlan = 'free';
            if (typeof req.user.save === 'function') {
                await req.user.save();
            }
        }

        if (req.user.status === 'deleted' || req.user.status === 'banned') {
            return sendResponse(res, null, 'Compte désactivé', false, undefined, 403);
        }

        // NOVA : les droits sont locaux à chaque espace de travail. On charge
        // toutes les appartenances actives du compte ; l'ACL choisit ensuite
        // celle du workspace courant (en-tête `X-Workspace-Id`). Aucune donnée
        // n'est déduite du rôle global DRY ni des anciens champs novaRole.
        if (req.appName === 'Nova' && typeof req.getModel === 'function') {
            try {
                const Membre = req.getModel('Membre');
                req.novaMembres = await Membre.find({
                    deletedAt: null,
                    status: { $ne: 'deleted' },
                    $or: [
                        { utilisateurId: req.user._id },
                        { utilisateurId: { $exists: false }, email: String(req.user.email || '').toLowerCase() },
                    ],
                }).select('workspaceId role permissions espaceIds').lean();
            } catch (e) {
                // Fail-closed : une panne de lecture des appartenances ne doit
                // jamais accorder de privilège. L'erreur est journalisée.
                req.novaMembres = [];
                console.warn(`[protect] Chargement des appartenances NOVA impossible : ${e.message}`);
            }
        }

        return true;
    } catch (err) {
        return sendResponse(res, null, 'Non autorisé, token invalide', false, undefined, 401);
    }
};

const protect = asyncHandler(async (req, res, next) => {
    const token = getTokenFromRequest(req, false);
    if (!token) return sendResponse(res, null, 'Non autorisé, aucun token fourni', false, undefined, 401);

    const ok = await resolveUserFromToken(req, res, token);
    if (ok === true) next();
});

// Query token désactivé — le token en URL apparaît dans les logs serveur/proxy (risque sécurité)
// Utiliser le header Authorization: Bearer <token> à la place
const protectWithQueryToken = protect;

const authorize = (...roles) => {
    return (req, res, next) => {
        if (!req.user) return sendResponse(res, null, 'Non authentifié', false, undefined, 401);
        if (!roles.includes(req.user.role)) {
            return sendResponse(res, null, `Rôle '${req.user.role}' non autorisé`, false, undefined, 403);
        }
        next();
    };
};

module.exports = { protect, protectWithQueryToken, authorize };
