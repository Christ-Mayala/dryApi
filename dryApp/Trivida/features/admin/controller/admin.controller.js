/**
 * Admin Controller — Trivida Admin Panel
 * 
 * Tous les endpoints du panel d'administration Trivida.
 * Protégés par protect + requireSuperAdmin.
 * 
 * Endpoints :
 *   POST /admin/login          → Authentification admin (JWT classique)
 *   GET  /admin/users           → Liste paginée des utilisateurs
 *   GET  /admin/users/:id       → Détail complet d'un utilisateur
 *   PATCH /admin/users/:id/status → Activer / suspendre / supprimer
 *   PATCH /admin/users/:id/plan   → Changer le plan premium
 *   GET  /admin/stats/overview    → KPIs globaux
 *   GET  /admin/stats/growth      → Courbe d'inscriptions
 *   GET  /admin/stats/sync        → Volume sync + erreurs
 *   GET  /admin/stats/ai          → Consommation IA
 *   GET  /admin/stats/revenue     → Revenus estimés
 *   GET  /admin/stats/entities    → Entités créées (transactions, dettes, etc.)
 *   GET  /admin/logs              → Journal d'audit admin
 */
const asyncHandler = require('express-async-handler');
const crypto = require('crypto');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const { verifyToken } = require('../../../../../dry/utils/auth/jwt.util');

// ─── IMPORTS DES SCHÉMAS TRIVIDA ─────────────────────────────────────────────
const TransactionSchema     = require('../../transaction/model/transaction.schema');
const CustomerSchema        = require('../../customer/model/customer.schema');
const ActivitySchema        = require('../../activity/model/activity.schema');
const DebtSchema            = require('../../debt/model/debt.schema');
const SavingsGoalSchema     = require('../../savings/model/savingsGoal.schema');
const InvoiceSchema         = require('../../invoice/model/invoice.schema');
const ActivityRecetteSchema = require('../../activityRecette/model/activityRecette.schema');
const StockSchema           = require('../../stock/model/stock.schema');
const ProductCatalogSchema  = require('../../productCatalog/model/productCatalog.schema');
const BusinessProfileSchema = require('../../businessProfile/model/businessProfile.schema');
const AdminLogSchema        = require('../model/adminLog.schema.js');
const MetricsDailySchema    = require('../model/metricsDaily.schema.js');
const AdminNotificationSchema = require('../model/adminNotification.schema.js');
const AdminSettingsSchema   = require('../model/adminSettings.schema.js');
const { generateExcel, generateCSV, formatDateForExport, formatXAF } = require('../services/adminExport.service');
const { createAndBroadcastNotification } = require('../services/adminSocket.service');
const { sendBulkMessage, renderTemplate, analyzeSpamRisk, buildUnsubscribeUrl, getMessageTemplates } = require('../services/adminMessaging.service');
const fs = require('fs');
const path = require('path');
const RecurringFlowSchema = require('../../recurringFlow/model/recurringFlow.schema');
const WorkspaceSchema = require('../../workspace/model/workspace.schema');

// Le manifeste de mise à jour est un vrai fichier : l'admin le modifie, et
// l'app le lit via GET /api/v1/trivida/app/update.
const APP_UPDATE_MANIFEST_PATH = path.join(__dirname, '../../../app-update/manifest.json');
const DEFAULT_APP_MANIFEST = {
    latest: '1.2.6',
    minimum: '1.1.1',
    force: false,
    message: '',
    changelog: [],
    playStoreUrl: 'https://play.google.com/store/apps/details?id=com.christ_mayala.trivida',
    appStoreUrl: 'https://apps.apple.com/app/trivida',
};

function readAppManifestFile() {
    try {
        const raw = fs.readFileSync(APP_UPDATE_MANIFEST_PATH, 'utf8');
        return { ...DEFAULT_APP_MANIFEST, ...JSON.parse(raw) };
    } catch (e) {
        return { ...DEFAULT_APP_MANIFEST };
    }
}

function writeAppManifestFile(manifest) {
    fs.writeFileSync(APP_UPDATE_MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

// ═══════════════════════════════════════════════════════════════════════════════
// UTILITAIRES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Enregistrer une action admin dans le journal d'audit
 */
async function logAdminAction(req, action, details = {}) {
    try {
        const AdminLog = req.getModel('TrividaAdminLog', AdminLogSchema);
        await AdminLog.create({
            adminId: req.user._id,
            adminEmail: req.user.email,
            action,
            targetUserId: details.targetUserId || null,
            targetUserEmail: details.targetUserEmail || null,
            details: details.extra || {},
            ip: req.ip || req.connection?.remoteAddress,
        });
    } catch (error) {
        console.error('[AdminLog] Erreur enregistrement:', error.message);
    }
}

/**
 * Obtenir un modèle Trivida pour une entité spécifique
 */
function getModelForEntity(req, modelName, schema) {
    try {
        return req.getModel(modelName, schema);
    } catch (error) {
        console.error(`[Admin] Modèle ${modelName} non trouvé:`, error.message);
        return null;
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// AUTHENTIFICATION ADMIN
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * POST /admin/login
 * Authentification admin — vérifie email + password + role superadmin
 * Retourne un JWT classique (même format que l'auth mobile)
 */
exports.adminLogin = asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    
    if (!email || !password) {
        throw httpError('Email et mot de passe requis', 400);
    }
    
    const User = req.getModel('User');
    
    // Chercher l'utilisateur avec le password inclus (select: false par défaut)
    const user = await User.findOne({ email: email.toLowerCase().trim() })
        .select('+password');
    
    if (!user) {
        throw httpError('Identifiants incorrects', 401);
    }
    
    // Vérifier le mot de passe
    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
        throw httpError('Identifiants incorrects', 401);
    }
    
    // Vérifier le rôle (superadmin, admin, support, analyst)
    if (!['superadmin', 'admin', 'support', 'analyst'].includes(user.role)) {
        throw httpError('Accès réservé aux administrateurs', 403);
    }
    
    // Vérifier le statut
    if (user.status === 'deleted' || user.status === 'banned') {
        throw httpError('Compte désactivé', 403);
    }
    
    // Générer les tokens (réutilise les utilitaires JWT existants)
    const { signAccessToken } = require('../../../../../dry/utils/auth/jwt.util');
    const token = signAccessToken(user._id);
    
    // Logger la connexion admin
    await logAdminAction(req, 'admin_login', {
        extra: { email: user.email, loginAt: new Date() }
    });
    
    const userData = user.toObject();
    delete userData.password;
    delete userData.refreshTokens;
    delete userData.resetCode;
    delete userData.resetCodeExpires;
    
    sendResponse(res, { user: userData, token, role: user.role }, 'Connexion admin réussie');
});

// ═══════════════════════════════════════════════════════════════════════════════
// GESTION DES UTILISATEURS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/users
 * Liste paginée des utilisateurs avec filtres
 * Query params: page, limit, search, plan, status, sort
 */
exports.getUsers = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    
    // Construction du filtre
    const filter = {};
    
    // Recherche par nom ou email
    if (req.query.search) {
        const searchRegex = new RegExp(req.query.search, 'i');
        filter.$or = [
            { name: searchRegex },
            { email: searchRegex },
        ];
    }
    
    // Filtre par plan
    if (req.query.plan && ['free', 'basic', 'premium', 'business'].includes(req.query.plan)) {
        filter.premiumPlan = req.query.plan;
    }
    
    // Filtre par statut
    if (req.query.status && ['active', 'inactive', 'deleted'].includes(req.query.status)) {
        filter.status = req.query.status;
    }
    
    // Tri
    const sortField = req.query.sort || 'createdAt';
    const sortOrder = req.query.order === 'asc' ? 1 : -1;
    
    const [users, total] = await Promise.all([
        User.find(filter)
            .sort({ [sortField]: sortOrder })
            .skip(skip)
            .limit(limit)
            .lean(),
        User.countDocuments(filter),
    ]);
    
    sendResponse(res, users, 'Utilisateurs récupérés', true, {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
    });
});

/**
 * GET /admin/users/enriched
 * Liste paginée des utilisateurs avec stats d'activité EN UNE SEULE REQUÊTE.
 * Retourne : transactions, lastTransactionAt, savingsGoals, debts pour chaque user.
 * Query params: page, limit, search, plan, status
 */
exports.getUsersEnriched = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    
    // Construction du filtre (même logique que getUsers)
    const filter = {};
    if (req.query.search) {
        const searchRegex = new RegExp(req.query.search, 'i');
        filter.$or = [{ name: searchRegex }, { email: searchRegex }];
    }
    if (req.query.plan && ['free', 'basic', 'premium', 'business'].includes(req.query.plan)) {
        filter.premiumPlan = req.query.plan;
    }
    if (req.query.status && ['active', 'inactive', 'deleted'].includes(req.query.status)) {
        filter.status = req.query.status;
    }
    
    const sortField = req.query.sort || 'createdAt';
    const sortOrder = req.query.order === 'asc' ? 1 : -1;
    
    // 1. Fetch users paginés
    const [users, total] = await Promise.all([
        User.find(filter).sort({ [sortField]: sortOrder }).skip(skip).limit(limit).lean(),
        User.countDocuments(filter),
    ]);
    
    if (users.length === 0) {
        return sendResponse(res, [], 'Aucun utilisateur', true, { page, limit, total, pages: Math.ceil(total / limit) });
    }
    
    const userIds = users.map(u => u._id);
    
    // 2. Compter les entités + dernière transaction EN PARALLÈLE (4 requêtes max)
    let TxModel, SgModel, DebtModel;
    try { TxModel = req.getModel('TrividaTransaction', TransactionSchema); } catch (e) { TxModel = null; }
    try { SgModel = req.getModel('TrividaSavingsGoal', SavingsGoalSchema); } catch (e) { SgModel = null; }
    try { DebtModel = req.getModel('TrividaDebt', DebtSchema); } catch (e) { DebtModel = null; }
    
    const [txCounts, lastTxs, sgCounts, debtCounts] = await Promise.all([
        // Transactions count per user
        TxModel ? TxModel.aggregate([
            { $match: { userId: { $in: userIds } } },
            { $group: { _id: '$userId', count: { $sum: 1 } } },
        ]) : [],
        // Last transaction date per user
        TxModel ? TxModel.aggregate([
            { $match: { userId: { $in: userIds } } },
            { $group: { _id: '$userId', lastAt: { $max: '$createdAt' } } },
        ]) : [],
        // Savings goals count per user
        SgModel ? SgModel.aggregate([
            { $match: { userId: { $in: userIds } } },
            { $group: { _id: '$userId', count: { $sum: 1 } } },
        ]) : [],
        // Debts count per user
        DebtModel ? DebtModel.aggregate([
            { $match: { userId: { $in: userIds } } },
            { $group: { _id: '$userId', count: { $sum: 1 } } },
        ]) : [],
    ]);
    
    // 3. Construire les maps pour accès O(1)
    const txMap = {};
    txCounts.forEach(r => { txMap[String(r._id)] = r.count; });
    const lastTxMap = {};
    lastTxs.forEach(r => { lastTxMap[String(r._id)] = r.lastAt; });
    const sgMap = {};
    sgCounts.forEach(r => { sgMap[String(r._id)] = r.count; });
    const debtMap = {};
    debtCounts.forEach(r => { debtMap[String(r._id)] = r.count; });
    
    // 4. Enrichir les users
    const enriched = users.map(u => ({
        ...u,
        _txCount: txMap[String(u._id)] || 0,
        _lastTransactionAt: lastTxMap[String(u._id)] || null,
        _savingsCount: sgMap[String(u._id)] || 0,
        _debtCount: debtMap[String(u._id)] || 0,
        _hasActivity: (txMap[String(u._id)] || 0) > 0,
    }));
    
    sendResponse(res, enriched, 'Utilisateurs enrichis récupérés', true, {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
    });
});

/**
 * GET /admin/users/:id
 * Détail complet d'un utilisateur + stats d'activité
 */
