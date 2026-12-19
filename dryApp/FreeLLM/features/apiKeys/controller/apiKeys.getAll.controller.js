const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const ApiKeysSchema = require('../model/apiKeys.schema');

module.exports = asyncHandler(async (req, res) => {
  const Model = req.getModel('ApiKeys', ApiKeysSchema);
  const ownerFilter = req.user && req.user.role !== 'admin' ? { userId: req.user.id } : {};
  const items = await Model.find({ ...req.queryBuilder?.filter, deletedAt: null, ...ownerFilter });
  return sendResponse(res, items, 'ApiKeys liste');
});
