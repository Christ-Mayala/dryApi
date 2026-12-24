/**
 * Analytics Controller — Trivida
 * 
 * Reçoit les événements du mobile et fournit les métriques de rétention.
 * 
 * Endpoints :
 *   POST /analytics/events    → Enregistrer des événements
 *   GET  /analytics/funnel    → Funnel d'activation
 *   GET  /analytics/retention → Métriques D1/D3/D7/D30
 *   GET  /analytics/events    → Événements avec filtres
 */
const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');

const AnalyticsEventSchema = require('../model/analyticsEvent.schema');
const { sanitizeEventBatch } = require('../utils/analyticsPrivacy');

// Un utilisateur normal ne voit que ses propres événements. Les agrégats
// inter-utilisateurs (funnel, rétention, métriques métier) sont réservés aux
// administrateurs : ils exposent l'activité de tous les comptes.
const MAX_EVENTS_PER_BATCH = 200;
const isAdmin = (req) => ['admin', 'superadmin', 'support', 'analyst'].includes(req.user?.role);
function requireAdmin(req) {
  if (!isAdmin(req)) throw httpError('Accès réservé aux administrateurs', 403);
}

// ═══════════════════════════════════════════════════════════════════════════════
// ENDPOINTS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * POST /analytics/events
 * Enregistrer un lot d'événements depuis l'app mobile
 * Body: { events: [{ event, timestamp, date, props, platform }] }
 */
exports.trackEvents = asyncHandler(async (req, res) => {
  const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
  const userId = req.user._id;
  const { events } = req.body;
  
  if (!events || !Array.isArray(events)) {
    throw httpError('Le champ events est requis et doit être un tableau', 400);
  }

  if (events.length > MAX_EVENTS_PER_BATCH) {
    throw httpError(`Un lot ne peut pas dépasser ${MAX_EVENTS_PER_BATCH} événements`, 413);
  }

  // Revalidation serveur : le client peut être modifié, ses filtres ne font
  // donc pas foi. Les noms inconnus sont rejetés et les propriétés filtrées.
  const { accepted, rejected } = sanitizeEventBatch(events);
  const platformHeader = req.headers['x-platform'];
  const appVersionHeader = req.headers['x-app-version'];

  const docs = accepted.map((e) => ({
    userId,
    event: e.event,
    date: e.date,
    timestamp: e.timestamp,
    props: e.props,
    platform: ['ios', 'android', 'web'].includes(platformHeader) ? platformHeader : undefined,
    appVersion: typeof appVersionHeader === 'string' ? appVersionHeader.slice(0, 40) : undefined,
  }));
  
  // InsertMany avec ordered:false pour ignorer les doublons
  let inserted = 0;
  try {
    const result = await EventModel.insertMany(docs, { ordered: false });
    inserted = result.length;
  } catch (e) {
    // Les erreurs de duplicate key sont ignorées
    if (e.insertedDocs) inserted = e.insertedDocs.length;
  }
  
  sendResponse(
    res,
    { inserted, total: events.length, rejected },
    `${inserted} événement(s) enregistré(s)`
  );
});

/**
 * GET /analytics/funnel
 * Funnel d'activation complet
 * Retourne le nombre d'utilisateurs à chaque étape du funnel
 */
exports.getFunnel = asyncHandler(async (req, res) => {
  requireAdmin(req);
  const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
  
  // Étapes du funnel dans l'ordre
  const FUNNEL_STEPS = [
    { event: 'app_open', label: 'Ouverture' },
    { event: 'onboarding_completed', label: 'Onboarding terminé' },
    { event: 'register_completed', label: 'Inscription' },
    { event: 'first_transaction', label: 'Première transaction' },
    { event: 'first_saving_goal', label: 'Premier objectif' },
    { event: 'day_return', label: 'Retour J+1' },
    { event: 'week_return', label: 'Retour J+7' },
  ];
  
  const funnel = await Promise.all(FUNNEL_STEPS.map(async (step) => {
    const uniqueUsers = await EventModel.distinct('userId', { event: step.event });
    return {
      event: step.event,
      label: step.label,
      users: uniqueUsers.length,
    };
  }));
  
  // Taux de conversion entre chaque étape
  const funnelWithConversion = funnel.map((step, i) => ({
    ...step,
    conversionFromPrevious: i > 0 && funnel[i-1].users > 0
      ? Math.round((step.users / funnel[i-1].users) * 100)
      : 100,
  }));
  
  sendResponse(res, funnelWithConversion, 'Funnel d\'activation');
});

