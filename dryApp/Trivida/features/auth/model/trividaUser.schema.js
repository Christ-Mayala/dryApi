const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const config = require('../../../../../config/database');

const TrividaUserSchema = new mongoose.Schema({
    name: { type: String, required: [true, 'Un nom est obligatoire'] },
    email: { type: String, required: [true, 'Un email est obligatoire'], unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },
    telephone: { type: String, trim: true },
    
    // Rôle admin (superadmin = accès complet au panel admin ; admin/support/analyst = accès lecture)
    role: { type: String, enum: ['user', 'admin', 'superadmin', 'support', 'analyst', 'client', 'prestataire', 'professional'], default: 'user' },
    
    // Avatar
    avatarUrl: { type: String, default: null },
    avatarPublicId: { type: String, default: null },
    
    // Premium & Licensing (pour la Phase 4)
    isPremium: { type: Boolean, default: false },
    premiumUntil: { type: Date },
    premiumPlan: { type: String, enum: ['free', 'basic', 'premium', 'business'], default: 'free' },
    
    // Préférences Trivida
    // Source de vérité pour la configuration du profil : sans ces champs, le
    // pays, la devise et le budget mensuel restaient sur le téléphone et un
    // nouvel appareil redemandait tout.
    preferences: {
        currency: { type: String, default: 'XAF' },
        country: { type: String, default: null },
        monthlyBudget: { type: Number, default: 0 },
        language: { type: String, default: 'fr' },
        notifications: { type: Boolean, default: true },
        theme: { type: String, enum: ['light', 'dark', 'auto'], default: 'auto' },
    },

    // Clé API personnelle (FreeLLM) chiffrée au repos — jamais renvoyée par
    // défaut (select:false), jamais exposée à l'admin. Restaurée uniquement
    // sur le compte propriétaire (nouveau téléphone).
    apiKeyEnc: { type: String, select: false, default: null },

    // Badges obtenus (fusionnés côté serveur, jamais écrasés)
    badges: {
        type: [{ _id: false, id: String, earnedAt: Number, lostAt: Number }],
        default: [],
    },
    
    // Tokens & Sécurité
    refreshTokens: { type: [String], default: [], select: false },
    resetCode: { type: String, select: false, default: null },
    resetCodeExpires: { type: Date, select: false, default: null },
    
    // Quota IA quotidien (5 requêtes/jour avec la clé globale)
    // Remis à 0 chaque minuit via aiRequestsResetAt
    aiRequestsToday: { type: Number, default: 0 },
    aiRequestsResetAt: { type: Date, default: null },

    // Bonus permanent de requêtes IA gagné via le parrainage (et autres défis)
    // S'ajoute au quota de base GLOBAL_DAILY_LIMIT pour la journée en cours.
    aiBonusRequests: { type: Number, default: 0 },

    // Profil Intel — compagnon de vie intelligent (Trivida Intel V1)
    intelProfile: {
        mainGoal: { type: String, enum: ['maison', 'voiture', 'voyage', 'entreprise', 'emploi', 'etudes', 'famille', 'sante', 'investir', 'custom', 'general'], default: null },
        blockers: { type: [String], default: [] },
        monthlyTargetAmount: { type: Number, default: 0 },
        habits: { type: [String], default: [] },
        // Statistiques Intel (suivent le compte sur tout téléphone)
        healthScore: { type: Number, default: 0 },
        streak: { type: Number, default: 0 },
        lastStreakMilestone: { type: Number, default: 0 },
        lastInsightAt: { type: Date, default: null },
        createdAt: { type: Date, default: null },
        updatedAt: { type: Date, default: null },
    },
    
    // Sécurité avancée
    loginAttempts: { type: Number, required: true, default: 0 },
    lockUntil: { type: Number },
    lastLogin: { type: Date },
    lastIp: { type: String },
    passwordChangedAt: { type: Date },
    
    // Soft delete
    status: { type: String, enum: ['active', 'inactive', 'deleted'], default: 'active' },
    deleted: { type: Boolean, default: false, select: false },
    deletedAt: { type: Date, select: false },
    
    // Métadonnées de synchronisation
    lastSyncAt: { type: Date },
    deviceIds: { type: [String], default: [] }, // Pour le multi-device

    // Version de l'app installée sur le dernier appareil vu (envoyée par l'app
    // dans l'en-tête X-App-Version). Sert à cibler les relances « mettre à jour ».
    appVersion: { type: String, default: null },
    appVersionAt: { type: Date, default: null },

    // Refus des emails de relance (lien de désinscription / un clic).
    // Les emails transactionnels (mot de passe, paiement) ne sont pas concernés.
    emailOptOut: { type: Boolean, default: false },
    emailOptOutAt: { type: Date, default: null },
}, {
    timestamps: true,
    versionKey: false,
    toJSON: {
        virtuals: true,
        transform: function(doc, ret) {
            delete ret.password;
            delete ret.apiKeyEnc;
            delete ret.refreshTokens;
            delete ret.resetCode;
            delete ret.resetCodeExpires;
            delete ret.deleted;
            delete ret.deletedAt;
            delete ret.loginAttempts;
            delete ret.lockUntil;
            return ret;
        },
    },
});

