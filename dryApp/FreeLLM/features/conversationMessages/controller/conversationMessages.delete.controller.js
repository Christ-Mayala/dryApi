const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const ConversationMessagesSchema = require('../model/conversationMessages.schema');

module.exports = asyncHandler(async (req, res) => {
  const Model = req.getModel('ConversationMessages', ConversationMessagesSchema);
  const ownerFilter = req.user && req.user.role !== 'admin' ? { userId: req.user.id } : {};
  const item = await Model.findOneAndUpdate(
    { _id: req.params.id, ...ownerFilter },
    { deletedAt: new Date(), updatedBy: req.user?.id },
    { new: true }
  );
  if (!item) {
    res.status(404);
    throw new Error('ConversationMessages non trouve');
  }
  return sendResponse(res, item, 'ConversationMessages supprime');
});