/**
 * GET /analytics/retention
 * Métriques de rétention D1, D3, D7, D30
 * Query params: days (défaut 30)
 */
exports.getRetention = asyncHandler(async (req, res) => {
  requireAdmin(req);
  const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
  const User = req.getModel('User');
  const TransactionSchema = require('../../transaction/model/transaction.schema');
  const SavingsGoalSchema = require('../../savings/model/savingsGoal.schema');
  
  const days = Math.min(90, Math.max(7, parseInt(req.query.days) || 30));
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  
  // Utilisateurs inscrits pendant la période
  const newUsers = await User.countDocuments({ createdAt: { $gte: since } });
  
  // Rétention D1 : utilisateurs qui reviennent le lendemain (événements mobiles)
  const retentionD1 = await _calcRetention(EventModel, since, 1);
  const retentionD3 = await _calcRetention(EventModel, since, 3);
  const retentionD7 = await _calcRetention(EventModel, since, 7);
  const retentionD30 = await _calcRetention(EventModel, since, 30);
  
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
  const monthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
  
  // ── Engagement réel : lastLogin est écrit à chaque connexion mobile.
  // Les événements analytics étant la seule autre source, ils sont comptés à
  // part et signalés (eventsTotal = 0 ⇒ aucun événement reçu ⇒ non instrumenté).
  const [dau, wau, mau, eventsTotal, firstTransaction, firstSavingGoal, day7Returns] = await Promise.all([
    User.countDocuments({ lastLogin: { $gte: today } }),
    User.countDocuments({ lastLogin: { $gte: weekAgo } }),
    User.countDocuments({ lastLogin: { $gte: monthAgo } }),
    EventModel.countDocuments({}),
    // Funnel réel : les collections métier existent côté serveur.
    req.getModel('TrividaTransaction', TransactionSchema)
      .distinct('userId', { createdAt: { $gte: since }, deleted: { $ne: true } })
      .then(ids => ids.length),
    req.getModel('TrividaSavingsGoal', SavingsGoalSchema)
      .distinct('userId', { createdAt: { $gte: since }, deleted: { $ne: true } })
      .then(ids => ids.length),
    // Retour J+7 réel : inscrit pendant la période ET reconnecté ≥ 7 jours après.
    User.aggregate([
      { $match: { createdAt: { $gte: since }, lastLogin: { $ne: null } } },
      { $match: { $expr: { $gte: ['$lastLogin', { $add: ['$createdAt', 7 * 24 * 60 * 60 * 1000] }] } } },
      { $count: 'n' },
    ]).then(rows => rows[0]?.n || 0),
  ]);
  
  const hasEvents = eventsTotal > 0;
  
  sendResponse(res, {
    period: `${days} jours`,
    newUsers,
    // Format lisible par le panel admin (majuscules) + alias minuscules.
    retention: { D1: retentionD1, D3: retentionD3, D7: retentionD7, D30: retentionD30, d1: retentionD1, d3: retentionD3, d7: retentionD7, d30: retentionD30 },
    // Vraies connexions (lastLogin), pas des compteurs d'événements vides.
    engagement: { DAU: dau, WAU: wau, MAU: mau },
    engagementSource: 'lastLogin',
    dau: { wau, mau },
    funnel: {
      totalUsers: newUsers,
      firstTransaction,
      firstSavingGoal,
      day7Returns,
      // Les étapes suivantes dépendent des événements mobiles.
      appOpen: hasEvents ? await EventModel.distinct('userId', { event: 'app_open', date: { $gte: since } }).then(ids => ids.length) : 0,
      instrumented: hasEvents,
    },
    // false ⇒ le panel affiche « Non instrumenté » au lieu d'un 0 trompeur.
    instrumented: {
      retention: hasEvents,
      funnelEvents: hasEvents,
      engagement: true,
      funnelCollections: true,
    },
    eventsTotal,
    dauWauRatio: wau > 0 ? Math.round((dau / wau) * 100) : 0,
    wauMauRatio: mau > 0 ? Math.round((wau / mau) * 100) : 0,
  }, 'Métriques de rétention');
});

/**
 * GET /analytics/events
 * Événements avec filtres
 * Query params: event, userId, days, limit
 */