exports.getUserById = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    // +apiKeyEnc pour savoir si une clé API est configurée, sans jamais la renvoyer.
    const user = await User.findById(req.params.id).select('+apiKeyEnc').lean();
    
    if (!user) {
        throw httpError('Utilisateur introuvable', 404);
    }

    const hasApiKey = !!user.apiKeyEnc;
    delete user.apiKeyEnc;
    delete user.password;
    delete user.refreshTokens;
    delete user.resetCode;
    delete user.resetCodeExpires;

    // Récupérer les stats d'activité de l'utilisateur (tous les modules)
    const stats = {};
    
    const entities = [
        { name: 'transactions', schema: TransactionSchema, modelName: 'TrividaTransaction' },
        { name: 'customers', schema: CustomerSchema, modelName: 'TrividaCustomer' },
        { name: 'activities', schema: ActivitySchema, modelName: 'TrividaActivity' },
        { name: 'debts', schema: DebtSchema, modelName: 'TrividaDebt' },
        { name: 'savingsGoals', schema: SavingsGoalSchema, modelName: 'TrividaSavingsGoal' },
        { name: 'invoices', schema: InvoiceSchema, modelName: 'TrividaInvoice' },
        { name: 'activityRecettes', schema: ActivityRecetteSchema, modelName: 'TrividaActivityRecette' },
        { name: 'stocks', schema: StockSchema, modelName: 'TrividaStock' },
        { name: 'productCatalog', schema: ProductCatalogSchema, modelName: 'TrividaProductCatalog' },
        { name: 'businessProfiles', schema: BusinessProfileSchema, modelName: 'TrividaBusinessProfile' },
        { name: 'recurringFlows', schema: RecurringFlowSchema, modelName: 'TrividaRecurringFlow' },
        { name: 'workspaces', schema: WorkspaceSchema, modelName: 'TrividaWorkspace', filter: { ownerId: req.params.id } },
    ];
    
    const counts = await Promise.all(entities.map(async (entity) => {
        try {
            const Model = req.getModel(entity.modelName, entity.schema);
            const count = await Model.countDocuments({ ...(entity.filter || { userId: req.params.id }) });
            return [entity.name, count];
        } catch (e) {
            // Erreur de mesure → null (« n/d » côté admin), jamais un 0 factice.
            return [entity.name, null];
        }
    }));
    counts.forEach(([name, count]) => { stats[name] = count; });

    // Scans de reçus de l'utilisateur (événements analytics anonymisés).
    // Si la collection d'événements est vide globalement, le pipeline n'est pas
    // instrumenté → null (« n/d » côté admin) plutôt qu'un 0 factice.
    try {
        const AnalyticsEventSchema = require('../../analytics/model/analyticsEvent.schema');
        const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
        const totalEvents = await EventModel.countDocuments({});
        stats.receiptScans = totalEvents === 0
            ? null
            : await EventModel.countDocuments({
                userId: req.params.id,
                event: { $in: ['receipt_scanned', 'receipt_scan', 'scan_receipt'] },
            });
    } catch (e) { stats.receiptScans = null; }

    // Détails récents utiles à l'admin : dernières transactions + objectifs d'épargne.
    let recentTransactions = [];
    let savingsGoals = [];
    try {
        const TxModel = req.getModel('TrividaTransaction', TransactionSchema);
        recentTransactions = await TxModel.find({ userId: req.params.id, deleted: { $ne: true } })
            .sort({ date: -1 })
            .limit(10)
            .select('type category amount date description moduleType isBusiness')
            .lean();
    } catch (e) { recentTransactions = []; }
    try {
        const SgModel = req.getModel('TrividaSavingsGoal', SavingsGoalSchema);
        savingsGoals = await SgModel.find({ userId: req.params.id, deleted: { $ne: true } })
            .sort({ createdAt: -1 })
            .limit(20)
            .select('name targetAmount currentAmount targetDate createdAt')
            .lean();
    } catch (e) { savingsGoals = []; }

    // Quota IA quotidien : source unique = settings admin (même valeur que /settings).
    // Exposé pour éviter un « / 5 » codé en dur côté admin.
    let aiQuotaPerDay = null;
    try {
        const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
        const settings = await AdminSettings.findOne();
        aiQuotaPerDay = settings?.aiQuotaPerDay ?? null;
    } catch (e) { aiQuotaPerDay = null; }

    // Profil complet (préférences, badges, stats Intel, appareils) : l'admin voit tout
    // sauf les secrets (mot de passe, tokens, clé API en clair).
    const profile = {
        aiQuotaPerDay,
        preferences: {
            country: user.preferences?.country || null,
            currency: user.preferences?.currency || 'XAF',
            // null = jamais configuré (« — » côté admin), pas un budget à 0.
            monthlyBudget: user.preferences?.monthlyBudget ?? null,
            language: user.preferences?.language || 'fr',
            theme: user.preferences?.theme || 'auto',
            notifications: user.preferences?.notifications !== false,
        },
        hasApiKey,
        badges: user.badges || [],
        intelProfile: user.intelProfile || null,
        devices: Array.isArray(user.deviceIds) ? user.deviceIds : [],
        aiQuota: {
            requestsToday: user.aiRequestsToday || 0,
            bonusRequests: user.aiBonusRequests || 0,
            resetAt: user.aiRequestsResetAt || null,
        },
        security: {
            lastLogin: user.lastLogin || null,
            lastIp: user.lastIp || null,
            lastSyncAt: user.lastSyncAt || null,
            accountCreatedAt: user.createdAt || null,
            accountUpdatedAt: user.updatedAt || null,
        },
    };
    
    sendResponse(res, { ...user, profile, recentTransactions, savingsGoals, activityStats: stats }, 'Détail utilisateur récupéré');
});

/**
 * GET /admin/users/:id/transactions — liste COMPLETE paginée des transactions
 * (getUserById ne renvoie que les 10 dernières).
 * Query : page (défaut 1), limit (défaut 50, plafond 200), type (filtre optionnel).
 * Erreur de mesure → items null (« n/d » côté admin), jamais [] qui
 * signifierait « 0 transaction ».
 */
exports.getUserTransactions = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const user = await User.findById(req.params.id).select('_id').lean();
    if (!user) {
        throw httpError('Utilisateur introuvable', 404);
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));

    const filter = { userId: req.params.id, deleted: { $ne: true } };
    if (req.query.type) filter.type = req.query.type;

    let items = null;
    let total = null;
    try {
        const TxModel = req.getModel('TrividaTransaction', TransactionSchema);
        total = await TxModel.countDocuments(filter);
        items = await TxModel.find(filter)
            .sort({ date: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .select('type category amount date description moduleType isBusiness linkedId localId deviceId createdAt')
            .lean();
    } catch (e) {
        items = null;
        total = null;
    }

    const pagination = {
        page,
        limit,
        total,
        pages: total === null ? null : Math.ceil(total / limit),
    };

    sendResponse(res, { items, pagination }, 'Transactions récupérées');
});

/**
 * PATCH /admin/users/:id/status
 * Changer le statut d'un utilisateur (activer, suspendre, supprimer)
 * Body: { status: 'active' | 'inactive' | 'deleted' }
 */
exports.updateUserStatus = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const { status } = req.body;
    
    if (!status || !['active', 'inactive', 'deleted'].includes(status)) {
        throw httpError('Statut invalide. Valeurs acceptées: active, inactive, deleted', 400);
    }
    
    const user = await User.findById(req.params.id);
    if (!user) {
        throw httpError('Utilisateur introuvable', 404);
    }
    
    const oldStatus = user.status;
    user.status = status;
    
    // Synchroniser le soft delete
    if (status === 'deleted') {
        user.deleted = true;
        user.deletedAt = new Date();
    } else if (user.deleted) {
        user.deleted = false;
        user.deletedAt = null;
    }
    
    await user.save();
    
    // Logger l'action
    await logAdminAction(req, 'user_status_change', {
        targetUserId: user._id,
        targetUserEmail: user.email,
        extra: { oldStatus, newStatus: status },
    });
    
    sendResponse(res, { user: user.toJSON() }, `Statut mis à jour: ${status}`);
});

/**
 * PATCH /admin/users/:id/plan
 * Changer le plan premium d'un utilisateur
 * Body: { plan: 'free' | 'basic' | 'premium', duration?: number (jours) }
 */
exports.updateUserPlan = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const { plan, duration } = req.body;
    
    if (!plan || !['free', 'basic', 'premium', 'business'].includes(plan)) {
        throw httpError('Plan invalide. Valeurs acceptées: free, basic, premium', 400);
    }
    
    const user = await User.findById(req.params.id);
    if (!user) {
        throw httpError('Utilisateur introuvable', 404);
    }
    
    const oldPlan = user.premiumPlan;
    
    user.premiumPlan = plan;
    
    if (plan === 'free') {
        user.isPremium = false;
        user.premiumUntil = null;
    } else {
        user.isPremium = true;
        // Durée par défaut : 30 jours si non spécifié
        const days = parseInt(duration) || 30;
        user.premiumUntil = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    }
    
    await user.save();
    
    // Logger l'action
    await logAdminAction(req, 'user_plan_change', {
        targetUserId: user._id,
        targetUserEmail: user.email,
        extra: { oldPlan, newPlan: plan, duration: duration || 30 },
    });
    
    sendResponse(res, { 
        user: user.toJSON(),
        plan: user.premiumPlan,
        premiumUntil: user.premiumUntil,
    }, `Plan mis à jour: ${plan}`);
});

// ═══════════════════════════════════════════════════════════════════════════════
// STATISTIQUES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/stats/overview
 * KPIs globaux : total users, actifs, nouveaux cette semaine, premium, etc.
 */
exports.getOverview = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    const now = new Date();
    const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    
    const [
        totalUsers,
        activeUsers,
        newUsersThisWeek,
        newUsersThisMonth,
        premiumUsers,
        basicUsers,
        freeUsers,
        usersActiveToday,
        deletedUsers,
        lockedUsers,
    ] = await Promise.all([
        User.countDocuments({}),
        User.countDocuments({ status: 'active' }),
        User.countDocuments({ createdAt: { $gte: oneWeekAgo } }),
        User.countDocuments({ createdAt: { $gte: oneMonthAgo } }),
        User.countDocuments({ premiumPlan: 'premium', status: 'active' }),
        User.countDocuments({ premiumPlan: 'basic', status: 'active' }),
        User.countDocuments({ $or: [{ premiumPlan: 'free' }, { premiumPlan: null }], status: 'active' }),
        User.countDocuments({ lastLogin: { $gte: today } }),
        User.countDocuments({ status: 'deleted' }),
        User.countDocuments({ lockUntil: { $gt: now } }),
    ]);
    
    // ── Statistiques clés de l'application (activité, finances, scans, objectifs, Intel) ──
    const [
        totalTransactions, totalCustomers, totalActivities, totalDebts,
        totalSavingsGoals, totalInvoices, totalStocks, totalProducts,
        totalBusinessProfiles, totalRecurringFlows, totalScans,
    ] = await Promise.all([
        countEntity(req, 'TrividaTransaction', TransactionSchema),
        countEntity(req, 'TrividaCustomer', CustomerSchema),
        countEntity(req, 'TrividaActivity', ActivitySchema),
        countEntity(req, 'TrividaDebt', DebtSchema),
        countEntity(req, 'TrividaSavingsGoal', SavingsGoalSchema),
        countEntity(req, 'TrividaInvoice', InvoiceSchema),
        countEntity(req, 'TrividaStock', StockSchema),
        countEntity(req, 'TrividaProductCatalog', ProductCatalogSchema),
        countEntity(req, 'TrividaBusinessProfile', BusinessProfileSchema),
        countEntity(req, 'TrividaRecurringFlow', RecurringFlowSchema),
        countScans(req),
    ]);

    // Finances : volumes saisis par les utilisateurs (revenus / dépenses).
    let totalIncome = 0;
    let totalExpense = 0;
    try {
        const TxModel = req.getModel('TrividaTransaction', TransactionSchema);
        const agg = await TxModel.aggregate([
            { $match: { deleted: { $ne: true } } },
            { $group: {
                _id: null,
                income: { $sum: { $cond: [{ $in: ['$type', ['revenu', 'revenue', 'income']] }, { $abs: { $ifNull: ['$amount', 0] } }, 0] } },
                expense: { $sum: { $cond: [{ $in: ['$type', ['depense', 'expense', 'depense_fixe', 'retrait_epargne']] }, { $abs: { $ifNull: ['$amount', 0] } }, 0] } },
            } },
        ]);
        totalIncome = agg[0]?.income || 0;
        totalExpense = agg[0]?.expense || 0;
    } catch (e) { /* transaction collection vide */ }

    // Intel : statistiques agrégées des profils
    let avgStreak = 0;
    let avgHealthScore = 0;
    let intelProfiles = 0;
    try {
        const intelAgg = await User.aggregate([
            { $match: { status: 'active' } },
            { $group: {
                _id: null,
                avgStreak: { $avg: { $ifNull: ['$intelProfile.streak', 0] } },
                avgHealth: { $avg: { $ifNull: ['$intelProfile.healthScore', 0] } },
                profiles: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$intelProfile.mainGoal', null] }, null] }, 1, 0] } },
            } },
        ]);
        avgStreak = Math.round(intelAgg[0]?.avgStreak || 0);
        avgHealthScore = Math.round(intelAgg[0]?.avgHealth || 0);
        intelProfiles = intelAgg[0]?.profiles || 0;
    } catch (e) { /* intelProfile absent */ }

    sendResponse(res, {
        totalUsers,
        activeUsers,
        newUsersThisWeek,
        newUsersThisMonth,
        premiumUsers,
        basicUsers,
        freeUsers,
        usersActiveToday,
        deletedUsers,
        lockedUsers,
        // Objectifs & activité
        savingsGoals: totalSavingsGoals,
        transactions: totalTransactions,
        customers: totalCustomers,
        activities: totalActivities,
        debts: totalDebts,
        invoices: totalInvoices,
        stocks: totalStocks,
        products: totalProducts,
        businessProfiles: totalBusinessProfiles,
        recurringFlows: totalRecurringFlows,
        // Scans de reçus (événements analytics)
        scans: totalScans,
        // Finances agrégées
        finances: {
            totalIncome,
            totalExpense,
            net: totalIncome - totalExpense,
        },
        // Intel
        intel: {
            profiles: intelProfiles,
            avgStreak,
            avgHealthScore,
        },
        entities: {
            transactions: totalTransactions,
            customers: totalCustomers,
            activities: totalActivities,
            debts: totalDebts,
            savingsGoals: totalSavingsGoals,
            invoices: totalInvoices,
            stocks: totalStocks,
            products: totalProducts,
            businessProfiles: totalBusinessProfiles,
            recurringFlows: totalRecurringFlows,
        },
    }, 'Statistiques globales récupérées');
});

/**
 * GET /admin/stats/growth
 * Courbe d'inscriptions par jour/semaine/mois
 * Query params: period (day|week|month), days (défaut 30)
 */
exports.getGrowth = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    const days = Math.min(365, Math.max(7, parseInt(req.query.days) || 30));
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    
    // Agrégation par jour
    const growth = await User.aggregate([
        { $match: { createdAt: { $gte: since } } },
        {
            $group: {
                _id: {
                    $dateToString: { format: '%Y-%m-%d', date: '$createdAt' }
                },
                count: { $sum: 1 },
            }
        },
        { $sort: { _id: 1 } },
    ]);
    
    // Remplir les jours manquants avec 0
    const result = [];
    const currentDate = new Date(since);
    const today = new Date();
    
    while (currentDate <= today) {
        const dateStr = currentDate.toISOString().split('T')[0];
        const found = growth.find(g => g._id === dateStr);
        result.push({
            date: dateStr,
            count: found ? found.count : 0,
        });
        currentDate.setDate(currentDate.getDate() + 1);
    }
    
    sendResponse(res, result, `Croissance sur les ${days} derniers jours`);
});

/**
 * GET /admin/stats/sync
 * Volume de sync, erreurs, entités synchronisées
 */
exports.getSyncStats = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    // Compter les utilisateurs ayant sync récemment
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    
    const [
        usersSyncToday,
        usersSyncWeek,
        usersNeverSynced,
        totalDeviceIds,
    ] = await Promise.all([
        User.countDocuments({ lastSyncAt: { $gte: oneDayAgo } }),
        User.countDocuments({ lastSyncAt: { $gte: oneWeekAgo } }),
        User.countDocuments({ lastSyncAt: null }),
        User.aggregate([
            { $unwind: '$deviceIds' },
            { $count: 'total' },
        ]).then(r => r[0]?.total || 0),
    ]);
    
    sendResponse(res, {
        usersSyncToday,
        usersSyncWeek,
        usersNeverSynced,
        totalDeviceIds,
    }, 'Statistiques de synchronisation');
});