// --- MIDDLEWARES ---

// Exclure les utilisateurs supprimés
TrividaUserSchema.pre(/^find/, function() {
    const q = this.getQuery() || {};
    if (q.includeDeleted === true) {
        delete q.includeDeleted;
        return;
    }
    if (q.status === 'deleted') return;
    this.where({ status: { $ne: 'deleted' }, deleted: { $ne: true } });
});

// Hashage du mot de passe avant sauvegarde
TrividaUserSchema.pre('save', async function() {
    if (!this.isModified('password')) return;
    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
});

// Synchroniser deleted et status
TrividaUserSchema.pre('save', function() {
    if (this.isModified('status') && this.status === 'deleted') {
        this.deleted = true;
        this.deletedAt = new Date();
    }
    if (this.isModified('status') && this.status !== 'deleted' && this.deleted === true) {
        this.deleted = false;
        this.deletedAt = null;
    }
    if (this.isModified('deleted') && this.deleted === true) {
        this.status = 'deleted';
        this.deletedAt = new Date();
    }
    if (this.isModified('deleted') && this.deleted === false && this.status === 'deleted') {
        this.status = 'active';
        this.deletedAt = null;
    }
});

// --- MÉTHODES D'INSTANCE ---

TrividaUserSchema.methods.matchPassword = async function(enteredPassword) {
    return await bcrypt.compare(enteredPassword, this.password);
};

TrividaUserSchema.methods.softDelete = async function() {
    this.status = 'deleted';
    this.deleted = true;
    this.deletedAt = new Date();
    return await this.save();
};

TrividaUserSchema.methods.restore = async function() {
    this.status = 'active';
    this.deleted = false;
    this.deletedAt = null;
    return await this.save();
};

TrividaUserSchema.methods.incLoginAttempts = async function() {
    if (this.lockUntil && this.lockUntil < Date.now()) {
        return this.constructor.updateOne(
            { _id: this._id },
            { $set: { loginAttempts: 1 }, $unset: { lockUntil: 1 } }
        );
    }
    
    const updates = { $inc: { loginAttempts: 1 } };
    const maxAttempts = parseInt(config.MAX_LOGIN_ATTEMPTS) || 5;
    const lockHours = parseInt(config.LOCK_TIME) || 2;
    
    if (this.loginAttempts + 1 >= maxAttempts) {
        updates.$set = { lockUntil: Date.now() + (lockHours * 60 * 60 * 1000) };
    }
    
    return this.constructor.updateOne({ _id: this._id }, updates);
};

module.exports = TrividaUserSchema;
