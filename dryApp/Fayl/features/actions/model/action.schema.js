const mongoose = require('mongoose');

const ActionSchema = new mongoose.Schema(
  {
    utilisateurId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    outil: { type: String, required: true, trim: true },
    nomFichier: { type: String, default: '', trim: true },
    tailleAvant: { type: Number, default: 0 },
    tailleApres: { type: Number, default: 0 },
    statut: { type: String, enum: ['succes', 'echec'], default: 'succes' },
    date: { type: Date, default: Date.now },
  },
  { timestamps: false, versionKey: false }
);

module.exports = ActionSchema;