/**
 * GET /admin/stats/ai
 * Consommation IA : requêtes totales, utilisateurs actifs, quota atteint
 */
exports.getAIStats = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    // Quota réel : réglage admin (settings.aiQuotaPerDay), sinon 3 (défaut backend).
    let quotaLimit = 3;
    try {
        const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
        const settings = await AdminSettings.findOne({}).lean();
        quotaLimit = settings?.aiQuotaPerDay || 3;
    } catch (e) { /* settings indisponible → défaut */ }

    const [
        totalAIRequestsToday,
        usersWithAIRequests,
        usersQuotaReached,
    ] = await Promise.all([
        // Somme des aiRequestsToday de tous les users
        User.aggregate([
            { $group: { _id: null, total: { $sum: '$aiRequestsToday' } } }
        ]).then(r => r[0]?.total || 0),
        // Users qui ont fait au moins 1 requête IA aujourd'hui
        User.countDocuments({ aiRequestsToday: { $gt: 0 } }),
        // Users qui ont atteint le quota du jour
        User.countDocuments({ aiRequestsToday: { $gte: quotaLimit } }),
    ]);
    
    sendResponse(res, {
        totalAIRequestsToday,
        usersWithAIRequests,
        usersQuotaReached,
        quotaLimit,
    }, 'Statistiques IA');
});

/**
 * GET /admin/stats/revenue
 * Revenus estimés par plan
 */
exports.getRevenueStats = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    // Tarifs mensuels depuis les paramètres dynamiques
    let PLAN_PRICES = { basic: 1500, premium: 3500 };
    try {
        const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
        const settings = await AdminSettings.findOne();
        if (settings?.planPrices) {
            PLAN_PRICES = { basic: settings.planPrices.basic || 1500, premium: settings.planPrices.premium || 3500 };
        }
    } catch (e) { /* fallback sur les prix par défaut */ }
    
    const [basicCount, premiumCount, expiringSoon] = await Promise.all([
        User.countDocuments({ premiumPlan: 'basic', status: 'active' }),
        User.countDocuments({ premiumPlan: 'premium', status: 'active' }),
        // Abonnements expirant dans les 7 prochains jours
        User.countDocuments({
            premiumPlan: { $in: ['basic', 'premium'] },
            premiumUntil: { 
                $gte: new Date(), 
                $lte: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) 
            }
        }),
    ]);
    
    const estimatedMonthlyRevenue = 
        (basicCount * PLAN_PRICES.basic) + 
        (premiumCount * PLAN_PRICES.premium);
    
    sendResponse(res, {
        basicSubscribers: basicCount,
        premiumSubscribers: premiumCount,
        estimatedMonthlyRevenue,
        expiringIn7Days: expiringSoon,
        planPrices: PLAN_PRICES,
    }, 'Statistiques de revenus');
});

/**
 * GET /admin/stats/entities
 * Nombre total d'entités créées (transactions, dettes, etc.)
 */
exports.getEntityStats = asyncHandler(async (req, res) => {
    const entities = [
        { name: 'transactions', schema: TransactionSchema, modelName: 'TrividaTransaction' },
        { name: 'customers', schema: CustomerSchema, modelName: 'TrividaCustomer' },
        { name: 'activities', schema: ActivitySchema, modelName: 'TrividaActivity' },
        { name: 'debts', schema: DebtSchema, modelName: 'TrividaDebt' },
        { name: 'savingsGoals', schema: SavingsGoalSchema, modelName: 'TrividaSavingsGoal' },
        { name: 'invoices', schema: InvoiceSchema, modelName: 'TrividaInvoice' },
        { name: 'stocks', schema: StockSchema, modelName: 'TrividaStock' },
        { name: 'products', schema: ProductCatalogSchema, modelName: 'TrividaProductCatalog' },
        { name: 'businessProfiles', schema: BusinessProfileSchema, modelName: 'TrividaBusinessProfile' },
    ];
    
    const stats = {};
    
    for (const entity of entities) {
        try {
            const Model = req.getModel(entity.modelName, entity.schema);
            stats[entity.name] = await Model.countDocuments({ deleted: { $ne: true } });
        } catch (e) {
            stats[entity.name] = 0;
        }
    }
    
    sendResponse(res, stats, 'Statistiques des entités');
});

// ═══════════════════════════════════════════════════════════════════════════════
// JOURNAL D'AUDIT
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/logs
 * Journal d'audit admin (dernières actions)
 * Query params: page, limit, action, adminId
 */
