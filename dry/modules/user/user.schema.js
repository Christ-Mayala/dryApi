const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const config = require('../../../config/database');

// Permissions NOVA explicites. Une absence (`undefined`) n'accorde aucun
// privilège : le runtime et le frontend doivent rester en échec fermé jusqu'à
// l'attribution explicite d'un `novaRole` (voir migration 003).
const NovaPermissionsSchema = new mongoose.Schema(
    {
        lecture: { type: Boolean, default: true },
        edition: { type: Boolean, default: true },
        commentaire: { type: Boolean, default: true },
        partage: { type: Boolean, default: false },
        admin: { type: Boolean, default: false },
    },
    { _id: false }
);

const UserSchema = new mongoose.Schema({
    name: { type: String, required: [true, 'Un nom est obligatoire'] },
    nom: { type: String, trim: true },
    email: { type: String, required: [true, 'Un email est obligatoire'], unique: true, lowercase: true, trim: true },
    // password: {
    //     type: String,
    //     required: function() { return !this.googleId && !this.facebookId; },
    //     select: false
    // },
    password: { type: String, select: false },
    role: { type: String, enum: ['user', 'admin', 'librarian', 'client', 'agent', 'prestataire', 'professional', 'superadmin'], default: 'user' },
    // Rôle et permissions propres à l'espace de travail NOVA (synchronisés avec
    // la fiche Membre). `novaRole` est la seule source de vérité ; le rôle global
    // `role` n'accorde aucun droit NOVA et n'est jamais modifié par NOVA.
    novaRole: { type: String, enum: ['proprietaire', 'admin', 'membre', 'invite', null], default: null },
    novaPermissions: { type: NovaPermissionsSchema, default: undefined },
    // Espaces d'équipe (teamspaces) accessibles. Seuls les administrateurs NOVA
    // explicites échappent au filtrage. Pour tous les autres, un tableau vide
    // ou absent signifie « aucun espace autorisé » (échec fermé).
    novaEspaceIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Espace' }], default: undefined },
    // subtype: null = chercheur de pros | 'prestataire' = peut répondre aux leads
    subtype: { type: String, enum: [null, 'prestataire'], default: null },
    isPremium: { type: Boolean, default: false },
    premiumUntil: { type: Date },
    premiumPlan: { type: String, enum: ['free', 'starter', 'community', 'pro', 'enterprise', 'premium', 'business', 'standard'], default: 'community' },
    aiRequestsToday: { type: Number, default: 0 },
    aiRequestsResetAt: { type: Date },
    // Bonus IA permanent gagné via parrainage (s'ajoute au quota quotidien de base)
    aiBonusRequests: { type: Number, default: 0 },
    trialUsed: { type: Boolean, default: false },
    paymentHistory: [{
        plan: { type: String },
        amount: { type: Number },
        currency: { type: String, default: 'XAF' },
        billingMode: { type: String },
        status: { type: String, default: 'completed' },
        orderReference: { type: String },
        transactionId: { type: String },
        createdAt: { type: Date, default: Date.now },
    }],
    activeDevices: [{
        deviceId: { type: String },
        lastSeen: { type: Date },
    }],

    // Sync mobile : horodatage de dernière synchronisation + appareils enregistrés.
    // Écrits par sync.controller (push sync) mais strippés par le schéma strict
    // tant qu'ils n'étaient pas déclarés → jamais persistés (0/12 docs avant
    // instrumenter le 2026-12-24).
    lastSyncAt: { type: Date, default: null },
    deviceIds: [{ type: String }],
    // Badges gamification : fusionnés par intel.controller (POST /intel/preferences).
    badges: [{ type: mongoose.Schema.Types.Mixed }],
    // Clé API utilisateur chiffrée : écrite par intel.controller, jamais renvoyée
    // en clair (select:false + suppression dans les réponses admin).
    apiKeyEnc: { type: String, select: false, default: null },


    googleId: { type: String, unique: true, sparse: true, select: false },
    facebookId: { type: String, unique: true, sparse: true, select: false },

    telephone: { type: String, trim: true },
    // Consentement explicite aux SMS d’information et de nouveautés Trivida.
    smsMarketingOptIn: { type: Boolean, default: false },
    smsMarketingOptInAt: { type: Date, default: null },

    avatar: { type: String },
    avatarUrl: { type: String, default: null },
    avatarPublicId: { type: String, default: null },

    favoris: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Property' }],
    visited: [
        {
            property: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true },
            lastVisitedAt: { type: Date, default: Date.now },
            count: { type: Number, default: 1, min: 1 },
        },
    ],

    refreshTokens: { type: [String], default: [], select: false },
    resetCode: { type: String, select: false, default: null },
    resetCodeExpires: { type: Date, select: false, default: null },

    deleted: { type: Boolean, default: false, select: false },
    deletedAt: { type: Date, select: false },

    // --- SÉCURITÉ AVANCÉE ---
    loginAttempts: { type: Number, required: true, default: 0 },
    lockUntil: { type: Number },
    lastLogin: { type: Date },
    lastIp: { type: String },
    passwordChangedAt: { type: Date },
    // Compte créé par invitation : mot de passe provisoire à remplacer
    // impérativement à la première connexion (blocage côté client).
    mustChangePassword: { type: Boolean, default: false },

    status: {
        type: String,
        enum: ['active', 'inactive', 'deleted', 'banned'],
        default: 'active',
    },

    // Verification email (Fayl) et reinitialisation de mot de passe Fayl
    emailVerified: { type: Boolean, default: false },
    emailVerificationToken: { type: String, select: false, default: null },
    emailVerificationExpires: { type: Date, select: false, default: null },
    faylResetCode: { type: String, select: false, default: null },
    faylResetCodeExpires: { type: Date, select: false, default: null },
    faylResetAttempts: { type: Number, select: false, default: 0 },

    // Preferences Fayl (theme, langue, reglages par defaut des outils)
    preferences: {
        langue: { type: String, enum: ['fr'], default: 'fr' },
        theme: { type: String, enum: ['clair', 'sombre', 'auto'], default: 'auto' },
        reglagesDefaut: { type: mongoose.Schema.Types.Mixed, default: {} },
        // Prefs envoyées par l'app mobile via POST /intel/preferences : déclarées
        // ici sinon le schéma strict les strippait silencieusement à l'écriture
        // (pays, devise, budget… perdus côté serveur avant 2026-12-24).
        country: { type: String, trim: true },
        currency: { type: String, trim: true, uppercase: true },
        monthlyBudget: { type: Number, min: 0 },
        language: { type: String, trim: true },
        notifications: { type: Boolean },
    },
}, {
    timestamps: true,
    versionKey: false,
    toJSON: {
        virtuals: true,
        transform: function (doc, ret) {
            delete ret.password;
            delete ret.refreshTokens;
            delete ret.resetCode;
            delete ret.resetCodeExpires;
            delete ret.deleted;
            delete ret.deletedAt;
            delete ret.loginAttempts;
            delete ret.lockUntil;
            // Ne pas supprimer isPremium et premiumUntil car ils sont utiles au front
            return ret;

        },
    },
});

