const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const ApiKeysSchema = require('../model/apiKeys.schema');

module.exports = asyncHandler(async (req, res) => {
  const Model = req.getModel('ApiKeys', ApiKeysSchema);
  const ownerFilter = req.user && req.user.role !== 'admin' ? { userId: req.user.id } : {};
  const item = await Model.findOneAndUpdate(
    { _id: req.params.id, ...ownerFilter },
    { deletedAt: new Date(), updatedBy: req.user?.id },
    { new: true }
  );
  if (!item) {
    res.status(404);
    throw new Error('ApiKeys non trouve');
  }
  return sendResponse(res, item, 'ApiKeys supprime');
});