exports.getAdminLogs = asyncHandler(async (req, res) => {
    const AdminLog = req.getModel('TrividaAdminLog', AdminLogSchema);
    
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
    const skip = (page - 1) * limit;
    
    const filter = {};
    if (req.query.action) filter.action = req.query.action;
    if (req.query.adminId) filter.adminId = req.query.adminId;
    
    const [logs, total] = await Promise.all([
        AdminLog.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        AdminLog.countDocuments(filter),
    ]);
    
    sendResponse(res, logs, 'Journal d\'audit récupéré', true, {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// APP UPDATE MANIFEST
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/app/update
 * Lire le manifest de mise à jour actuel
 */
exports.getAppUpdate = asyncHandler(async (req, res) => {
    const manifest = readAppManifestFile();
    sendResponse(res, manifest, 'Manifest de mise à jour');
});

/**
 * PATCH /admin/app/update
 * Modifier le manifest de mise à jour (écrit dans app-update/manifest.json).
 * C'est ce fichier que l'app lit via GET /api/v1/trivida/app/update.
 * Body: { latest?, minimum?, force?, changelog? }
 */
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
function compareSemver(a, b) {
    const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

exports.updateAppManifest = asyncHandler(async (req, res) => {
    const { latest, minimum, force, message, changelog, playStoreUrl, appStoreUrl } = req.body;
    const manifest = readAppManifestFile();
    
    if (latest !== undefined) {
        if (typeof latest !== 'string' || !SEMVER_RE.test(latest.trim())) {
            throw httpError('Version latest invalide (format attendu : 1.2.3)', 400);
        }
        manifest.latest = latest.trim();
    }
    if (minimum !== undefined) {
        if (typeof minimum !== 'string' || !SEMVER_RE.test(minimum.trim())) {
            throw httpError('Version minimum invalide (format attendu : 1.2.3)', 400);
        }
        manifest.minimum = minimum.trim();
    }
    if (compareSemver(manifest.minimum, manifest.latest) > 0) {
        throw httpError('La version minimum ne peut pas être supérieure à la version latest', 400);
    }
    if (force !== undefined) manifest.force = !!force;
    if (message !== undefined) {
        if (typeof message !== 'string') {
            throw httpError('message doit être un texte', 400);
        }
        // Message libre affiché dans l'écran de mise à jour (forcée ou conseillée).
        manifest.message = message.trim().slice(0, 1000);
    }
    for (const [field, value] of [['playStoreUrl', playStoreUrl], ['appStoreUrl', appStoreUrl]]) {
        if (value === undefined) continue;
        if (typeof value !== 'string' || !/^https:\/\/\S+$/i.test(value.trim())) {
            throw httpError(`${field} doit être une URL https valide`, 400);
        }
        manifest[field] = value.trim().slice(0, 500);
    }
    if (changelog !== undefined) {
        if (!Array.isArray(changelog)) {
            throw httpError('changelog doit être une liste de textes', 400);
        }
        manifest.changelog = changelog.map(line => String(line).trim()).filter(Boolean).slice(0, 30);
    }
    
    writeAppManifestFile(manifest);
    
    // Logger l'action
    await logAdminAction(req, 'app_update_manifest', {
        extra: {
            latest: manifest.latest,
            minimum: manifest.minimum,
            force: manifest.force,
            message: manifest.message,
            playStoreUrl: manifest.playStoreUrl,
        },
    });
    
    sendResponse(res, manifest, 'Manifest de mise à jour mis à jour');
});

// ═══════════════════════════════════════════════════════════════════════════════
// HISTORIQUE IA & MÉTRIQUES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/stats/ai/history
 * Historique de consommation IA par jour
 * Query params: days (défaut 30)
 */
exports.getAIHistory = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    const days = Math.min(90, Math.max(7, parseInt(req.query.days) || 30));
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    
    // Agréger les requêtes IA par jour depuis les snapshots MetricsDaily
    // Si pas de snapshots, on calcule en temps réel
    let MetricsDaily;
    try {
        MetricsDaily = req.getModel('TrividaMetricsDaily', MetricsDailySchema);
    } catch (e) {
        MetricsDaily = null;
    }
    
    let history = [];
    
    if (MetricsDaily) {
        // Utiliser les snapshots pré-calculés
        const snapshots = await MetricsDaily.find({ date: { $gte: since } })
            .sort({ date: 1 })
            .select('date totalAIRequests usersWithAIRequests usersQuotaReached')
            .lean();
        
        history = snapshots.map(s => ({
            date: s.date.toISOString().split('T')[0],
            totalRequests: s.totalAIRequests || 0,
            activeUsers: s.usersWithAIRequests || 0,
            quotaReached: s.usersQuotaReached || 0,
        }));
    }
    
    // Si pas assez de snapshots, compléter avec les données live
    if (history.length < days) {
        const today = new Date();
        const todayData = await User.aggregate([
            {
                $group: {
                    _id: null,
                    totalRequests: { $sum: '$aiRequestsToday' },
                    activeUsers: { $sum: { $cond: [{ $gt: ['$aiRequestsToday', 0] }, 1, 0] } },
                    quotaReached: { $sum: { $cond: [{ $gte: ['$aiRequestsToday', 5] }, 1, 0] } },
                }
            }
        ]);
        
        const todayStr = today.toISOString().split('T')[0];
        const todayStats = todayData[0] || { totalRequests: 0, activeUsers: 0, quotaReached: 0 };
        
        // Ajouter aujourd'hui si pas déjà présent
        if (!history.find(h => h.date === todayStr)) {
            history.push({
                date: todayStr,
                totalRequests: todayStats.totalRequests,
                activeUsers: todayStats.activeUsers,
                quotaReached: todayStats.quotaReached,
            });
        }
    }
    
    // Trier par date
    history.sort((a, b) => a.date.localeCompare(b.date));
    
    sendResponse(res, history, `Historique IA sur les ${days} derniers jours`);
});

/**
 * GET /admin/stats/metrics/history
 * Historique des métriques quotidiennes (snapshots)
 * Query params: days (défaut 30)
 */
exports.getMetricsHistory = asyncHandler(async (req, res) => {
    const MetricsDaily = req.getModel('TrividaMetricsDaily', MetricsDailySchema);
    
    const days = Math.min(365, Math.max(7, parseInt(req.query.days) || 30));
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    
    const snapshots = await MetricsDaily.find({ date: { $gte: since } })
        .sort({ date: 1 })
        .lean();
    
    sendResponse(res, snapshots, `Historique métriques sur ${days} jours`);
});

// ═══════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS IN-APP
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/notifications
 * Récupérer les notifications admin
 * Query params: page, limit, unreadOnly
 */
exports.getNotifications = asyncHandler(async (req, res) => {
    const AdminNotification = req.getModel('TrividaAdminNotification', AdminNotificationSchema);
    
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    
    const filter = {};
    if (req.query.unreadOnly === 'true') {
        filter.read = false;
    }
    
    const [notifications, total, unreadCount] = await Promise.all([
        AdminNotification.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        AdminNotification.countDocuments(filter),
        AdminNotification.countDocuments({ read: false }),
    ]);
    
    sendResponse(res, { notifications, unreadCount }, 'Notifications récupérées', true, {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
    });
});

/**
 * PATCH /admin/notifications/:id/read
 * Marquer une notification comme lue
 */
exports.markNotificationRead = asyncHandler(async (req, res) => {
    const AdminNotification = req.getModel('TrividaAdminNotification', AdminNotificationSchema);
    
    const notification = await AdminNotification.findByIdAndUpdate(
        req.params.id,
        { read: true, readAt: new Date() },
        { new: true }
    );
    
    if (!notification) {
        throw httpError('Notification introuvable', 404);
    }
    
    // Mettre à jour le compteur via Socket.IO
    const { getIO } = require('../services/adminSocket.service');
    const io = getIO();
    if (io) {
        const unreadCount = await AdminNotification.countDocuments({ read: false });
        io.to('admins').emit('notifications:count', unreadCount);
    }
    
    sendResponse(res, notification, 'Notification marquée comme lue');
});

/**
 * PATCH /admin/notifications/read-all
 * Marquer toutes les notifications comme lues
 */
exports.markAllNotificationsRead = asyncHandler(async (req, res) => {
    const AdminNotification = req.getModel('TrividaAdminNotification', AdminNotificationSchema);
    
    await AdminNotification.updateMany(
        { read: false },
        { $set: { read: true, readAt: new Date() } }
    );
    
    // Mettre à jour le compteur via Socket.IO
    const { getIO } = require('../services/adminSocket.service');
    const io = getIO();
    if (io) {
        io.to('admins').emit('notifications:count', 0);
    }
    
    sendResponse(res, null, 'Toutes les notifications marquées comme lues');
});

// ═══════════════════════════════════════════════════════════════════════════════
// EXPORT CSV / EXCEL
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/export/users
 * Exporter la liste des utilisateurs en CSV ou Excel
 * Query params: format (csv|excel), search, plan, status
 */
exports.exportUsers = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const format = req.query.format === 'excel' ? 'excel' : 'csv';
    
    // Construire le même filtre que getUsers
    const filter = {};
    if (req.query.search) {
        const searchRegex = new RegExp(req.query.search, 'i');
        filter.$or = [{ name: searchRegex }, { email: searchRegex }];
    }
    if (req.query.plan && ['free', 'basic', 'premium', 'business'].includes(req.query.plan)) {
        filter.premiumPlan = req.query.plan;
    }
    if (req.query.status && ['active', 'inactive', 'deleted'].includes(req.query.status)) {
        filter.status = req.query.status;
    }
    
    // Limite de 10 000 pour éviter les exports trop lourds
    const users = await User.find(filter)
        .sort({ createdAt: -1 })
        .limit(10000)
        .lean();
    
    const headers = [
        'Nom', 'Email', 'Téléphone', 'Plan', 'Statut', 'Rôle',
        'Inscrit le', 'Dernière synchro', 'Dernière connexion',
        'Requêtes IA', 'Appareils', 'Premium expire le',
    ];
    
    const rows = users.map(u => [
        u.name,
        u.email,
        u.telephone || '',
        u.premiumPlan || 'free',
        u.status,
        u.role || 'user',
        formatDateForExport(u.createdAt),
        formatDateForExport(u.lastSyncAt),
        formatDateForExport(u.lastLogin),
        u.aiRequestsToday || 0,
        u.deviceIds?.length || 0,
        u.premiumUntil ? formatDateForExport(u.premiumUntil) : '',
    ]);
    
    if (format === 'excel') {
        const buffer = await generateExcel({
            sheetName: 'Utilisateurs Trivida',
            headers,
            rows,
        });
        
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=trivida_users.xlsx');
        return res.send(buffer);
    }
    
    // CSV
    const csv = generateCSV(headers, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=trivida_users.csv');
    // BOM pour Excel FR
    res.send('\uFEFF' + csv);
});

/**
 * GET /admin/export/stats
 * Exporter les statistiques globales en CSV ou Excel
 * Query params: format (csv|excel)
 */
exports.exportStats = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const format = req.query.format === 'excel' ? 'excel' : 'csv';
    
    const now = new Date();
    const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    
    // KPIs
    const [
        totalUsers, activeUsers, newWeek, newMonth,
        premiumUsers, basicUsers, freeUsers,
        activeToday, deletedUsers, lockedUsers,
    ] = await Promise.all([
        User.countDocuments({}),
        User.countDocuments({ status: 'active' }),
        User.countDocuments({ createdAt: { $gte: oneWeekAgo } }),
        User.countDocuments({ createdAt: { $gte: oneMonthAgo } }),
        User.countDocuments({ premiumPlan: 'premium', status: 'active' }),
        User.countDocuments({ premiumPlan: 'basic', status: 'active' }),
        User.countDocuments({ $or: [{ premiumPlan: 'free' }, { premiumPlan: null }], status: 'active' }),
        User.countDocuments({ lastLogin: { $gte: today } }),
        User.countDocuments({ status: 'deleted' }),
        User.countDocuments({ lockUntil: { $gt: now } }),
    ]);
    
    // Prix dynamiques depuis les settings
    let PLAN_PRICES = { basic: 1500, premium: 3500 };
    try {
        const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
        const settings = await AdminSettings.findOne();
        if (settings?.planPrices) PLAN_PRICES = { basic: settings.planPrices.basic || 1500, premium: settings.planPrices.premium || 3500 };
    } catch (e) { /* fallback */ }
    const revenue = (basicUsers * PLAN_PRICES.basic) + (premiumUsers * PLAN_PRICES.premium);
    
    // Format tableau pour export
    const headers = ['Métrique', 'Valeur', 'Description'];
    const rows = [
        ['Total utilisateurs', totalUsers, 'Tous les comptes (actifs + supprimés)'],
        ['Utilisateurs actifs', activeUsers, 'Comptes non supprimés'],
        ['Actifs aujourd\'hui', activeToday, 'Connectés depuis minuit'],
        ['Nouveaux (7j)', newWeek, 'Inscriptions cette semaine'],
        ['Nouveaux (30j)', newMonth, 'Inscriptions ce mois'],
        ['Premium', premiumUsers, 'Abonnés Premium actifs'],
        ['Basic', basicUsers, 'Abonnés Basic actifs'],
        ['Free', freeUsers, 'Utilisateurs gratuits actifs'],
        ['Comptes supprimés', deletedUsers, 'Soft-deleted'],
        ['Utilisateurs verrouillés', lockedUsers, 'Trop de tentatives'],
        ['Revenu mensuel estimé', `${formatXAF(revenue)} XAF`, 'Basic × 1500 + Premium × 3500'],
        ['Taux de conversion', `${activeUsers > 0 ? Math.round(((premiumUsers + basicUsers) / activeUsers) * 100) : 0}%`, 'Payants / actifs'],
    ];
    
    if (format === 'excel') {
        const buffer = await generateExcel({
            sheetName: 'Statistiques Trivida',
            headers,
            rows,
        });
        
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=trivida_stats.xlsx');
        return res.send(buffer);
    }
    
    const csv = generateCSV(headers, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=trivida_stats.csv');
    res.send('\uFEFF' + csv);
});

/**
 * GET /admin/export/metrics
 * Exporter l'historique des métriques quotidiennes
 * Query params: format (csv|excel), days (défaut 30)
 */
exports.exportMetrics = asyncHandler(async (req, res) => {
    const MetricsDaily = req.getModel('TrividaMetricsDaily', MetricsDailySchema);
    const format = req.query.format === 'excel' ? 'excel' : 'csv';
    
    const days = Math.min(365, Math.max(7, parseInt(req.query.days) || 30));
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    
    const snapshots = await MetricsDaily.find({ date: { $gte: since } })
        .sort({ date: 1 })
        .lean();
    
    const headers = [
        'Date', 'Total Users', 'Actifs', 'Nouveaux', 'Premium', 'Basic', 'Free',
        'Sync today', 'IA Requêtes', 'IA Actifs', 'IA Quota',
        'Transactions', 'Clients', 'Dettes', 'Épargne', 'Factures',
        'Revenu estimé (XAF)',
    ];
    
    const rows = snapshots.map(s => [
        s.date ? new Date(s.date).toLocaleDateString('fr-FR') : '',
        s.totalUsers || 0,
        s.activeUsers || 0,
        s.newUsers || 0,
        s.premiumUsers || 0,
        s.basicUsers || 0,
        s.freeUsers || 0,
        s.usersSyncedToday || 0,
        s.totalAIRequests || 0,
        s.usersWithAIRequests || 0,
        s.usersQuotaReached || 0,
        s.totalTransactions || 0,
        s.totalCustomers || 0,
        s.totalDebts || 0,
        s.totalSavingsGoals || 0,
        s.totalInvoices || 0,
        s.estimatedMonthlyRevenue || 0,
    ]);
    
    if (format === 'excel') {
        const buffer = await generateExcel({
            sheetName: 'Métriques Trivida',
            headers,
            rows,
        });
        
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=trivida_metrics_${days}j.xlsx`);
        return res.send(buffer);
    }
    
    const csv = generateCSV(headers, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=trivida_metrics_${days}j.csv`);
    res.send('\uFEFF' + csv);
});

// ═══════════════════════════════════════════════════════════════════════════════
// PARAMÈTRES DYNAMIQUES (prix, quotas, templates)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/settings
 * Récupérer les paramètres admin (prix, quotas, templates)
 */
exports.getSettings = asyncHandler(async (req, res) => {
    const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
    
    let settings = await AdminSettings.findOne();
    if (!settings) {
        settings = await AdminSettings.create({});
    }
    
    const value = settings.toObject ? settings.toObject() : { ...settings };
    value.sms = { ...(value.sms || {}), provider: 'mtn-tinda', senderId: value.sms?.senderId || '' };
    const messaging = require('../services/adminMessaging.service');
    const mtnTinda = messaging.getMtnSmsStatus(value.sms || {});
    value.smsStatus = {
        ...mtnTinda,
        mtnTinda,
        simGateway: (await relayStatus(req)),
    };
    sendResponse(res, value, 'Paramètres récupérés');
});

/**
 * PATCH /admin/settings
 * Modifier les paramètres admin
 * Body: { planPrices?, aiQuotaPerDay?, alerts?, whatsapp?, sms?, messageTemplates? }
 */
exports.updateSettings = asyncHandler(async (req, res) => {
    const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
    
    let settings = await AdminSettings.findOne();
    if (!settings) {
        settings = new AdminSettings({});
    }
    
    const { planPrices, aiQuotaPerDay, alerts, whatsapp, sms, messageTemplates } = req.body;
    
    if (planPrices) {
        if (planPrices.basic !== undefined) settings.planPrices.basic = planPrices.basic;
        if (planPrices.premium !== undefined) settings.planPrices.premium = planPrices.premium;
        if (planPrices.currency !== undefined) settings.planPrices.currency = planPrices.currency;
    }
    if (aiQuotaPerDay !== undefined) settings.aiQuotaPerDay = aiQuotaPerDay;
    if (alerts) {
        if (alerts.expiringDaysBefore !== undefined) settings.alerts.expiringDaysBefore = alerts.expiringDaysBefore;
        if (alerts.lockThreshold !== undefined) settings.alerts.lockThreshold = alerts.lockThreshold;
    }
    if (whatsapp) {
        if (whatsapp.enabled !== undefined) settings.whatsapp.enabled = whatsapp.enabled;
        if (whatsapp.apiKey !== undefined) settings.whatsapp.apiKey = whatsapp.apiKey;
        if (whatsapp.phone !== undefined) settings.whatsapp.phone = whatsapp.phone;
    }
    if (sms) {
        if (sms.provider !== undefined && sms.provider !== 'mtn-tinda') {
            throw httpError('Le seul fournisseur SMS configuré est MTN Tinda Congo.', 422);
        }
        if (sms.senderId !== undefined) {
            const senderId = String(sms.senderId || '').trim();
            if (senderId.length > 11) throw httpError('Le Sender ID MTN doit faire au maximum 11 caractères.', 422);
            settings.sms.senderId = senderId;
        }
        if (sms.enabled !== undefined) {
            if (typeof sms.enabled !== 'boolean') throw httpError('Le statut SMS doit être booléen.', 422);
            const nextSms = {
                ...(settings.sms?.toObject ? settings.sms.toObject() : settings.sms || {}),
                enabled: sms.enabled,
                provider: 'mtn-tinda',
            };
            const messaging = require('../services/adminMessaging.service');
            if (sms.enabled && !messaging.getMtnSmsStatus(nextSms).ready && !(await relayStatus(req)).configured) {
                throw httpError('Configure MTN Tinda ou associe un téléphone avant d’activer les SMS.', 503);
            }
            settings.sms.enabled = sms.enabled;
        }
        settings.sms.provider = 'mtn-tinda';
    }
    if (messageTemplates) {
        Object.assign(settings.messageTemplates, messageTemplates);
    }
    
    await settings.save();
    
    await logAdminAction(req, 'settings_updated', {
        extra: { updatedFields: Object.keys(req.body) },
    });
    
    const value = settings.toObject ? settings.toObject() : { ...settings };
    value.sms = { ...(value.sms || {}), provider: 'mtn-tinda', senderId: value.sms?.senderId || '' };
    const messaging = require('../services/adminMessaging.service');
    const mtnTinda = messaging.getMtnSmsStatus(value.sms || {});
    value.smsStatus = {
        ...mtnTinda,
        mtnTinda,
        simGateway: (await relayStatus(req)),
    };
    sendResponse(res, value, 'Paramètres mis à jour');
});

// ═══════════════════════════════════════════════════════════════════════════════
// MESSAGERIE (EMAIL + WHATSAPP + SMS MTN TINDA)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * POST /admin/messaging/send
 * Envoyer un message (email et/ou WhatsApp) à des utilisateurs
 * Body: {
 *   target: 'all' | 'free' | 'basic' | 'premium' | 'expiring' | 'custom',
 *   userIds?: string[],       // si target='custom'
 *   channel: 'email' | 'whatsapp' | 'both',
 *   subject: string,          // pour email
 *   message: string,
 *   templateKey?: string,     // optionnel: utiliser un template prédéfini
 * }
 */
exports.sendMessage = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
    
    const { target, userIds, channel, subject, message, templateKey } = req.body;
    const smsProvider = req.body?.smsProvider || 'mtn-tinda';
    const campaignId = crypto.randomUUID();
    
    if (!target || !channel || !message) {
        throw httpError('Champs requis : target, channel, message', 400);
    }
    
    // Charger les paramètres pour WhatsApp config et templates
    let settings = await AdminSettings.findOne();
    if (!settings) settings = await AdminSettings.create({});

    const requestsSms = channel === 'sms' || channel === 'email_sms';
    if (requestsSms) {
        const messaging = require('../services/adminMessaging.service');
        if (!['mtn-tinda', 'sim-gateway'].includes(smsProvider)) throw httpError('Fournisseur SMS invalide.', 422);
        if (settings.sms?.enabled !== true) throw httpError('Le canal SMS est désactivé dans les paramètres admin.', 503);
        if (smsProvider === 'mtn-tinda' && !messaging.getMtnSmsStatus(settings.sms).ready) throw httpError('MTN Tinda n’est pas configuré et activé.', 503);
        if (smsProvider === 'sim-gateway' && !(await relayStatus(req)).configured) throw httpError('La passerelle SIM n’est pas configurée côté serveur.', 503);
    }

    // Templates propres : on ne garde que les nouveaux (les anciens sont supprimés).
    const cleanTemplates = getMessageTemplates();
    const dbTemplates = (settings.messageTemplates && typeof settings.messageTemplates === 'object' && !Array.isArray(settings.messageTemplates))
        ? settings.messageTemplates : {};
    const templates = { ...cleanTemplates };
    for (const k of Object.keys(dbTemplates)) {
        if (Object.prototype.hasOwnProperty.call(cleanTemplates, k)) templates[k] = dbTemplates[k];
    }
    
    // Construire le filtre utilisateur
    let filter = {};
    switch (target) {
        case 'all':
            filter = { status: 'active' };
            break;
        case 'free':
            filter = { $or: [{ premiumPlan: 'free' }, { premiumPlan: null }], status: 'active' };
            break;
        case 'basic':
            filter = { premiumPlan: 'basic', status: 'active' };
            break;
        case 'premium':
            filter = { premiumPlan: 'premium', status: 'active' };
            break;
        case 'expiring':
            filter = {
                premiumPlan: { $in: ['basic', 'premium'] },
                premiumUntil: { $gte: new Date(), $lte: new Date(Date.now() + (settings.alerts?.expiringDaysBefore || 7) * 24 * 60 * 60 * 1000) },
            };
            break;
        case 'inactive':
            filter = {
                status: 'active',
                lastLogin: { $lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) }, // Pas de connexion depuis 30+ jours
            };
            break;
        case 'no_activity':
            filter = {
                status: 'active',
                $or: [
                    { lastLogin: { $exists: false } },
                    { lastLogin: null },
                    { lastLogin: { $lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
                ],
            };
            break;
        case 'no_transaction': {
            // Trouver les users qui n'ont aucune transaction
            // Utiliser une agrégation pour trouver les userId dans TrividaTransaction
            let txUserIds = [];
            try {
                const TxModel = req.getModel('TrividaTransaction', TransactionSchema);
                txUserIds = await TxModel.distinct('userId');
            } catch (e) { /* model pas dispo */ }
            filter = {
                status: 'active',
                _id: { $nin: txUserIds },
            };
            break;
        }
        case 'outdated':
            // App pas à jour : version inconnue (ancienne app qui n'envoie pas
            // encore sa version) ou version inférieure à `latest` du manifeste.
            filter = { status: 'active' };
            break;
        case 'custom':
            if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
                throw httpError('userIds requis pour target=custom', 400);
            }
            filter = { _id: { $in: userIds } };
            break;
        default:
            throw httpError('target invalide. Valeurs: all, free, basic, premium, expiring, inactive, no_activity, outdated, custom', 400);
    }
    
    let users = await User.find(filter).select('name email telephone premiumPlan premiumUntil appVersion emailOptOut smsMarketingOptIn').lean();

    const sendsEmail = channel === 'email' || channel === 'both' || channel === 'email_sms';
    const manifest = readAppManifestFile();
    const updateUrl = manifest.playStoreUrl || DEFAULT_APP_MANIFEST.playStoreUrl;

    // Ciblage « app à mettre à jour » : version inconnue ou < latest.
    if (target === 'outdated') {
        users = users.filter(u => !u.appVersion || compareSemver(u.appVersion, manifest.latest) < 0);
    }

    // Anti-spam : les utilisateurs désinscrits ne reçoivent plus d'email.
    let skippedOptOut = 0;
    if (sendsEmail) {
        const before = users.length;
        users = users.filter(u => !u.emailOptOut && u.email);
        skippedOptOut = before - users.length;
    }
    
    if (users.length === 0) {
        throw httpError('Aucun utilisateur trouvé pour ce filtre', 404);
    }
    
    // Utiliser un template si spécifié
    let finalSubject = subject || 'Message Trivida';
    const finalMessage = message;
    
    if (templateKey && templates?.[templateKey]) {
        const tpl = templates[templateKey];
        finalSubject = tpl.subject;
        // Le template sera rendu pour chaque user individuellement
    }
    
    // Envoyer en lot (variables rendues individuellement)
    const results = [];
    const whatsappErrors = [];
    const smsErrors = [];
    // Cadence d'envoi : un rafale trop rapide déclenche les filtres anti-spam
    // du fournisseur (Brevo) et des boîtes de réception.
    const SEND_DELAY_MS = requestsSms
        ? (Number(process.env.MTN_BATCH_DELAY_MS) || 1000)
        : (Number(process.env.MESSAGING_SEND_DELAY_MS) || 400);
    for (const user of users) {
        const vars = {
            name: user.name || '',
            email: user.email || '',
            plan: user.premiumPlan || 'free',
            expiry: user.premiumUntil ? new Date(user.premiumUntil).toLocaleDateString('fr-FR') : '',
            version: manifest.latest || '',
            updateUrl: updateUrl,
            appVersion: user.appVersion || '',
        };
        
        // Rendre les variables {name}, {plan}, etc. dans le message et le sujet
        const tplBody = templateKey ? templates[templateKey]?.body : message;
        const tplSubject = templateKey ? templates[templateKey]?.subject : subject;
        const userMessage = renderTemplate(tplBody || message, vars);
        const userSubject = renderTemplate(tplSubject || subject || 'Message Trivida', vars);
        
        // Convertir en HTML pour l'email
        const htmlMessage = userMessage.replace(/\n/g, '<br>');
        const unsubscribeUrl = buildUnsubscribeUrl(user._id);
        
        // Envoyer email avec template pro Trivida
        let emailResult = null;
        if ((channel === 'email' || channel === 'both' || channel === 'email_sms') && user.email) {
            const { sendEmail } = require('../services/adminMessaging.service');
            const emailService = require('../../../../../dry/services/auth/email.service');
            const rawTemplate = emailService.loadTemplate('trivida-admin-message.html');
            // Pour une relance de mise à jour, le bouton pointe vers la boutique
            // (Play Store / App Store) au lieu de la page d'accueil.
            const isUpdate = String(templateKey || '').toLowerCase().startsWith('update');
            const ctaUrl = isUpdate ? updateUrl : emailService.resolveAppUrl('trivida');
            const ctaLabel = isUpdate ? 'Mettre à jour Trivida' : 'Ouvrir Trivida';
            let html;
            if (rawTemplate) {
                html = emailService.renderTemplate(rawTemplate, {
                    NAME: user.name || 'Utilisateur',
                    MESSAGE: htmlMessage,
                    SUBJECT: userSubject,
                    APP_URL: emailService.resolveAppUrl('trivida'),
                    CTA_URL: ctaUrl,
                    CTA_LABEL: ctaLabel,
                    UNSUBSCRIBE_URL: unsubscribeUrl,
                    YEAR: new Date().getFullYear(),
                });
            } else {
                // Fallback si template manquant
                html = `<div style="font-family:system-ui,sans-serif;max-width:600px;margin:0 auto;padding:20px;"><div style="background:linear-gradient(135deg,#006B4D,#005A41);color:white;padding:20px;border-radius:12px 12px 0 0;"><h1 style="margin:0;font-size:20px;">Trivida</h1></div><div style="background:#111413;padding:24px;border-radius:0 0 12px 12px;color:#e2e8f0;"><div style="line-height:1.8;font-size:15px;">${htmlMessage}</div><p style="font-size:12px;color:#94a3b8;margin-top:24px;"><a href="${unsubscribeUrl}" style="color:#94a3b8;">Se désinscrire</a></p></div></div>`;
            }
            emailResult = await sendEmail({
                to: user.email,
                subject: userSubject,
                html,
                // Version texte brut + en-têtes de désinscription : moins de spam.
                text: `${userMessage}\n\n---\nSe désinscrire : ${unsubscribeUrl}`,
                headers: {
                    'List-Unsubscribe': `<${unsubscribeUrl}>`,
                    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                },
            });
        }
        
        // Envoyer WhatsApp
        let whatsappResult = null;
        if ((channel === 'whatsapp' || channel === 'both') && settings.whatsapp?.enabled && user.telephone) {
            const { sendWhatsApp } = require('../services/adminMessaging.service');
            whatsappResult = await sendWhatsApp({
                phone: user.telephone,
                message: userMessage,
                apiKey: settings.whatsapp.apiKey,
            });
        }
        
        // Envoyer SMS
        let smsResult = null;
        if (requestsSms && user.smsMarketingOptIn === true && user.telephone) {
            if (smsProvider === 'sim-gateway') {
                const SmsGatewayMessage = require('../../../../../dry/core/relay/service').messages(req.appName);
                const queued = await SmsGatewayMessage.create({
                    direction: 'outbound', provider: 'sim-gateway', campaignId,
                    userId: user._id, phone: user.telephone, message: userMessage, status: 'queued',
                });
                smsResult = { success: true, queued: true, channel: 'sms', method: 'sim-gateway', id: String(queued._id) };
            } else {
                const { sendSMS } = require('../services/adminMessaging.service');
                smsResult = await sendSMS({
                    to: user.telephone,
                    message: userMessage,
                    smsConfig: { provider: smsProvider, senderId: settings.sms.senderId },
                });
                const SmsGatewayMessage = require('../../../../../dry/core/relay/service').messages(req.appName);
                await SmsGatewayMessage.create({
                    direction: 'outbound', provider: smsProvider, campaignId,
                    userId: user._id, phone: user.telephone, message: userMessage,
                    status: smsResult.success ? 'sent' : (/incertain|inaccessible/i.test(smsResult.error || '') ? 'unknown' : 'failed'),
                    providerMessageId: smsResult.providerReference || null,
                    errorMessage: smsResult.success ? null : String(smsResult.error || 'Échec fournisseur').slice(0, 300),
                    sentAt: smsResult.success ? new Date() : null,
                });
            }
        }
        
        // Seuls les canaux RÉELLEMENT tentés sont comptés : un canal non
        // tenté (désactivé, pas de téléphone…) n'est ni « envoyé » ni « échec ».
        const result = { total: 1 };
        if (emailResult) {
            result.email = { sent: emailResult.success ? 1 : 0, failed: emailResult.success ? 0 : 1 };
        }
        if (whatsappResult) {
            result.whatsapp = { sent: whatsappResult.success ? 1 : 0, failed: whatsappResult.success ? 0 : 1 };
            if (!whatsappResult.success) {
                whatsappErrors.push({ phone: whatsappResult.phone, error: whatsappResult.error, raw: whatsappResult.raw });
            }
        }
        if (smsResult) {
            result.sms = {
                sent: smsResult.success && !smsResult.queued ? 1 : 0,
                queued: smsResult.queued ? 1 : 0,
                failed: smsResult.success ? 0 : 1,
            };
            if (!smsResult.success) {
                const digits = String(user.telephone || '').replace(/\D/g, '');
                smsErrors.push({ phone: digits ? `••••${digits.slice(-4)}` : '', error: smsResult.error });
            }
        }
        
        results.push({
            user: { name: user.name, email: user.email },
            ...result,
        });

        if (users.length > 1) await new Promise(r => setTimeout(r, SEND_DELAY_MS));
    }
    
    // Résumé
    const summary = {
        total: users.length,
        channel,
        emailSent: results.reduce((s, r) => s + (r.email?.sent || 0), 0),
        emailFailed: results.reduce((s, r) => s + (r.email?.failed || 0), 0),
        whatsappSent: results.reduce((s, r) => s + (r.whatsapp?.sent || 0), 0),
        whatsappFailed: results.reduce((s, r) => s + (r.whatsapp?.failed || 0), 0),
        whatsappErrors,
        smsSent: results.reduce((s, r) => s + (r.sms?.sent || 0), 0),
        smsQueued: results.reduce((s, r) => s + (r.sms?.queued || 0), 0),
        smsFailed: results.reduce((s, r) => s + (r.sms?.failed || 0), 0),
        smsErrors,
        smsSkippedNoPhone: requestsSms ? users.filter((user) => !user.telephone).length : 0,
        smsSkippedNoConsent: requestsSms ? users.filter((user) => Boolean(user.telephone) && user.smsMarketingOptIn !== true).length : 0,
        skippedOptOut,
        warnings: analyzeSpamRisk(finalSubject, finalMessage),
    };
    
    await logAdminAction(req, 'message_sent', {
        extra: { target, channel, recipientCount: users.length, summary },
    });
    
    sendResponse(res, summary, `${users.length} message(s) envoyé(s) via ${channel}`);
});

