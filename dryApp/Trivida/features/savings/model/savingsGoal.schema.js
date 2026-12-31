const mongoose = require('mongoose');

const SavingsGoalSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  deviceId: { type: String },
    localId: { type: Number },
    
    name: { type: String, required: true },
    targetAmount: { type: Number, required: true },
    currentAmount: { type: Number, default: 0 },
    
    // Les anciens documents sans statut laissent aux clients leur état existant.
    status: { type: String, enum: ['active', 'suspended', 'completed', 'archived'] },
    targetDate: { type: Date },
    
    // Soft delete
    deleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    aliases: { type: [String], default: [] },
}, {
    timestamps: true,
    versionKey: false,
});

// Index composés
SavingsGoalSchema.index({ userId: 1, name: 1 });

// Exclure les objectifs supprimés
SavingsGoalSchema.pre(/^find/, function() {
    // Le pull de sync doit pouvoir inclure les tombstones (soft-deleted)
    // pour propager les suppressions entre appareils.
    if (this.options?.includeDeleted) return;
    this.where({ deleted: { $ne: true } });
});

module.exports = SavingsGoalSchema;