// --- MIDDLEWARES ---

UserSchema.pre(/^find/, function () {
    const q = this.getQuery() || {};

    if (q.includeDeleted === true) {
        delete q.includeDeleted;
        return;
    }

    if (q.status === 'deleted') {
        return;
    }

    if (q.status) {
        // Un filtre status explicite (ex: 'active', 'inactive') a été demandé.
        // On ne l'écrase pas, on exclut juste les soft-deleted par le flag `deleted`.
        this.where({ deleted: { $ne: true } });
        return;
    }

    this.where({ status: { $ne: 'deleted' }, deleted: { $ne: true } });
});

// Hashage du mot de passe avant sauvegarde
UserSchema.pre('save', async function () {
    if (!this.isModified('password')) return;

    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
});

// 🔥 NOUVEAU : Middleware pour synchroniser deleted et status
UserSchema.pre('save', function () {
    // Si status devient 'deleted', on met aussi deleted à true
    if (this.isModified('status') && this.status === 'deleted') {
        this.deleted = true;
        this.deletedAt = new Date();
    }

    // Si status n'est plus 'deleted', on remet deleted à false
    if (this.isModified('status') && this.status !== 'deleted' && this.deleted === true) {
        this.deleted = false;
        this.deletedAt = null;
    }

    // Si deleted devient true, on met status à 'deleted'
    if (this.isModified('deleted') && this.deleted === true) {
        this.status = 'deleted';
        this.deletedAt = new Date();
    }

    // Si deleted devient false, on remet status à 'active'
    if (this.isModified('deleted') && this.deleted === false && this.status === 'deleted') {
        this.status = 'active';
        this.deletedAt = null;
    }
});

// --- MÉTHODES D'INSTANCE ---

UserSchema.methods.matchPassword = async function (enteredPassword) {
    return await bcrypt.compare(enteredPassword, this.password);
};

// 🔥 NOUVELLE MÉTHODE : Soft delete cohérent
UserSchema.methods.softDelete = async function () {
    this.status = 'deleted';
    this.deleted = true;
    this.deletedAt = new Date();
    return await this.save();
};

// 🔥 NOUVELLE MÉTHODE : Restaurer un utilisateur
UserSchema.methods.restore = async function () {
    this.status = 'active';
    this.deleted = false;
    this.deletedAt = null;
    return await this.save();
};

UserSchema.methods.incLoginAttempts = async function () {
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

module.exports = UserSchema;
