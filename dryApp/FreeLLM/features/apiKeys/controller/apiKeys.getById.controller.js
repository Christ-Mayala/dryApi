const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const ApiKeysSchema = require('../model/apiKeys.schema');

module.exports = asyncHandler(async (req, res) => {
  const Model = req.getModel('ApiKeys', ApiKeysSchema);
  const item = await Model.findById(req.params.id);
  if (!item) {
    res.status(404);
    throw new Error('ApiKeys non trouve');
  }
  if (req.user && req.user.role !== 'admin' && String(item.userId) !== String(req.user.id)) {
    res.status(404);
    throw new Error('ApiKeys non trouve');
  }
  return sendResponse(res, item, 'ApiKeys recupere');
});
