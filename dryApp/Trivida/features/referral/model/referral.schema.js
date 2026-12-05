const mongoose = require('mongoose');

const ReferralSchema = new mongoose.Schema({
  // Utilisateur qui parraine
  referrerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  referrerEmail: { type: String, required: true },
  
  // Code de parrainage unique (généré automatiquement)
  referralCode: { type: String, required: true, unique: true, uppercase: true },
  
  // Utilisateur parrainé (rempli quand le filleul s'inscrit)
  referredUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  referredEmail: { type: String, default: null },
  
  // Statut : pending (invité mais pas inscrit), completed (inscrit), rewarded (récompense donnée)
  status: { type: String, enum: ['pending', 'completed', 'rewarded'], default: 'pending', index: true },
  
  // Récompenses
  referrerReward: { type: Number, default: 0 },       // Jours Premium offerts au parrain
  referredReward: { type: Number, default: 0 },        // Jours Premium offerts au filleul
  rewardType: { type: String, enum: ['premium_days', 'feature_unlock', 'ai_requests', null], default: null },
  // Flags d'idempotence : garantissent qu'une récompense n'est accordée qu'UNE fois,
  // même en cas de retry réseau ou d'appels simultanés (0 crédit en double).
  referredRewardGranted: { type: Boolean, default: false },
  referrerRewardGranted: { type: Boolean, default: false },
  // Code désactivé (ex: abus signalé, parrain banni) → REFERRAL_CODE_INACTIVE
  active: { type: Boolean, default: true },
  
  // Dates
  invitedAt: { type: Date, default: Date.now },
  registeredAt: { type: Date },
  rewardedAt: { type: Date },
  
  // Tracking
  channel: { type: String, enum: ['whatsapp', 'sms', 'email', 'link', 'direct'], default: 'link' },
  
  // Soft delete
  deleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
}, { 
  timestamps: true, 
  versionKey: false 
});

// Index composés
// `referralCode` a déjà un index via `unique: true` (champ), et
// `referredUserId` via l'index unique partiel ci-dessous : les redéclarer ici
// créait deux index concurrents par champ (avertissement Mongoose au démarrage,
// et options comme `unique` silencieusement ignorées sur le doublon).
ReferralSchema.index({ referrerId: 1, status: 1 });

// Index unique PARTIEL : un filleul ne peut être lié à QU'UN SEUL parrain.
// Les documents avec referredUserId null/sans champ sont exclus du contraintes.
// Garantit l'idempotence du claim au niveau base (E11000 → 409 REFERRAL_ALREADY_CLAIMED),
// même en cas de requêtes simultanées — remplace la course validate/findOne/save.
ReferralSchema.index(
  { referredUserId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      referredUserId: { $type: 'objectId' },
      deleted: { $ne: true },
    },
  }
);

// Exclure les referrals supprimés
ReferralSchema.pre(/^find/, function() {
  this.where({ deleted: { $ne: true } });
});

module.exports = ReferralSchema;
