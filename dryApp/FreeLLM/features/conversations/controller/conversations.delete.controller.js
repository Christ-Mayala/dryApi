const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const ConversationsSchema = require('../model/conversations.schema');

module.exports = asyncHandler(async (req, res) => {
  const Model = req.getModel('Conversations', ConversationsSchema);
  const ownerFilter = req.user && req.user.role !== 'admin' ? { userId: req.user.id } : {};
  const item = await Model.findOneAndUpdate(
    { _id: req.params.id, ...ownerFilter },
    { deletedAt: new Date(), updatedBy: req.user?.id },
    { new: true }
  );
  if (!item) {
    res.status(404);
    throw new Error('Conversations non trouve');
  }
  return sendResponse(res, item, 'Conversations supprime');
});
