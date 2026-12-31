const express = require('express');
const router = express.Router();

const { chat } = require('../controller/ai.controller');
const conversations = require('../controller/aiConversation.controller');
const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const authLimiter = require('../../../../../dry/middlewares/protection/authRateLimit');
const { withAudit } = require('../../../../../dry/middlewares/audit');

router.post('/statement', authLimiter, protect, express.raw({type:'application/pdf',limit:'4mb'}), require('../controller/statement'));
router.post('/chat', authLimiter, protect, withAudit('TRIVIDA_AI_CHAT'), chat);
router.get('/conversations', protect, withAudit('TRIVIDA_AI_CONVERSATIONS_LIST'), conversations.listConversations);
router.put('/conversations', protect, withAudit('TRIVIDA_AI_CONVERSATION_SAVE'), conversations.saveConversation);
router.delete('/conversations', protect, withAudit('TRIVIDA_AI_CONVERSATIONS_DELETE_ALL'), conversations.deleteAllConversations);
router.delete('/conversations/:threadId', protect, withAudit('TRIVIDA_AI_CONVERSATION_DELETE'), conversations.deleteConversation);

module.exports = router;
