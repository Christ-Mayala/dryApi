const express = require('express');
const router = express.Router();
const asyncHandler = require('express-async-handler');
const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const sendResponse = require('../../../../../dry/utils/http/response');
const ActionSchema = require('../../actions/model/action.schema');

// Historique serveur des conversions Office (sans aucun fichier conserve).
router.get(
  '/',
  protect,
  asyncHandler(async (req, res) => {
    const Action = req.getModel('Action', ActionSchema);
    const actions = await Action.find({ utilisateurId: req.user._id }).sort({ date: -1 }).limit(50).lean();
    sendResponse(res, actions, 'Historique serveur');
  })
);

module.exports = router;
