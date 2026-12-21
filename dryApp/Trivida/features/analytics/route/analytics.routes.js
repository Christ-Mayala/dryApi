/**
 * Routes Analytics — Trivida
 * 
 * Base URL: /api/v1/trivida/analytics/
 */
const express = require('express');
const router = express.Router();

const {
  trackEvents,
  getFunnel,
  getRetention,
  getEvents,
  getBusinessMetrics,
} = require('../controller/analytics.controller');

const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const { withAudit } = require('../../../../../dry/middlewares/audit');
const requireSuperAdmin = require('../../admin/middleware/requireSuperAdmin');

// L'app mobile envoie ses événements (authentifié).
router.post('/events', protect, withAudit('ANALYTICS_TRACK'), trackEvents);
// Agrégats inter-utilisateurs : réservés au panel admin (rôles admin).
router.get('/funnel', protect, requireSuperAdmin(), withAudit('ANALYTICS_FUNNEL'), getFunnel);
router.get('/retention', protect, requireSuperAdmin(), withAudit('ANALYTICS_RETENTION'), getRetention);
router.get('/events', protect, requireSuperAdmin(), withAudit('ANALYTICS_EVENTS'), getEvents);
router.get('/business', protect, requireSuperAdmin(), withAudit('ANALYTICS_BUSINESS'), getBusinessMetrics);

module.exports = router;
