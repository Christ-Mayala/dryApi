const mongoose = require('mongoose');

const BusinessProfileSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, unique: true },
  // Workspace collaboratif Business (Phase 6). Absent = donnée personnelle (mode solo).
  workspaceId: { type: mongoose.Schema.Types.ObjectId, index: true },
  deviceId: { type: String },
  localId: { type: Number },
  businessName: { type: String },
  address: { type: String },
  phone: { type: String },
  email: { type: String },
  niu: { type: String },
  rccm: { type: String },
  logo: { type: String },
  paymentMethods: { type: String },
  terms: { type: String },
  createdAt: { type: Date },
  deleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  aliases: { type: [String], default: [] },
}, { timestamps: true, versionKey: false });

// Middleware: exclure les documents supprimés
BusinessProfileSchema.pre(/^find/, function() {
  // Le pull de sync doit pouvoir inclure les tombstones (soft-deleted)
  // pour propager les suppressions entre appareils.
  if (this.options?.includeDeleted) return;
  this.where({ deleted: { $ne: true } });
});

module.exports = BusinessProfileSchema;