exports.getSmsMessages = asyncHandler(async (req, res) => {
    const Model = require('../../../../../dry/core/relay/service').messages(req.appName);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const filter = {};
    if (['outbound', 'inbound'].includes(req.query.direction)) filter.direction = req.query.direction;
    if (['queued', 'leased', 'sending', 'sent', 'delivered', 'failed', 'unknown', 'received'].includes(req.query.status)) filter.status = req.query.status;
    if (['mtn-tinda', 'sim-gateway'].includes(req.query.provider)) filter.provider = req.query.provider;
    const messages = await Model.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
    sendResponse(res, messages, 'Historique SMS récupéré');
});

exports.retrySmsMessage = asyncHandler(async (req, res) => {
    const Model = require('../../../../../dry/core/relay/service').messages(req.appName);
    const message = await Model.findOneAndUpdate(
        { _id: req.params.id, direction: 'outbound', provider: 'sim-gateway', status: 'failed' },
        { $set: { status: 'queued', attempts: 0, nextAttemptAt: new Date(), leaseToken: null, leaseExpiresAt: null, errorCode: null, errorMessage: null } },
        { returnDocument: 'after' }
    );
    if (!message) throw httpError('Seul un SMS passerelle en échec confirmé peut être relancé. Les résultats incertains ne sont pas relançables automatiquement.', 409);
    sendResponse(res, { id: String(message._id), status: message.status }, 'SMS remis dans la file de la passerelle');
});

/**
 * POST /admin/messaging/test-whatsapp
 * Tester l'envoi WhatsApp via CallMeBot avec la configuration courante (ou des valeurs fournies)
 * Body: { phone?, apiKey?, message? }
 * Renvoie la réponse brute de CallMeBot pour identifier l'erreur.
 */
exports.testWhatsApp = asyncHandler(async (req, res) => {
    const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
    let settings = await AdminSettings.findOne();
    if (!settings) settings = await AdminSettings.create({});

    const phone = (req.body && req.body.phone) ? req.body.phone : (settings.whatsapp?.phone || '');
    const apiKey = (req.body && req.body.apiKey) ? req.body.apiKey : (settings.whatsapp?.apiKey || '');
    const message = (req.body && req.body.message) ? req.body.message : 'Test Trivida WhatsApp';

    const { testWhatsApp } = require('../services/adminMessaging.service');
    const result = await testWhatsApp({ phone, apiKey, message });
    sendResponse(res, result, result.success ? 'Test WhatsApp réussi' : 'Test WhatsApp échoué');
});

/**
 * GET /admin/messaging/whatsapp-links
 * Générer des liens wa.me personnalisés pour chaque utilisateur ciblé.
 * Query: target, message (optionnel, avec variables {name}, {plan}, ...)
 * Retourne une liste { name, phone, url }.
 */
