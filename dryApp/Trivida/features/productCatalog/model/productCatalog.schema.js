const mongoose = require('mongoose');

const ProductCatalogSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  // Workspace collaboratif Business (Phase 6). Absent = donnée personnelle (mode solo).
  workspaceId: { type: mongoose.Schema.Types.ObjectId, index: true },
  deviceId: { type: String },
  localId: { type: String },
  barcode: { type: String, required: true },
  name: { type: String, required: true },
  category: { type: String },
  price_suggested: { type: Number, default: 0 },
  updatedAt: { type: Date },
  deleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  aliases: { type: [String], default: [] },
}, { timestamps: true, versionKey: false });

ProductCatalogSchema.index({ userId: 1, barcode: 1 }, { unique: true });

// Middleware: exclure les documents supprimés
ProductCatalogSchema.pre(/^find/, function() {
  // Le pull de sync doit pouvoir inclure les tombstones (soft-deleted)
  // pour propager les suppressions entre appareils.
  if (this.options?.includeDeleted) return;
  this.where({ deleted: { $ne: true } });
});

module.exports = ProductCatalogSchema;
