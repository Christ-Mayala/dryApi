const mongoose = require('mongoose');

const CustomerSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  // Workspace collaboratif Business (Phase 6). Absent = donnée personnelle (mode solo).
  workspaceId: { type: mongoose.Schema.Types.ObjectId, index: true },
  deviceId: { type: String },
  localId: { type: Number },
  name: { type: String, required: true },
  phone: { type: String, trim: true },
  email: { type: String, trim: true, lowercase: true },
  address: { type: String },
  totalDebt: { type: Number, default: 0 },
  activityId: { type: mongoose.Schema.Types.Mixed }, // Mixed pour accepter nombres (SQLite) et ObjectId
  deleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  aliases: { type: [String], default: [] },
}, { timestamps: true, versionKey: false });

CustomerSchema.index({ userId: 1, name: 1 });
CustomerSchema.index({ userId: 1, activityId: 1 });

CustomerSchema.pre(/^find/, function() {
  // Le pull de sync doit pouvoir inclure les tombstones (soft-deleted)
  // pour propager les suppressions entre appareils.
  if (this.options?.includeDeleted) return;
  this.where({ deleted: { $ne: true } });
});

module.exports = CustomerSchema;