exports.getEvents = asyncHandler(async (req, res) => {
  const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);

  // Un utilisateur ne peut lire que ses propres événements, quel que soit le
  // `userId` demandé dans la query. Un admin peut filtrer librement.
  const filter = {};
  if (req.query.event) filter.event = String(req.query.event);
  filter.userId = isAdmin(req) && req.query.userId ? req.query.userId : req.user._id;
  if (req.query.days) {
    const since = new Date(Date.now() - parseInt(req.query.days) * 24 * 60 * 60 * 1000);
    filter.date = { $gte: since };
  }
  
  const limit = Math.min(200, parseInt(req.query.limit) || 50);
  
  const events = await EventModel.find(filter)
    .sort({ date: -1 })
    .limit(limit)
    .lean();
  
  sendResponse(res, events, 'Événements');
});

/**
 * GET /analytics/business-metrics
 * Métriques métier agrégées
 */
exports.getBusinessMetrics = asyncHandler(async (req, res) => {
  requireAdmin(req);
  const EventModel = req.getModel('TrividaAnalyticsEvent', AnalyticsEventSchema);
  const TransactionSchema = require('../../transaction/model/transaction.schema');
  const SavingsGoalSchema = require('../../savings/model/savingsGoal.schema');
  
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
  const monthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
  
  // Les transactions et objectifs sont stockés dans des collections
  // permanentes : ce sont des mesures réelles, indépendantes des événements.
  const TxModel = req.getModel('TrividaTransaction', TransactionSchema);
  const GoalModel = req.getModel('TrividaSavingsGoal', SavingsGoalSchema);
  const txMatch = (since) => ({ createdAt: { $gte: since }, deleted: { $ne: true } });
  
  const [
    transactionsToday,
    transactionsWeek,
    transactionsMonth,
    goalsCompleted,
    lifeOsVisits,
    aiQuestions,
    eventsTotal,
  ] = await Promise.all([
    TxModel.countDocuments(txMatch(today)),
    TxModel.countDocuments(txMatch(weekAgo)),
    TxModel.countDocuments(txMatch(monthAgo)),
    // Objectif atteint : statut terminé ou montant courant ≥ objectif.
    GoalModel.countDocuments({ deleted: { $ne: true }, status: { $in: ['completed', 'achieved', 'done', 'termine', 'terminé'] } })
      .then(n => n),
    EventModel.countDocuments({ event: 'lifeos_opened', date: { $gte: monthAgo } }),
    EventModel.countDocuments({ event: 'ai_question_sent', date: { $gte: monthAgo } }),
    EventModel.countDocuments({}),
  ]);
  
  // Un objectif peut aussi être atteint sans changement de statut.
  let goalsReachedByAmount = 0;
  try {
    const rows = await GoalModel.aggregate([
      { $match: { deleted: { $ne: true } } },
      { $match: { $expr: { $gte: [{ $ifNull: ['$currentAmount', 0] }, { $ifNull: ['$targetAmount', Infinity] }] } } },
      { $count: 'n' },
    ]);
    goalsReachedByAmount = rows[0]?.n || 0;
  } catch (e) { /* agrégation indisponible */ }
  
  const hasEvents = eventsTotal > 0;
  
  sendResponse(res, {
    transactions: { today: transactionsToday, week: transactionsWeek, month: transactionsMonth },
    goalsCompleted: Math.max(goalsCompleted, goalsReachedByAmount),
    lifeOsVisits,
    aiQuestions,
    eventsTotal,
    // false ⇒ le panel affiche « Non instrumenté » plutôt qu'un 0 faux.
    dataAvailability: {
      transactions: true,
      goalsCompleted: true,
      lifeOsVisits: hasEvents,
      aiQuestions: hasEvents,
    },
  }, 'Métriques métier');
});

// ─── Helpers ─────────────────────────────────────────────────────────────

async function _calcRetention(EventModel, since, dayOffset) {
  // Pour chaque jour dans la période, calculer le % d'utilisateurs qui reviennent
  const daysSince = Math.floor((Date.now() - since.getTime()) / (1000 * 60 * 60 * 24));
  if (daysSince < dayOffset) return null;
  
  const cutoffDate = new Date(Date.now() - dayOffset * 24 * 60 * 60 * 1000);
  
  // Utilisateurs actifs avant le cutoff
  const activeBefore = await EventModel.distinct('userId', { 
    date: { $gte: since, $lt: cutoffDate },
    event: 'app_open',
  });
  
  if (activeBefore.length === 0) return null;
  
  // Combien reviennent après le cutoff
  const activeAfter = await EventModel.distinct('userId', {
    userId: { $in: activeBefore },
    date: { $gte: cutoffDate },
    event: 'app_open',
  });
  
  return Math.round((activeAfter.length / activeBefore.length) * 100);
}
