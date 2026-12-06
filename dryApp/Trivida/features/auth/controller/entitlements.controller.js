const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { getEntitlements } = require('../entitlements.registry');

exports.getEntitlements = asyncHandler(async (req, res) => {
  const user = req.user;
  if (!user) {
    return sendResponse(res, null, 'Non authentifié', false, undefined, 401);
  }
  const entitlements = getEntitlements(user);
  return sendResponse(res, entitlements, 'Droits effectifs');
});