const express = require('express');
const router = express.Router();

const { chat } = require('../controller/ai.controller');
const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const authLimiter = require('../../../../../dry/middlewares/protection/authRateLimit');
const { withAudit } = require('../../../../../dry/middlewares/audit');

router.post('/chat', authLimiter, protect, withAudit('TRIVIDA_AI_CHAT'), chat);

module.exports = router;
