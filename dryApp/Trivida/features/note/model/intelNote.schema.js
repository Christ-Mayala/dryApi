const mongoose = require('mongoose');

/**
 * Note ou rappel créé par Trivida Intel.
 * Miroir de la table SQLite `notes` du client. `remindAt` est stocké en Date
 * côté serveur ; le client le reconvertit en epoch ms au pull.
 * `spaceId`, `intelActionId` et `notificationId` restent locaux à l'appareil.
 */
const IntelNoteSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  deviceId: { type: String },
  localId: { type: Number },

  kind: { type: String, enum: ['note', 'reminder'], default: 'note' },
  title: { type: String, required: true, trim: true, maxlength: 120 },
  content: { type: String, default: '' },
  remindAt: { type: Date, default: null },
  status: { type: String, enum: ['active', 'archived'], default: 'active' },
  // Horodatage de modification côté client (epoch ms). Arbitre les conflits
  // entre deux appareils qui modifient la même note hors ligne : la version la
  // plus récente gagne ; à égalité, le deviceId le plus grand gagne.
  clientUpdatedAt: { type: Number, default: null },

  // Soft delete
  deleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  aliases: { type: [String], default: [] },
}, { timestamps: true, versionKey: false });

IntelNoteSchema.index({ userId: 1, kind: 1, status: 1 });
IntelNoteSchema.index({ userId: 1, updatedAt: 1 });

// Exclure les notes supprimées, sauf pour le pull de sync qui doit propager
// les tombstones entre appareils.
IntelNoteSchema.pre(/^find/, function() {
  if (this.options?.includeDeleted) return;
  this.where({ deleted: { $ne: true } });
});

module.exports = IntelNoteSchema;
