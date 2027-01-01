/**
 * Routes Admin — Trivida Admin Panel
 * 
 * Deux niveaux d'accès :
 *   - admin : lecture seule (users, stats, logs, export, messagerie)
 *   - superadmin : accès complet (settings, app update, modif users)
 * 
 * Base URL: /api/v1/trivida/admin/
 */
const express = require('express');
const router = express.Router();

const {
    adminLogin,
    getUsers,
    getUserById,
    getUserTransactions,
    updateUserStatus,
    updateUserPlan,
    getOverview,
    seedAdmins,
    getGrowth,
    getSyncStats,
    getAIStats,
    getAIHistory,
    getMetricsHistory,
    getRevenueStats,
    getEntityStats,
    getAdminLogs,
    getAppUpdate,
    updateAppManifest,
    getNotifications,
    markNotificationRead,
    markAllNotificationsRead,
    exportUsers,
    exportStats,
    exportMetrics,
    getSettings,
    updateSettings,
    sendMessage,
    getSmsMessages,
    retrySmsMessage,
    testWhatsApp,
    getWhatsAppLinks,
    getMessageTemplates,
    getPerformanceDashboard,
    getUsersEnriched,
    getIntelOverview,
    getIntelProfiles,
    getIntelHealth,
    listAdmins,
    createAdmin,
    updateAdmin,
    deleteAdmin,
    getFeatureFlags,
    updateFeatureFlags,
    getSubscriptionsOverview,
    getNotificationStats,
    getIntelGrowth,
    getIntelDecisions,
    getIntelPredictions,
} = require('../controller/admin.controller');

const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const requireSuperAdmin = require('../middleware/requireSuperAdmin');
const { withAudit } = require('../../../../../dry/middlewares/audit');
const sendResponse = require('../../../../../dry/utils/http/response');

// ─── AUTHENTIFICATION ─────────────────────────────────────────────────────────
router.post('/login', adminLogin);

// ─── SEED ADMINS — protégé (auth + superadmin) + secret env
// Utilisation temporaire uniquement pour la première initialisation du tenant Trivida.
// Ne jamais déployer en production avec le secret hardcodé TRIVIDA_SEED_2026.
// À la place, définir SEED_ADMIN_SECRET dans le .env du tenant.
const SEED_ADMIN_SECRET = process.env.SEED_ADMIN_SECRET;
if (!SEED_ADMIN_SECRET) { console.warn('SEED_ADMIN_SECRET non défini : endpoint seed-admins désactivé'); }
router.post('/seed-admins', protect, requireSuperAdmin(true), (req, res, next) => {
    if (!SEED_ADMIN_SECRET) return res.status(503).json({ success: false, message: 'SEED_ADMIN_SECRET non configure' });
    const { secret } = req.body;
    if (!secret || secret !== SEED_ADMIN_SECRET) {
        return res.status(403).json({ success: false, message: 'Secret invalide ou manquant' });
    }
    req.body = req.body || {};
    req.body.secret = SEED_ADMIN_SECRET;
    next();
}, seedAdmins);

// ─── ROUTES ADMIN (admin + superadmin) ──────────────────────────────────────

