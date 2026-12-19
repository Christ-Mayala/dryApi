const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const ConversationMessagesSchema = require('../model/conversationMessages.schema');

module.exports = asyncHandler(async (req, res) => {
  const Model = req.getModel('ConversationMessages', ConversationMessagesSchema);
  const ownerFilter = req.user && req.user.role !== 'admin' ? { userId: req.user.id } : {};
  const items = await Model.find({ ...req.queryBuilder?.filter, deletedAt: null, ...ownerFilter }).sort({ createdAt: -1 });
  return sendResponse(res, items, 'ConversationMessages liste');
});