exports.getWhatsAppLinks = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);

    let settings = await AdminSettings.findOne();
    if (!settings) settings = await AdminSettings.create({});

    const manifest = readAppManifestFile();
    const updateUrl = manifest.playStoreUrl || DEFAULT_APP_MANIFEST.playStoreUrl;

    const target = String(req.query.target || 'all');
    const rawMessage = String(req.query.message || '');

    let filter = {};
    switch (target) {
        case 'all':
            filter = { status: 'active' };
            break;
        case 'free':
            filter = { $or: [{ premiumPlan: 'free' }, { premiumPlan: null }], status: 'active' };
            break;
        case 'basic':
            filter = { premiumPlan: 'basic', status: 'active' };
            break;
        case 'premium':
            filter = { premiumPlan: 'premium', status: 'active' };
            break;
        case 'expiring':
            filter = {
                premiumPlan: { $in: ['basic', 'premium'] },
                premiumUntil: { $gte: new Date(), $lte: new Date(Date.now() + (settings.alerts?.expiringDaysBefore || 7) * 24 * 60 * 60 * 1000) },
            };
            break;
        case 'inactive':
            filter = { status: 'active', lastLogin: { $lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } };
            break;
        case 'no_activity':
            filter = {
                status: 'active',
                $or: [
                    { lastLogin: { $exists: false } },
                    { lastLogin: null },
                    { lastLogin: { $lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
                ],
            };
            break;
        case 'no_transaction': {
            let txUserIds = [];
            try {
                const TxModel = req.getModel('TrividaTransaction', TransactionSchema);
                txUserIds = await TxModel.distinct('userId');
            } catch (e) { /* model pas dispo */ }
            filter = { status: 'active', _id: { $nin: txUserIds } };
            break;
        }
        case 'outdated':
            filter = { status: 'active' };
            break;
        case 'custom': {
            const userIds = Array.isArray(req.query.userIds) ? req.query.userIds : [];
            filter = { _id: { $in: userIds } };
            break;
        }
        default:
            throw httpError('target invalide', 400);
    }

    let users = await User.find(filter).select('name email telephone premiumPlan premiumUntil appVersion').lean();

    if (target === 'outdated') {
        users = users.filter(u => !u.appVersion || compareSemver(u.appVersion, manifest.latest) < 0);
    }

    users = users.filter(u => u.telephone);

    if (users.length === 0) {
        return sendResponse(res, [], 'Aucun utilisateur avec numéro de téléphone');
    }

    const normalize = (p) => String(p || '').replace(/[^0-9]/g, '');

    const links = users.map(u => {
        const vars = {
            name: u.name || '',
            email: u.email || '',
            plan: u.premiumPlan || 'free',
            expiry: u.premiumUntil ? new Date(u.premiumUntil).toLocaleDateString('fr-FR') : '',
            version: manifest.latest || '',
            updateUrl: updateUrl,
            appVersion: u.appVersion || '',
        };
        const { renderTemplate } = require('../services/adminMessaging.service');
        const rendered = rawMessage ? renderTemplate(rawMessage, vars) : '';
        const phone = normalize(u.telephone);
        if (!phone) return null;
        const url = `https://wa.me/${phone}${rendered ? '?text=' + encodeURIComponent(rendered) : ''}`;
        return { name: u.name || '', phone, url };
    }).filter(Boolean);

    sendResponse(res, links, `${links.length} lien(s) WhatsApp`);
});

/**
 * GET /admin/messaging/templates
 * Récupérer les templates de messages disponibles
 */
exports.getMessageTemplates = asyncHandler(async (req, res) => {
    const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
    let settings = await AdminSettings.findOne();
    if (!settings) settings = await AdminSettings.create({});

    const cleanTemplates = getMessageTemplates();
    const dbTemplates = (settings.messageTemplates && typeof settings.messageTemplates === 'object' && !Array.isArray(settings.messageTemplates))
        ? settings.messageTemplates : {};
    const templates = { ...cleanTemplates };
    for (const k of Object.keys(dbTemplates)) {
        if (Object.prototype.hasOwnProperty.call(cleanTemplates, k)) templates[k] = dbTemplates[k];
    }
    sendResponse(res, templates, 'Templates récupérés');
});

// ═══════════════════════════════════════════════════════════════════════════════
// DASHBOARD PERFORMANCE & AUDIT
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/performance/dashboard
 * Dashboard complet de performance Trivida
 * Combine : users, sync, IA, entités, revenus, santé
 */
exports.getPerformanceDashboard = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    
    // ── Requêtes parallèles ────────────────────────────────────────────
    const [
        // Utilisateurs
        totalUsers, activeUsers, newWeek, newMonth, activeToday,
        premiumUsers, basicUsers, freeUsers, deletedUsers, lockedUsers,
        // Sync
        usersSyncToday, usersSyncWeek, usersNeverSynced, totalDeviceIds,
        // IA
        aiRequestsToday, usersWithAI, usersQuotaReached,
        // Entités
        totalTransactions, totalCustomers, totalActivities,
        totalDebts, totalSavingsGoals, totalInvoices,
        totalStocks, totalProducts, totalBusinessProfiles,
    ] = await Promise.all([
        User.countDocuments({}),
        User.countDocuments({ status: 'active' }),
        User.countDocuments({ createdAt: { $gte: oneWeekAgo } }),
        User.countDocuments({ createdAt: { $gte: oneMonthAgo } }),
        User.countDocuments({ lastLogin: { $gte: today } }),
        User.countDocuments({ premiumPlan: 'premium', status: 'active' }),
        User.countDocuments({ premiumPlan: 'basic', status: 'active' }),
        User.countDocuments({ $or: [{ premiumPlan: 'free' }, { premiumPlan: null }], status: 'active' }),
        User.countDocuments({ status: 'deleted' }),
        User.countDocuments({ lockUntil: { $gt: now } }),
        User.countDocuments({ lastSyncAt: { $gte: oneDayAgo } }),
        User.countDocuments({ lastSyncAt: { $gte: oneWeekAgo } }),
        User.countDocuments({ lastSyncAt: null }),
        User.aggregate([{ $unwind: '$deviceIds' }, { $count: 'total' }]).then(r => r[0]?.total || 0),
        User.aggregate([{ $group: { _id: null, t: { $sum: '$aiRequestsToday' } } }]).then(r => r[0]?.t || 0),
        User.countDocuments({ aiRequestsToday: { $gt: 0 } }),
        User.countDocuments({ aiRequestsToday: { $gte: 5 } }),
        countEntity(req, 'TrividaTransaction', TransactionSchema),
        countEntity(req, 'TrividaCustomer', CustomerSchema),
        countEntity(req, 'TrividaActivity', ActivitySchema),
        countEntity(req, 'TrividaDebt', DebtSchema),
        countEntity(req, 'TrividaSavingsGoal', SavingsGoalSchema),
        countEntity(req, 'TrividaInvoice', InvoiceSchema),
        countEntity(req, 'TrividaStock', StockSchema),
        countEntity(req, 'TrividaProductCatalog', ProductCatalogSchema),
        countEntity(req, 'TrividaBusinessProfile', BusinessProfileSchema),
    ]);
    
    // Intel : moyennes des profils (streak, santé financière, profils renseignés)
    let intelSummary = { profiles: 0, avgStreak: 0, avgHealthScore: 0 };
    try {
        const intelAgg = await User.aggregate([
            { $match: { status: 'active' } },
            { $group: {
                _id: null,
                avgStreak: { $avg: { $ifNull: ['$intelProfile.streak', 0] } },
                avgHealth: { $avg: { $ifNull: ['$intelProfile.healthScore', 0] } },
                profiles: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$intelProfile.mainGoal', null] }, null] }, 1, 0] } },
            } },
        ]);
        intelSummary = {
            profiles: intelAgg[0]?.profiles || 0,
            avgStreak: Math.round(intelAgg[0]?.avgStreak || 0),
            avgHealthScore: Math.round(intelAgg[0]?.avgHealth || 0),
        };
    } catch (e) { /* intelProfile absent */ }

    // Revenus
    let settings = null;
    try {
        const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
        settings = await AdminSettings.findOne();
    } catch (e) { /* pas encore de settings */ }
    
    const prices = settings?.planPrices || { basic: 1500, premium: 3500 };
    const estimatedRevenue = (basicUsers * prices.basic) + (premiumUsers * prices.premium);
    const expiringIn7Days = await User.countDocuments({
        premiumPlan: { $in: ['basic', 'premium'] },
        premiumUntil: { $gte: now, $lte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000) },
    });
    
    // Taux de conversion
    const conversionRate = activeUsers > 0 ? Math.round(((premiumUsers + basicUsers) / activeUsers) * 100) : 0;
    const syncRate = activeUsers > 0 ? Math.round((usersSyncWeek / activeUsers) * 100) : 0;
    const dauRatio = activeUsers > 0 ? Math.round((activeToday / activeUsers) * 100) : 0;
    
    // Score de santé global (0-100)
    const healthScore = Math.min(100, Math.round(
        (syncRate * 0.3) +
        (conversionRate * 0.2) +
        (dauRatio * 0.2) +
        (Math.max(0, 100 - (lockedUsers * 5)) * 0.15) +
        (Math.max(0, 100 - (deletedUsers > 0 ? (deletedUsers / totalUsers * 100) : 0)) * 0.15)
    ));
    
    sendResponse(res, {
        // Synthèse
        healthScore,
        // Utilisateurs
        users: { total: totalUsers, active: activeUsers, newWeek, newMonth, activeToday, premium: premiumUsers, basic: basicUsers, free: freeUsers, deleted: deletedUsers, locked: lockedUsers },
        // Sync
        sync: { today: usersSyncToday, week: usersSyncWeek, neverSynced: usersNeverSynced, devices: totalDeviceIds, syncRate },
        // IA
        ai: { requestsToday: aiRequestsToday, activeUsers: usersWithAI, quotaReached: usersQuotaReached, quotaLimit: settings?.aiQuotaPerDay || 3 },
        // Entités
        entities: { transactions: totalTransactions, customers: totalCustomers, activities: totalActivities, debts: totalDebts, savingsGoals: totalSavingsGoals, invoices: totalInvoices, stocks: totalStocks, products: totalProducts, businessProfiles: totalBusinessProfiles },
        // Scans & Intel
        scans: await countScans(req),
        intel: intelSummary,
        avgStreak: intelSummary.avgStreak,
        avgHealthScore: intelSummary.avgHealthScore,
        // Revenus
        revenue: { estimatedMonthly: estimatedRevenue, expiringIn7Days, planPrices: prices },
        // Ratios
        ratios: { conversionRate, syncRate, dauRatio },
    }, 'Dashboard de performance');
});

/**
 * GET /admin/intel/overview
 * Vue d'ensemble de l'intelligence Trivida Intel.
 */
exports.getIntelOverview = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const now = new Date();
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    
    // Users avec intelProfile
    let intelUsers = 0, profilesCompleted = 0, avgHealth = 0, avgStreak = 0;
    try {
        intelUsers = await User.countDocuments({
            'intelProfile': { $exists: true, $ne: null },
            status: 'active',
        });
        profilesCompleted = await User.countDocuments({
            'intelProfile.mainGoal': { $exists: true, $ne: null, $ne: '' },
            status: 'active',
        });
        const healthAgg = await User.aggregate([
            { $match: { 'intelProfile.healthScore': { $gt: 0 }, status: 'active' } },
            { $group: { _id: null, avg: { $avg: '$intelProfile.healthScore' }, avgStreak: { $avg: '$intelProfile.streak' } } },
        ]);
        avgHealth = Math.round(healthAgg[0]?.avg || 0);
        avgStreak = Math.round(healthAgg[0]?.avgStreak || 0);
    } catch (e) { /* intelProfile pas encore sur tous les users */ }
    
    const totalActive = await User.countDocuments({ status: 'active' });
    const profilesCompletionRate = totalActive > 0 ? Math.round((profilesCompleted / totalActive) * 100) : 0;
    
    // Usage réel des moteurs Intel : les événements analytics sont la seule
    // source de vérité. Aucune valeur n'est estimée par un coefficient
    // arbitraire (l'ancien code faisait insights = décisions × 0.3 et
    // prédictions = décisions × 0.15, ce qui affichait des chiffres inventés).
    let decisionsAnalyzed = 0, predictionsMade = 0, insightsGenerated = 0, challengesActive = 0;
    let lifeosEngagement = 0, decisionEngagement = 0, predictiveEngagement = 0, growthEngagement = 0;

    // Chaque indicateur dit s'il repose sur une mesure réelle. L'admin affiche
    // « Non instrumenté » quand c'est false, au lieu d'un 0 trompeur.
    const dataAvailability = {
        decisionsAnalyzed: false,
        insightsGenerated: false,
        predictionsMade: false,
        challengesActive: false,
        lifeosEngagement: false,
        decisionEngagement: false,
        predictiveEngagement: false,
        growthEngagement: false,
    };

    try {
        const AnalyticsEventSchema = require('../../analytics/model/analyticsEvent.schema');
        const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);

        const countEvents = (event) => EventModel.countDocuments({ event, date: { $gte: oneMonthAgo } });
        const distinctUsers = async (event) => {
            const rows = await EventModel.aggregate([
                { $match: { event, date: { $gte: oneMonthAgo } } },
                { $group: { _id: '$userId' } },
                { $count: 'users' },
            ]);
            return rows[0]?.users || 0;
        };

        const [
            aiQuestions,
            challengeStarted,
            aiUsers,
            challengeUsers,
            lifeosUsers,
        ] = await Promise.all([
            countEvents('ai_question_sent'),
            countEvents('challenge_started'),
            distinctUsers('ai_question_sent'),
            distinctUsers('challenge_started'),
            distinctUsers('lifeos_opened'),
        ]);

        const pct = (n) => (totalActive > 0 ? Math.round((n / totalActive) * 100) : 0);

        // Tant qu'aucun événement n'a jamais été reçu, on ne peut pas distinguer
        // « le moteur n'est pas utilisé » de « le mobile n'émet rien » : les
        // indicateurs sont marqués non instrumentés au lieu d'afficher un 0
        // présenté comme une mesure.
        const anyEvents = aiQuestions + challengeStarted + lifeosUsers;
        const measured = anyEvents > 0;

        decisionsAnalyzed = aiQuestions;
        dataAvailability.decisionsAnalyzed = measured;

        challengesActive = challengeUsers;
        dataAvailability.challengesActive = measured;

        lifeosEngagement = pct(lifeosUsers);
        dataAvailability.lifeosEngagement = measured;

        decisionEngagement = pct(aiUsers);
        dataAvailability.decisionEngagement = measured;

        growthEngagement = pct(challengeUsers);
        dataAvailability.growthEngagement = measured;

        // insightsGenerated / predictionsMade / predictiveEngagement restent à 0 :
        // le mobile n'émet encore aucun événement pour ces moteurs. Les estimer
        // serait mentir sur la donnée.
    } catch (e) { /* analytics non disponible : indicateurs non instrumentés */ }

    sendResponse(res, {
        activeIntelUsers: intelUsers,
        activeUsers: totalActive,
        profilesCompleted,
        profilesCompletionRate,
        avgHealthScore: avgHealth,
        avgStreak,
        decisionsAnalyzed,
        predictionsMade,
        insightsGenerated,
        challengesActive,
        lifeosEngagement,
        decisionEngagement,
        predictiveEngagement,
        growthEngagement,
        dataAvailability,
    }, 'Intel overview récupéré');
});