// Utilisateurs (lecture)
router.get('/users/enriched', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USERS_ENRICHED'), getUsersEnriched);
router.get('/users', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USERS'), getUsers);
router.get('/users/:id', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USER'), getUserById);
router.get('/users/:id/transactions', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USER_TRANSACTIONS'), getUserTransactions);

// Statistiques
router.get('/stats/overview', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_OVERVIEW'), getOverview);
router.get('/stats/growth', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_GROWTH'), getGrowth);
router.get('/stats/sync', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_SYNC'), getSyncStats);
router.get('/stats/ai', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_AI'), getAIStats);
router.get('/stats/ai/history', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_AI_HISTORY'), getAIHistory);
router.get('/stats/metrics/history', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_METRICS_HISTORY'), getMetricsHistory);
router.get('/stats/revenue', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_REVENUE'), getRevenueStats);
router.get('/stats/entities', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_ENTITIES'), getEntityStats);

// Notifications
router.get('/notifications/stats', protect, requireSuperAdmin(), withAudit('ADMIN_NOTIFICATION_STATS'), getNotificationStats);
router.get('/notifications', protect, requireSuperAdmin(), withAudit('ADMIN_GET_NOTIFICATIONS'), getNotifications);
router.patch('/notifications/:id/read', protect, requireSuperAdmin(), withAudit('ADMIN_READ_NOTIFICATION'), markNotificationRead);
router.patch('/notifications/read-all', protect, requireSuperAdmin(), withAudit('ADMIN_READ_ALL_NOTIFICATIONS'), markAllNotificationsRead);

// Export
router.get('/export/users', protect, requireSuperAdmin(), withAudit('ADMIN_EXPORT_USERS'), exportUsers);
router.get('/export/stats', protect, requireSuperAdmin(), withAudit('ADMIN_EXPORT_STATS'), exportStats);
router.get('/export/metrics', protect, requireSuperAdmin(), withAudit('ADMIN_EXPORT_METRICS'), exportMetrics);

// Messagerie
router.post('/messaging/send', protect, requireSuperAdmin(), withAudit('ADMIN_SEND_MESSAGE'), sendMessage);
router.get('/messaging/sms', protect, requireSuperAdmin(), withAudit('ADMIN_GET_SMS_MESSAGES'), getSmsMessages);
router.post('/messaging/sms/:id/retry', protect, requireSuperAdmin(true), withAudit('ADMIN_RETRY_SMS_MESSAGE'), retrySmsMessage);
router.post('/messaging/test-whatsapp', protect, requireSuperAdmin(), withAudit('ADMIN_TEST_WHATSAPP'), testWhatsApp);
router.get('/messaging/whatsapp-links', protect, requireSuperAdmin(), withAudit('ADMIN_GET_WHATSAPP_LINKS'), getWhatsAppLinks);
router.get('/messaging/templates', protect, requireSuperAdmin(), withAudit('ADMIN_GET_TEMPLATES'), getMessageTemplates);

// Performance
router.get('/performance/dashboard', protect, requireSuperAdmin(), withAudit('ADMIN_PERF_DASHBOARD'), getPerformanceDashboard);

// Intel
router.get('/intel/overview', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_OVERVIEW'), getIntelOverview);
router.get('/intel/profiles', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_PROFILES'), getIntelProfiles);
router.get('/intel/health', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_HEALTH'), getIntelHealth);
router.get('/intel/growth', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_GROWTH'), getIntelGrowth);
router.get('/intel/decisions', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_DECISIONS'), getIntelDecisions);
router.get('/intel/predictions', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_PREDICTIONS'), getIntelPredictions);

// Abonnements — vue d'ensemble agrégée (plans, MRR estimé, essais)
router.get('/subscriptions/overview', protect, requireSuperAdmin(), withAudit('ADMIN_SUBSCRIPTIONS_OVERVIEW'), getSubscriptionsOverview);

// Support — aucun système de tickets n'est encore alimenté par l'app mobile.
// Les valeurs sont null + available:false (et non 0) pour que l'admin distingue
// « mesuré à 0 » de « non instrumenté » : aucun modèle de tickets n'existe.
router.get('/support/stats', protect, requireSuperAdmin(), withAudit('ADMIN_SUPPORT_STATS'), (req, res) => {
    sendResponse(res, {
        available: false,
        reason: 'no_ticket_system',
        openTickets: null,
        pendingTickets: null,
        resolvedTickets: null,
        avgResolutionTime: null,
        byType: null,
        atRiskUsers: null,
    }, 'Statistiques support non instrumentées (aucun système de tickets)');
});
router.get('/support/tickets', protect, requireSuperAdmin(), withAudit('ADMIN_SUPPORT_TICKETS'), (req, res) => {
    sendResponse(res, [], 'Tickets support non instrumentés (aucun système de tickets dans l\'app)');
});

// Journal d'audit
router.get('/logs', protect, requireSuperAdmin(), withAudit('ADMIN_GET_LOGS'), getAdminLogs);

// ─── ROUTES SUPERADMIN UNIQUEMENT ──────────────────────────────────────────

// Modification d'utilisateurs (changement statut/plan)
router.patch('/users/:id/status', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_STATUS'), updateUserStatus);
router.patch('/users/:id/plan', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_PLAN'), updateUserPlan);

// Paramètres (prix, quotas, config)
router.get('/settings', protect, requireSuperAdmin(true), withAudit('ADMIN_GET_SETTINGS'), getSettings);
router.patch('/settings', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_SETTINGS'), updateSettings);

// Feature flags (activés/désactivés par plan)
router.get('/feature-flags', protect, requireSuperAdmin(true), withAudit('ADMIN_GET_FEATURE_FLAGS'), getFeatureFlags);
router.patch('/feature-flags', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_FEATURE_FLAGS'), updateFeatureFlags);

// Administrateurs (CRUD)
router.get('/admins', protect, requireSuperAdmin(), withAudit('ADMIN_LIST_ADMINS'), listAdmins);
router.post('/admins', protect, requireSuperAdmin(true), withAudit('ADMIN_CREATE_ADMIN'), createAdmin);
router.patch('/admins/:id', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_ADMIN'), updateAdmin);
router.delete('/admins/:id', protect, requireSuperAdmin(true), withAudit('ADMIN_DELETE_ADMIN'), deleteAdmin);

// App Update
router.get('/app/update', protect, requireSuperAdmin(true), withAudit('ADMIN_GET_UPDATE'), getAppUpdate);
router.patch('/app/update', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_APP'), updateAppManifest);

module.exports = router;
