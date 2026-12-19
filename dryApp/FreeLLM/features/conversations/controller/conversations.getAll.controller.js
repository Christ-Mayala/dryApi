const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const ConversationsSchema = require('../model/conversations.schema');

module.exports = asyncHandler(async (req, res) => {
  const Model = req.getModel('Conversations', ConversationsSchema);
  const ownerFilter = req.user && req.user.role !== 'admin' ? { userId: req.user.id } : {};
  const items = await Model.find({ ...req.queryBuilder?.filter, deletedAt: null, ...ownerFilter }).sort({ updatedAt: -1 });
  return sendResponse(res, items, 'Conversations liste');
});
