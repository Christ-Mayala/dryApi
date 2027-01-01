# Routes Trivida au 1er janvier 2027

Inventaire des déclarations locales. Les contrôles des contrôleurs et des routeurs parents se cumulent. Seule la création de workspace appelle requirePlan (Business). Aucun appel de requireFeature. Les invitations et la synchronisation vérifient aussi les membres. SenePay valide les offres premium et business dans son service. Le quota gratuit de base est de trois requêtes par jour.

| Module | Méthode | Chemin local et traitements |
|---|---|---|
| admin | POST | '/login', adminLogin |
| admin | POST | '/seed-admins', protect, requireSuperAdmin(true), (req, res, next) => { if (!SEED_ADMIN_SECRET) return res.status(503).json({ success: false, message: 'SEED_ADMIN_SECRET non configure' } |
| admin | GET | '/users/enriched', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USERS_ENRICHED'), getUsersEnriched |
| admin | GET | '/users', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USERS'), getUsers |
| admin | GET | '/users/:id', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USER'), getUserById |
| admin | GET | '/users/:id/transactions', protect, requireSuperAdmin(), withAudit('ADMIN_GET_USER_TRANSACTIONS'), getUserTransactions |
| admin | GET | '/stats/overview', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_OVERVIEW'), getOverview |
| admin | GET | '/stats/growth', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_GROWTH'), getGrowth |
| admin | GET | '/stats/sync', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_SYNC'), getSyncStats |
| admin | GET | '/stats/ai', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_AI'), getAIStats |
| admin | GET | '/stats/ai/history', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_AI_HISTORY'), getAIHistory |
| admin | GET | '/stats/metrics/history', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_METRICS_HISTORY'), getMetricsHistory |
| admin | GET | '/stats/revenue', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_REVENUE'), getRevenueStats |
| admin | GET | '/stats/entities', protect, requireSuperAdmin(), withAudit('ADMIN_STATS_ENTITIES'), getEntityStats |
| admin | GET | '/notifications/stats', protect, requireSuperAdmin(), withAudit('ADMIN_NOTIFICATION_STATS'), getNotificationStats |
| admin | GET | '/notifications', protect, requireSuperAdmin(), withAudit('ADMIN_GET_NOTIFICATIONS'), getNotifications |
| admin | PATCH | '/notifications/:id/read', protect, requireSuperAdmin(), withAudit('ADMIN_READ_NOTIFICATION'), markNotificationRead |
| admin | PATCH | '/notifications/read-all', protect, requireSuperAdmin(), withAudit('ADMIN_READ_ALL_NOTIFICATIONS'), markAllNotificationsRead |
| admin | GET | '/export/users', protect, requireSuperAdmin(), withAudit('ADMIN_EXPORT_USERS'), exportUsers |
| admin | GET | '/export/stats', protect, requireSuperAdmin(), withAudit('ADMIN_EXPORT_STATS'), exportStats |
| admin | GET | '/export/metrics', protect, requireSuperAdmin(), withAudit('ADMIN_EXPORT_METRICS'), exportMetrics |
| admin | POST | '/messaging/send', protect, requireSuperAdmin(), withAudit('ADMIN_SEND_MESSAGE'), sendMessage |
| admin | POST | '/messaging/test-whatsapp', protect, requireSuperAdmin(), withAudit('ADMIN_TEST_WHATSAPP'), testWhatsApp |
| admin | GET | '/messaging/whatsapp-links', protect, requireSuperAdmin(), withAudit('ADMIN_GET_WHATSAPP_LINKS'), getWhatsAppLinks |
| admin | GET | '/messaging/templates', protect, requireSuperAdmin(), withAudit('ADMIN_GET_TEMPLATES'), getMessageTemplates |
| admin | GET | '/performance/dashboard', protect, requireSuperAdmin(), withAudit('ADMIN_PERF_DASHBOARD'), getPerformanceDashboard |
| admin | GET | '/intel/overview', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_OVERVIEW'), getIntelOverview |
| admin | GET | '/intel/profiles', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_PROFILES'), getIntelProfiles |
| admin | GET | '/intel/health', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_HEALTH'), getIntelHealth |
| admin | GET | '/intel/growth', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_GROWTH'), getIntelGrowth |
| admin | GET | '/intel/decisions', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_DECISIONS'), getIntelDecisions |
| admin | GET | '/intel/predictions', protect, requireSuperAdmin(), withAudit('ADMIN_INTEL_PREDICTIONS'), getIntelPredictions |
| admin | GET | '/subscriptions/overview', protect, requireSuperAdmin(), withAudit('ADMIN_SUBSCRIPTIONS_OVERVIEW'), getSubscriptionsOverview |
| admin | GET | '/support/stats', protect, requireSuperAdmin(), withAudit('ADMIN_SUPPORT_STATS'), (req, res) => { sendResponse(res, { available: false, reason: 'no_ticket_system', openTickets: null, pendingTickets: null, resolvedTickets: null, avgResolutionTime: null, byType: null, atRiskUsers: null, }, 'Statistiques support non instrumentées (aucun système de tickets)' |
| admin | GET | '/support/tickets', protect, requireSuperAdmin(), withAudit('ADMIN_SUPPORT_TICKETS'), (req, res) => { sendResponse(res, [], 'Tickets support non instrumentés (aucun système de tickets dans l\'app)' |
| admin | GET | '/logs', protect, requireSuperAdmin(), withAudit('ADMIN_GET_LOGS'), getAdminLogs |
| admin | PATCH | '/users/:id/status', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_STATUS'), updateUserStatus |
| admin | PATCH | '/users/:id/plan', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_PLAN'), updateUserPlan |
| admin | GET | '/settings', protect, requireSuperAdmin(true), withAudit('ADMIN_GET_SETTINGS'), getSettings |
| admin | PATCH | '/settings', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_SETTINGS'), updateSettings |
| admin | GET | '/feature-flags', protect, requireSuperAdmin(true), withAudit('ADMIN_GET_FEATURE_FLAGS'), getFeatureFlags |
| admin | PATCH | '/feature-flags', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_FEATURE_FLAGS'), updateFeatureFlags |
| admin | GET | '/admins', protect, requireSuperAdmin(), withAudit('ADMIN_LIST_ADMINS'), listAdmins |
| admin | POST | '/admins', protect, requireSuperAdmin(true), withAudit('ADMIN_CREATE_ADMIN'), createAdmin |
| admin | PATCH | '/admins/:id', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_ADMIN'), updateAdmin |
| admin | DELETE | '/admins/:id', protect, requireSuperAdmin(true), withAudit('ADMIN_DELETE_ADMIN'), deleteAdmin |
| admin | GET | '/app/update', protect, requireSuperAdmin(true), withAudit('ADMIN_GET_UPDATE'), getAppUpdate |
| admin | PATCH | '/app/update', protect, requireSuperAdmin(true), withAudit('ADMIN_UPDATE_APP'), updateAppManifest |
| ai | POST | '/statement', authLimiter, protect, express.raw({type:'application/pdf',limit:'4mb'}), require('../controller/statement') |
| ai | POST | '/chat', authLimiter, protect, withAudit('TRIVIDA_AI_CHAT'), chat |
| ai | GET | '/conversations', protect, withAudit('TRIVIDA_AI_CONVERSATIONS_LIST'), conversations.listConversations |
| ai | PUT | '/conversations', protect, withAudit('TRIVIDA_AI_CONVERSATION_SAVE'), conversations.saveConversation |
| ai | DELETE | '/conversations', protect, withAudit('TRIVIDA_AI_CONVERSATIONS_DELETE_ALL'), conversations.deleteAllConversations |
| ai | DELETE | '/conversations/:threadId', protect, withAudit('TRIVIDA_AI_CONVERSATION_DELETE'), conversations.deleteConversation |
| analytics | POST | '/events', protect, withAudit('ANALYTICS_TRACK'), trackEvents |
| analytics | GET | '/funnel', protect, requireSuperAdmin(), withAudit('ANALYTICS_FUNNEL'), getFunnel |
| analytics | GET | '/retention', protect, requireSuperAdmin(), withAudit('ANALYTICS_RETENTION'), getRetention |
| analytics | GET | '/events', protect, requireSuperAdmin(), withAudit('ANALYTICS_EVENTS'), getEvents |
| analytics | GET | '/business', protect, requireSuperAdmin(), withAudit('ANALYTICS_BUSINESS'), getBusinessMetrics |
| appUpdate | GET | '/update', (req, res) => { try { const raw = fs.readFileSync(manifestPath, 'utf8' |
| auth | POST | '/register', authLimiter, register |
| auth | POST | '/login', authLimiter, login |
| auth | POST | '/refresh', authLimiter, refresh |
| auth | GET | '/profile', protect, withAudit('TRIVIDA_GET_PROFILE'), getMe |
| auth | PATCH | '/profile', protect, withAudit('TRIVIDA_UPDATE_PROFILE'), upload.single('avatar'), updateMe |
| auth | PATCH | '/password', protect, withAudit('TRIVIDA_CHANGE_PASSWORD'), changePassword |
| auth | POST | '/password-reset/request', authLimiter, requestPasswordReset |
| auth | POST | '/password-reset/verify', verifyResetCodeLimiter, verifyResetCode |
| auth | POST | '/password-reset/reset', authLimiter, resetPassword |
| auth | POST | '/logout', protect, withAudit('TRIVIDA_LOGOUT'), logout |
| auth | DELETE | '/account', protect, withAudit('TRIVIDA_DELETE_ACCOUNT'), deleteMe |
| auth | POST | '/web/rotate', rotationLimiter, web.rotate |
| auth | POST | '/web/sessions', protect, web.sessions |
| auth | POST | '/web/revoke', protect, web.revoke |
| auth | GET | '/web/privacy', protect, web.privacy |
| auth | PATCH | '/web/privacy', protect, web.privacy |
| auth | POST | '/web/visit', protect, web.visit |
| intel | GET | '/profile', protect, withAudit('TRIVIDA_INTEL_GET_PROFILE'), getProfile |
| intel | POST | '/profile', protect, withAudit('TRIVIDA_INTEL_UPSERT_PROFILE'), upsertProfile |
| intel | GET | '/preferences', protect, withAudit('TRIVIDA_INTEL_GET_PREFERENCES'), getPreferences |
| intel | POST | '/preferences', protect, withAudit('TRIVIDA_INTEL_UPSERT_PREFERENCES'), upsertPreferences |
| messaging | GET | '/unsubscribe', unsubscribe |
| messaging | POST | '/unsubscribe', express.urlencoded({ extended: false }), unsubscribe |
| referral | GET | '/validate', validateLimiter, getReferralInfo |
| referral | GET | '/code', protect, withAudit('REFERRAL_GET_CODE'), getMyCode |
| referral | GET | '/stats', protect, withAudit('REFERRAL_GET_STATS'), getStats |
| referral | POST | '/claim', protect, claimLimiter, withAudit('REFERRAL_CLAIM'), claimReferral |
| referral | POST | '/validate', protect, claimLimiter, withAudit('REFERRAL_VALIDATE'), validateCode |
| referral | POST | '/reward', protect, claimLimiter, withAudit('REFERRAL_REWARD'), activateReward |
| sync | POST | '/push-atomic', protect, withAudit('TRIVIDA_INTEL_ATOMIC'), (req,res,next)=>{ req.intelAtomic=true; next( |
| sync | POST | '/push', protect, withAudit('TRIVIDA_SYNC_PUSH'), push |
| sync | GET | '/pull', protect, withAudit('TRIVIDA_SYNC_PULL'), pull |
| sync | GET | '/stats', protect, withAudit('TRIVIDA_SYNC_STATS'), stats |
| workspace | GET | '/me', protect, withAudit('TRIVIDA_WORKSPACE_GET'), ctrl.getMyWorkspace |
| workspace | GET | '/invitations', protect, withAudit('TRIVIDA_WORKSPACE_INVITATIONS'), ctrl.listMyInvitations |
| workspace | POST | '/', protect, requirePlan('business'), withAudit('TRIVIDA_WORKSPACE_CREATE'), ctrl.createWorkspace |
| workspace | GET | '/:id', protect, withAudit('TRIVIDA_WORKSPACE_GET_ONE'), ctrl.getWorkspace |
| workspace | POST | '/:id/members', protect, withAudit('TRIVIDA_WORKSPACE_INVITE'), ctrl.inviteMember |
| workspace | POST | '/:id/invitations/accept', protect, withAudit('TRIVIDA_WORKSPACE_INVITE_ACCEPT'), ctrl.acceptInvitation |
| workspace | POST | '/:id/invitations/decline', protect, withAudit('TRIVIDA_WORKSPACE_INVITE_DECLINE'), ctrl.declineInvitation |
| workspace | DELETE | '/:id/members/:userId', protect, withAudit('TRIVIDA_WORKSPACE_REMOVE'), ctrl.removeMember |
| workspace | PATCH | '/:id/members/:userId', protect, withAudit('TRIVIDA_WORKSPACE_ROLE'), ctrl.changeMemberRole |
| workspace | DELETE | '/:id', protect, withAudit('TRIVIDA_WORKSPACE_DELETE'), ctrl.deleteWorkspace |