/**
 * GET /admin/intel/profiles
 * Liste paginée des profils Intel utilisateurs.
 */
exports.getIntelProfiles = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    
    const filter = { status: 'active' };
    if (req.query.search) {
        const re = new RegExp(req.query.search, 'i');
        filter.$or = [{ name: re }, { email: re }];
    }
    
    const [users, total] = await Promise.all([
        User.find(filter)
            .select('name email intelProfile lastSyncAt createdAt')
            .sort({ 'intelProfile.healthScore': -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        User.countDocuments(filter),
    ]);
    
    sendResponse(res, users, 'Profils Intel récupérés', true, {
        page, limit, total, pages: Math.ceil(total / limit),
    });
});

/**
 * GET /admin/intel/health
 * Dashboard HealthScore : moyenne, distribution, par ville, par plan.
 */
exports.getIntelHealth = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    
    // Score moyen + compteur
    const healthAgg = await User.aggregate([
        { $match: { 'intelProfile.healthScore': { $gt: 0 }, status: 'active' } },
        {
            $group: {
                _id: null,
                avgScore: { $avg: '$intelProfile.healthScore' },
                avgSavings: { $avg: '$intelProfile.healthScoreBreakdown.savings' },
                avgBudget: { $avg: '$intelProfile.healthScoreBreakdown.budget' },
                avgDebts: { $avg: '$intelProfile.healthScoreBreakdown.debts' },
                avgRegularity: { $avg: '$intelProfile.healthScoreBreakdown.regularity' },
                total: { $sum: 1 },
            },
        },
    ]);
    
    const stats = healthAgg[0] || { avgScore: 0, avgSavings: 0, avgBudget: 0, avgDebts: 0, avgRegularity: 0, total: 0 };
    
    // Distribution (0-20, 21-40, 41-60, 61-80, 81-100)
    const distribution = await User.aggregate([
        { $match: { 'intelProfile.healthScore': { $gt: 0 }, status: 'active' } },
        {
            $bucket: {
                groupBy: '$intelProfile.healthScore',
                boundaries: [0, 21, 41, 61, 81, 101],
                default: 'other',
                output: { count: { $sum: 1 } },
            },
        },
    ]);
    const distLabels = ['0-20', '21-40', '41-60', '61-80', '81-100'];
    const distributionData = distLabels.map((label, i) => ({
        range: label,
        count: distribution.find(d => d._id === [0, 21, 41, 61, 81][i])?.count || 0,
    }));
    
    // Par plan
    const byPlan = await User.aggregate([
        { $match: { 'intelProfile.healthScore': { $gt: 0 }, status: 'active' } },
        { $group: { _id: '$premiumPlan', avg: { $avg: '$intelProfile.healthScore' }, count: { $sum: 1 } } },
        { $sort: { avg: -1 } },
    ]);
    
    // Progression / Chute (comparaison streak récent)
    const improving = await User.countDocuments({
        'intelProfile.healthScore': { $gte: 60 },
        'intelProfile.streak': { $gte: 5 },
        status: 'active',
    });
    const declining = await User.countDocuments({
        'intelProfile.healthScore': { $lt: 30 },
        status: 'active',
        'intelProfile.healthScore': { $gt: 0 },
    });
    
    // healthScoreBreakdown n'existe ni dans le schéma ni dans aucune écriture :
    // on renvoie null (affiché « n/d ») plutôt qu'un 0 qui simule une mesure.
    const breakdownAvailable = false;

    sendResponse(res, {
        avgScore: stats.total > 0 ? Math.round(stats.avgScore) : null,
        totalScored: stats.total,
        avgSavings: null,
        avgBudget: null,
        avgDebts: null,
        avgRegularity: null,
        instrumented: {
            breakdown: breakdownAvailable,
            weeklyTrend: false,
            byCity: false,
            topImproving: false,
            topDeclining: false,
        },
        improving,
        declining,
        distribution: distributionData,
        byPlan: byPlan.map(p => ({ name: p._id || 'free', avg: Math.round(p.avg), count: p.count })),
        byCity: [],
        topImproving: [],
        topDeclining: [],
        weeklyTrend: [],
    }, 'HealthScore récupéré');
});

/**
 * Helper : compter une entité en toute sécurité
 */
async function countEntity(req, modelName, schema) {
    try {
        const Model = req.getModel(modelName, schema);
        return await Model.countDocuments({ deleted: { $ne: true } });
    } catch (e) {
        return 0;
    }
}

/** Nombre de scans de reçus enregistrés dans les événements analytics. */
async function countScans(req) {
    try {
        const AnalyticsEventSchema = require('../../analytics/model/analyticsEvent.schema');
        const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
        return await EventModel.countDocuments({
            event: { $in: ['receipt_scanned', 'receipt_scan', 'scan_receipt'] },
        });
    } catch (e) {
        return 0;
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// SEED ADMINS — endpoint temporaire pour créer admin + superadmin
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * POST /admin/seed-admins
 * Crée admin + superadmin si absents.
 * Ça ne doit être appelé qu'UNE SEULE FOIS par tenant (première initialisation).
 * Aprés ça, désactiver l'endpoint ou lever le secret dans le .env (voir route).
 */
exports.seedAdmins = asyncHandler(async (req, res) => {
    // Le routeur injecte déjà req.body.secret == config.seedAdminSecret,
    // mais on re-vérifie pour rester robuste si le routeur est monté ailleurs.
    const { secret } = req.body || {};
    const configuredSecret = config.seedAdminSecret;
    if (!configuredSecret) throw httpError('SEED_ADMIN_SECRET non configuré', 503);
    if (!secret || secret !== configuredSecret) {
        throw httpError('Secret invalide ou manquant', 403);
    }

    const User = req.getModel('User');

    // Empêcher les appels répétés : si les deux comptes existent déjà,
    // on répond simplement sans réécrire les mots de passe.
    const superadmin = await User.findOne({ email: 'superadmin@trivida.app' }).select('+password');
    const admin = await User.findOne({ email: 'admin@trivida.app' }).select('+password');
    if (superadmin && admin && superadmin.role === 'superadmin' && admin.role === 'admin') {
        return sendResponse(res, {
            accounts: [
                { email: 'superadmin@trivida.app', action: 'already_exists', role: 'superadmin' },
                { email: 'admin@trivida.app', action: 'already_exists', role: 'admin' },
            ],
            schemaInfo: { roleEnum: (User.schema.path('role')?.enumValues || ['user', 'admin']), hasSuperadmin: User.schema.path('role')?.enumValues?.includes('superadmin') },
        }, 'Seed admins déjà effectué');
    }
    const results = [];

    // On crée les deux avec role 'admin' d'abord (compatible tout schema)
    const accounts = [
        {
            name: 'Super Admin Trivida',
            email: 'superadmin@trivida.app',
            password: process.env.SEED_ADMIN_PASSWORD || 'Trivida@2026',
            telephone: '+242060000000',
            desiredRole: 'superadmin',
        },
        {
            name: 'Admin Trivida',
            email: 'admin@trivida.app',
            password: 'Trivida@2026',
            telephone: '+242060000001',
            desiredRole: 'admin',
        },
    ];

    // Vérifier si le schema supporte 'superadmin'
    const roleField = User.schema.path('role');
    const enumValues = roleField && roleField.enumValues ? roleField.enumValues : ['user', 'admin'];
    const hasSuperadmin = enumValues.includes('superadmin');

    for (const acct of accounts) {
        const existing = await User.findOne({ email: acct.email }).select('+password');
        if (existing) {
            // Mettre à jour le role si possible
            if (existing.role !== acct.desiredRole) {
                if (hasSuperadmin || acct.desiredRole === 'admin') {
                    // Mise à jour via save (validé par le schema)
                    existing.role = acct.desiredRole;
                    await existing.save();
                    results.push({ email: acct.email, action: 'role_updated', role: acct.desiredRole });
                } else {
                    // Schema ne supporte pas 'superadmin', mettre en admin
                    results.push({ email: acct.email, action: 'role_kept_admin', note: 'Schema ne supporte pas superadmin encore' });
                }
            } else {
                results.push({ email: acct.email, action: 'already_exists', role: acct.role });
            }
        } else {
            // Créer avec 'admin' d'abord (safe pour tout schema)
            const createRole = acct.desiredRole === 'admin' ? 'admin' : 'admin';
            const user = await User.create({
                name: acct.name,
                email: acct.email,
                password: acct.password,
                telephone: acct.telephone,
                role: createRole,
                status: 'active',
            });
            
            // Si on veut superadmin et que le schema le supporte, mettre à jour
            if (acct.desiredRole === 'superadmin' && hasSuperadmin) {
                user.role = 'superadmin';
                await user.save();
            }
            
            results.push({
                email: acct.email,
                action: 'created',
                role: acct.desiredRole === 'superadmin' && !hasSuperadmin ? 'admin' : acct.desiredRole,
                id: user._id,
                note: acct.desiredRole === 'superadmin' && !hasSuperadmin ? 'Schema ancien: créé en admin, met à jour après déploiement du nouveau schema' : undefined
            });
        }
    }

    // Info sur le schema
    sendResponse(res, {
        accounts: results,
        schemaInfo: {
            roleEnum: enumValues,
            hasSuperadmin
        }
    }, 'Seed admins terminé');
});

// ═══════════════════════════════════════════════════════════════════════════════
// ADMINISTRATEURS (CRUD)
// ═══════════════════════════════════════════════════════════════════════════════
const ADMIN_ROLES = ['admin', 'superadmin', 'support', 'analyst'];

function stripAdminUser(doc) {
    const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    delete obj.password;
    delete obj.refreshTokens;
    delete obj.resetCode;
    delete obj.resetCodeExpires;
    delete obj.apiKeyEnc;
    return obj;
}

/** GET /admin/admins — liste des comptes admin (admin, superadmin, support, analyst) */
exports.listAdmins = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const admins = await User.find({ role: { $in: ADMIN_ROLES } })
        .select('name email role status createdAt lastLogin')
        .sort({ createdAt: 1 })
        .lean();
    sendResponse(res, admins, 'Administrateurs récupérés');
});

/** POST /admin/admins — créer un administrateur */
exports.createAdmin = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const { name, email, password, role } = req.body || {};
    if (!name || !email || !password) {
        throw httpError('Nom, email et mot de passe obligatoires', 400);
    }
    if (typeof password !== 'string' || password.length < 6) {
        throw httpError('Le mot de passe doit contenir au moins 6 caractères', 400);
    }
    if (!ADMIN_ROLES.includes(role)) {
        throw httpError(`Rôle invalide. Valeurs acceptées : ${ADMIN_ROLES.join(', ')}`, 400);
    }
    const normalizedEmail = String(email).toLowerCase().trim();
    const existing = await User.findOne({ email: normalizedEmail }).lean();
    if (existing) {
        throw httpError('Un compte existe déjà avec cet email', 409);
    }
    const created = await User.create({
        name: String(name).trim(),
        email: normalizedEmail,
        password,
        role,
        status: 'active',
    });
    await logAdminAction(req, 'admin_create', { extra: { email: normalizedEmail, role } });
    sendResponse(res, stripAdminUser(created), 'Administrateur créé');
});

/** PATCH /admin/admins/:id — modifier nom et rôle */
exports.updateAdmin = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const admin = await User.findById(req.params.id);
    if (!admin || !ADMIN_ROLES.includes(admin.role)) {
        throw httpError('Administrateur introuvable', 404);
    }
    const { name, role } = req.body || {};
    if (role !== undefined) {
        if (!ADMIN_ROLES.includes(role)) {
            throw httpError(`Rôle invalide. Valeurs acceptées : ${ADMIN_ROLES.join(', ')}`, 400);
        }
        if (String(admin._id) === String(req.user._id) && role !== admin.role) {
            throw httpError('Vous ne pouvez pas modifier votre propre rôle', 400);
        }
        if (admin.role === 'superadmin' && role !== 'superadmin') {
            const superadmins = await User.countDocuments({ role: 'superadmin' });
            if (superadmins <= 1) {
                throw httpError('Impossible de rétrograder le dernier superadmin', 400);
            }
        }
        admin.role = role;
    }
    if (typeof name === 'string' && name.trim()) {
        admin.name = name.trim();
    }
    await admin.save();
    await logAdminAction(req, 'admin_update', { extra: { email: admin.email, role: admin.role, name: admin.name } });
    sendResponse(res, stripAdminUser(admin), 'Administrateur mis à jour');
});

/** DELETE /admin/admins/:id — retirer l'accès admin (le compte utilisateur reste) */
exports.deleteAdmin = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const admin = await User.findById(req.params.id);
    if (!admin || !ADMIN_ROLES.includes(admin.role)) {
        throw httpError('Administrateur introuvable', 404);
    }
    if (String(admin._id) === String(req.user._id)) {
        throw httpError('Vous ne pouvez pas retirer votre propre accès', 400);
    }
    if (admin.role === 'superadmin') {
        const superadmins = await User.countDocuments({ role: 'superadmin' });
        if (superadmins <= 1) {
            throw httpError('Impossible de supprimer le dernier superadmin', 400);
        }
    }
    admin.role = 'user';
    await admin.save();
    await logAdminAction(req, 'admin_delete', { extra: { email: admin.email } });
    sendResponse(res, { _id: admin._id }, 'Accès administrateur retiré');
});

// ═══════════════════════════════════════════════════════════════════════════════
// FEATURE FLAGS
// ═══════════════════════════════════════════════════════════════════════════════

async function getOrCreateAdminSettings(req) {
    const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
    let settings = await AdminSettings.findOne();
    if (!settings) settings = await AdminSettings.create({});
    return settings;
}

