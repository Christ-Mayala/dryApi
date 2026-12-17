const mongoose = require('mongoose');

const StockSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  // Workspace collaboratif Business (Phase 6). Absent = donnée personnelle (mode solo).
  workspaceId: { type: mongoose.Schema.Types.ObjectId, index: true },
  deviceId: { type: String },
  localId: { type: Number },
  name: { type: String, required: true },
  quantity: { type: Number, default: 0 },
  price: { type: Number, default: 0 },
  activityId: { type: Number },
  minThreshold: { type: Number, default: 5 },
  barcode: { type: String },
  updatedAt: { type: Date },
  deleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  aliases: { type: [String], default: [] },
}, { timestamps: true, versionKey: false });

StockSchema.index({ userId: 1, name: 1 });
StockSchema.index({ userId: 1, activityId: 1 });

// Middleware: exclure les documents supprimés
StockSchema.pre(/^find/, function() {
  // Le pull de sync doit pouvoir inclure les tombstones (soft-deleted)
  // pour propager les suppressions entre appareils.
  if (this.options?.includeDeleted) return;
  this.where({ deleted: { $ne: true } });
});

module.exports = StockSchema;
