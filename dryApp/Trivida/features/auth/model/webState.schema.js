const mongoose = require('mongoose');

// Une collection propre à Trivida évite toute modification du schéma User partagé.
module.exports = new mongoose.Schema({
  _id: mongoose.Schema.Types.ObjectId,
  webDevices: mongoose.Schema.Types.Mixed,
  webPrivacy: mongoose.Schema.Types.Mixed,
  webVisits: Number,
}, { versionKey: false });