/** GET /admin/feature-flags */
exports.getFeatureFlags = asyncHandler(async (req, res) => {
    const settings = await getOrCreateAdminSettings(req);
    sendResponse(res, settings.featureFlags || {}, 'Feature flags récupérés');
});

/** PATCH /admin/feature-flags — Body: { flags: { ocr: { free: true, premium: true, global: false }, ... } } */
exports.updateFeatureFlags = asyncHandler(async (req, res) => {
    const { flags } = req.body || {};
    if (!flags || typeof flags !== 'object' || Array.isArray(flags)) {
        throw httpError('Le champ flags est obligatoire (objet)', 400);
    }
    const settings = await getOrCreateAdminSettings(req);
    settings.featureFlags = flags;
    settings.markModified('featureFlags');
    await settings.save();
    await logAdminAction(req, 'feature_flags_update', { extra: { keys: Object.keys(flags) } });
    sendResponse(res, settings.featureFlags, 'Feature flags sauvegardés');
});

// ═══════════════════════════════════════════════════════════════════════════════
// ABONNEMENTS — vue d'ensemble (plans, MRR estimé, essais)
// ═══════════════════════════════════════════════════════════════════════════════
// Tarifs de référence. Basic/premium sont lus dans settings.planPrices — la
// même source que la page Revenus — pour que les deux pages affichent toujours
// les mêmes prix. Business n'a pas de champ settings : il garde ce défaut.
const FALLBACK_ARPU = { basic: 2000, premium: 3500, business: 8000 };

exports.getSubscriptionsOverview = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const now = new Date();
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    let arpu = { ...FALLBACK_ARPU };
    try {
        const AdminSettings = req.getModel('TrividaAdminSettings', AdminSettingsSchema);
        const settings = await AdminSettings.findOne({}).lean();
        if (settings?.planPrices) {
            arpu = {
                basic: settings.planPrices.basic || FALLBACK_ARPU.basic,
                premium: settings.planPrices.premium || FALLBACK_ARPU.premium,
                business: FALLBACK_ARPU.business,
            };
        }
    } catch (e) { /* settings indisponible → défaut */ }

    const baseFilter = { status: { $nin: ['deleted', 'inactive'] } };
    const [
        totalUsers,
        freeUsers,
        basicUsers,
        premiumUsers,
        businessUsers,
        trialActive,
        trialExpired,
        newFreeUsers,
        canceledUsers,
    ] = await Promise.all([
        User.countDocuments(baseFilter),
        User.countDocuments({ ...baseFilter, $or: [{ premiumPlan: 'free' }, { premiumPlan: null }, { premiumPlan: { $exists: false } }] }),
        User.countDocuments({ ...baseFilter, premiumPlan: 'basic' }),
        User.countDocuments({ ...baseFilter, premiumPlan: 'premium' }),
        User.countDocuments({ ...baseFilter, premiumPlan: 'business' }),
        User.countDocuments({ premiumPlan: 'premium', premiumUntil: { $gt: now } }),
        User.countDocuments({ premiumPlan: 'premium', premiumUntil: { $lte: now } }),
        User.countDocuments({ ...baseFilter, createdAt: { $gte: oneMonthAgo }, $or: [{ premiumPlan: 'free' }, { premiumPlan: null }] }),
        User.countDocuments({ status: 'inactive' }),
    ]);

    const totalPaid = basicUsers + premiumUsers + businessUsers;
    const basicMRR = basicUsers * arpu.basic;
    const premiumMRR = premiumUsers * arpu.premium;
    const businessMRR = businessUsers * arpu.business;
    const totalMRR = basicMRR + premiumMRR + businessMRR;
    const conversionRate = totalUsers > 0 ? Math.round((totalPaid / totalUsers) * 100) : 0;
    const churnDenominator = totalPaid + canceledUsers;
    const churnRate = churnDenominator > 0 ? Math.round((canceledUsers / churnDenominator) * 100) : 0;
    const trialConversion = (trialExpired + premiumUsers) > 0
        ? Math.round((premiumUsers / (trialExpired + premiumUsers)) * 100)
        : 0;

    // Tendance MRR estimée sur 12 mois : nombre d'abonnés payants créés jusqu'à
    // la fin de chaque mois × tarif actuel.
    let mrrTrend = [];
    try {
        const paidAgg = await User.aggregate([
            { $match: { premiumPlan: { $in: ['basic', 'premium', 'business'] }, status: { $nin: ['deleted', 'inactive'] } } },
            { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, basic: { $sum: { $cond: [{ $eq: ['$premiumPlan', 'basic'] }, 1, 0] } }, premium: { $sum: { $cond: [{ $eq: ['$premiumPlan', 'premium'] }, 1, 0] } }, business: { $sum: { $cond: [{ $eq: ['$premiumPlan', 'business'] }, 1, 0] } } } },
        ]);
        let runningMRR = 0;
        for (let i = 11; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            const found = paidAgg.find(r => r._id === key);
            if (found) runningMRR += (found.basic || 0) * arpu.basic + (found.premium || 0) * arpu.premium + (found.business || 0) * arpu.business;
            const monthLabel = d.toLocaleDateString('fr-FR', { month: 'short' });
            mrrTrend.push({ month: `${monthLabel} ${String(d.getFullYear()).slice(-2)}`, mrr: runningMRR });
        }
    } catch (e) { mrrTrend = []; }

    sendResponse(res, {
        totalMRR,
        totalPaid,
        conversionRate,
        churnRate,
        freeUsers,
        basicUsers,
        premiumUsers,
        businessUsers,
        basicMRR,
        premiumMRR,
        businessMRR,
        basicConversion: totalUsers > 0 ? Math.round((basicUsers / totalUsers) * 100) : 0,
        premiumConversion: totalUsers > 0 ? Math.round((premiumUsers / totalUsers) * 100) : 0,
        businessConversion: totalUsers > 0 ? Math.round((businessUsers / totalUsers) * 100) : 0,
        trials: {
            new: newFreeUsers,
            active: trialActive,
            expired: trialExpired,
            conversionRate: trialConversion,
        },
        arpu,
        mrrTrend,
    }, 'Vue d\'ensemble des abonnements');
});

// ═══════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS — statistiques (push / in-app)
// ═══════════════════════════════════════════════════════════════════════════════
exports.getNotificationStats = asyncHandler(async (req, res) => {
    const AdminNotification = req.getModel('TrividaAdminNotification', AdminNotificationSchema);
    const docs = await AdminNotification.find({}).sort({ createdAt: -1 }).limit(500).lean();

    const total = docs.length;
    const opened = docs.filter(d => d.read).length;
    const byType = {};
    const hourBuckets = { '08:00': 0, '13:00': 0, '18:00': 0, '22:00': 0 };
    docs.forEach((d) => {
        if (d.type) byType[d.type] = (byType[d.type] || 0) + 1;
        const h = new Date(d.createdAt).getHours();
        const bucket = h < 11 ? '08:00' : h < 16 ? '13:00' : h < 20 ? '18:00' : '22:00';
        hourBuckets[bucket] = (hourBuckets[bucket] || 0) + 1;
    });
    const windows = {};
    Object.keys(hourBuckets).forEach((k) => { windows[k] = { sent: hourBuckets[k] }; });

    sendResponse(res, {
        sent: total,
        // Aucun suivi de délivrabilité réel : on ne fabrique pas de chiffre.
        delivered: null,
        opened,
        openRate: total > 0 ? Math.round((opened / total) * 100) : 0,
        errors: null,
        windows,
        byType,
        dataAvailability: { delivered: false, errors: false, recentCampaignsSent: false },
        recentCampaigns: docs.slice(0, 10).map(d => ({
            title: d.title,
            type: d.type,
            sent: null,
            openRate: d.read ? 100 : 0,
            createdAt: d.createdAt,
        })),
    }, 'Statistiques de notifications');
});

// ═══════════════════════════════════════════════════════════════════════════════
// INTEL — Growth, Decisions, Predictions (agrégats réels)
// ═══════════════════════════════════════════════════════════════════════════════

exports.getIntelGrowth = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const [badgesAgg, streakAgg, topStreaks] = await Promise.all([
        User.aggregate([
            { $match: { status: 'active' } },
            { $unwind: '$badges' },
            { $group: { _id: '$badges.id', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 12 },
        ]),
        User.aggregate([
            { $match: { 'intelProfile.streak': { $gt: 0 }, status: 'active' } },
            { $group: { _id: null, avg: { $avg: '$intelProfile.streak' }, count: { $sum: 1 } } },
        ]),
        User.find({ 'intelProfile.streak': { $gt: 0 }, status: 'active' })
            .sort({ 'intelProfile.streak': -1 })
            .limit(10)
            .select('name intelProfile.streak')
            .lean(),
    ]);

    let challengesCreated = 0, challengesCompleted = 0, challengeEventsSeen = false;
    try {
        const AnalyticsEventSchema = require('../../analytics/model/analyticsEvent.schema');
        const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
        [challengesCreated, challengesCompleted] = await Promise.all([
            EventModel.countDocuments({ event: 'challenge_started' }),
            EventModel.countDocuments({ event: 'challenge_completed' }),
        ]);
        challengeEventsSeen = (challengesCreated + challengesCompleted) > 0;
    } catch (e) { /* analytics pas encore alimenté */ }

    sendResponse(res, {
        challengesCreated: challengeEventsSeen ? challengesCreated : null,
        challengesCompleted: challengeEventsSeen ? challengesCompleted : null,
        successRate: challengeEventsSeen && challengesCreated > 0 ? Math.round((challengesCompleted / challengesCreated) * 100) : null,
        avgStreak: Math.round(streakAgg[0]?.avg || 0),
        badges: badgesAgg.map(b => ({ name: b._id, count: b.count })).filter(b => b.name),
        weeklyChallenges: [],
        topStreaks: topStreaks.map(u => ({ name: u.name, streak: Number(u.intelProfile?.streak) || 0 })),
        instrumented: {
            challenges: challengeEventsSeen,
            weeklyChallenges: false,
        },
    }, 'Growth Brain récupéré');
});

exports.getIntelDecisions = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const [aiAgg, byPlanAgg, analyticsCount] = await Promise.all([
        User.aggregate([
            { $group: { _id: null, total: { $sum: '$aiRequestsToday' }, active: { $sum: { $cond: [{ $gt: ['$aiRequestsToday', 0] }, 1, 0] } }, quotaReached: { $sum: { $cond: [{ $gte: ['$aiRequestsToday', 5] }, 1, 0] } } } },
        ]),
        User.aggregate([
            { $match: { status: 'active' } },
            { $group: { _id: { $ifNull: ['$premiumPlan', 'free'] }, count: { $sum: 1 } } },
        ]),
        (() => {
            try {
                const AnalyticsEventSchema = require('../../analytics/model/analyticsEvent.schema');
                const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
                return EventModel.countDocuments({ event: 'ai_question_sent' });
            } catch (e) { return 0; }
        })(),
    ]);

    const planMap = {};
    byPlanAgg.forEach(p => { planMap[p._id] = p.count; });
    const ai = aiAgg[0] || { total: 0, active: 0, quotaReached: 0 };
    const premium = planMap.premium || 0;
    const business = planMap.business || 0;
    const other = Object.entries(planMap).filter(([k]) => !['premium', 'business'].includes(k)).reduce((s, [, v]) => s + v, 0);

    sendResponse(res, {
        totalDecisions: ai.total,
        avgResponseTime: '—',
        errorRate: 0,
        quotaUsed: Math.min(100, Math.round((ai.total / Math.max(1, ai.active) / 5) * 100)) || 0,
        byPlan: { premium, business, other },
        // Aucune instrumentation de la catégorie des décisions n'existe côté
        // mobile : renvoyer une liste vide plutôt qu'une répartition inventée.
        categories: [],
        // Aucun compteur local n'est mesuré : null plutôt qu'un 0 inventé.
        localAnalyses: null,
        serverAnalyses: analyticsCount,
        totalAIRequests: ai.total,
        activeAIUsers: ai.active,
        quotaReachedUsers: ai.quotaReached,
        instrumented: {
            categories: false,
            avgResponseTime: false,
            errorRate: false,
            localAnalyses: false,
            serverAnalyses: analyticsCount > 0,
        },
    }, 'Decision Engine récupéré');
});

exports.getIntelPredictions = asyncHandler(async (req, res) => {
    const User = req.getModel('User');
    const [profilesCount, goalsAgg, insightsCount] = await Promise.all([
        User.countDocuments({ 'intelProfile.mainGoal': { $exists: true, $ne: null }, status: 'active' }),
        User.aggregate([
            { $match: { 'intelProfile.mainGoal': { $exists: true, $ne: null }, status: 'active' } },
            { $group: { _id: '$intelProfile.mainGoal', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
        ]),
        (() => {
            try {
                const AnalyticsEventSchema = require('../../analytics/model/analyticsEvent.schema');
                const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
                return EventModel.countDocuments({ event: 'ai_question_sent' });
            } catch (e) { return 0; }
        })(),
    ]);

    sendResponse(res, {
        totalPredictions: profilesCount,
        // Compteur d'événements `ai_question_sent` : ce n'est pas un compteur
        // d'insights — marqué non instrumenté tant qu'aucun événement n'arrive.
        insightsGenerated: insightsCount,
        insightsRead: 0,
        insightsIgnored: 0,
        readRate: 0,
        actedRate: 0,
        ignoredRate: 0,
        byType: goalsAgg.map(g => ({ type: g._id, count: g.count })).filter(g => g.type),
        localAnalyses: null,
        serverAnalyses: insightsCount,
        maxActiveInsights: 3,
        analysisPeriod: 30,
        usersWithActiveInsights: profilesCount,
        // Les taux d'engagement supposent des événements « insight lu / ignoré »
        // qui n'existent pas encore : marqués non instrumentés.
        instrumented: {
            readRate: false,
            actedRate: false,
            ignoredRate: false,
            insightsGenerated: insightsCount > 0,
            localAnalyses: false,
        },
    }, 'Predictive Engine récupéré');
});

async function relayStatus(req) {
    const {access}=require('../../../../../dry/core/relay/pairing');
    const connected=Boolean(await req.getModel('RelayDevice',access).exists({}));
    const configured=connected || require('../services/adminMessaging.service').getSimGatewayStatus().configured;
    return {configured,enabled:configured};
}