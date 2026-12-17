const mongoose = require('mongoose');

/**
 * Workspace collaboratif Trivida — multi-tenant Business (Phase 6, Mission 6).
 *
 * Le workspace est la racine du partage entre collaborateurs d'une même
 * entreprise. Les données Business (clients, factures, activités, stocks…)
 * seront rattachées à `workspaceId` et lues par tous les membres.
 *
 * Source de vérité des sièges/plans : features/auth/entitlements.registry.js.
 */

const WorkspaceMemberSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  role: { type: String, enum: ['admin', 'member'], default: 'member' },
  // Cycle de vie : 'accepted' (membre actif), 'pending' (invitation en attente
  // d'acceptation), 'declined' (invitation refusée — conservée pour l'audit).
  // Les comptes historiques sans `status` sont traités comme 'accepted'.
  status: { type: String, enum: ['pending', 'accepted', 'declined'], default: 'accepted' },
  joinedAt: { type: Date, default: Date.now },
  invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  invitedAt: { type: Date, default: Date.now },
  // Échéance de l'invitation (TTL applicatif). `null` pour un membre actif.
  expiresAt: { type: Date, default: null },
}, { _id: false });

const WorkspaceSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, trim: true, default: 'Mon entreprise', maxlength: 80 },
  members: { type: [WorkspaceMemberSchema], default: [] },
  // Quota IA mutualisé de l'espace (A-BIZ-3). Consommé uniquement lorsque le
  // propriétaire a l'option `aiPerSpace` (offre Business).
  aiUsage: {
    requestsToday: { type: Number, default: 0 },
    resetAt: { type: Date, default: null },
  },
  deleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
}, { timestamps: true, versionKey: false });

// Un seul workspace actif par propriétaire (recréable après soft delete).
WorkspaceSchema.index(
  { ownerId: 1 },
  { unique: true, partialFilterExpression: { deleted: false } }
);
WorkspaceSchema.index({ 'members.userId': 1 });

WorkspaceSchema.pre(/^find/, function() {
  if (this.options?.includeDeleted) return;
  this.where({ deleted: { $ne: true } });
});

module.exports = WorkspaceSchema;
