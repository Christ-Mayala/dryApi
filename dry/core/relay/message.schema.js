const mongoose = require('mongoose');

const SmsGatewayMessageSchema = new mongoose.Schema({
    direction: { type: String, enum: ['outbound', 'inbound'], required: true, index: true },
    provider: { type: String, enum: ['mtn-tinda', 'sim-gateway'], required: true, index: true },
    campaignId: { type: String, default: null, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    phone: { type: String, required: true, trim: true, maxlength: 24 },
    message: { type: String, required: true, maxlength: 1600 },
    status: {
        type: String,
        enum: ['queued', 'leased', 'sending', 'sent', 'delivered', 'failed', 'unknown', 'received'],
        required: true,
        index: true,
    },
    attempts: { type: Number, default: 0, min: 0 },
    nextAttemptAt: { type: Date, default: Date.now, index: true },
    leaseToken: { type: String, default: null, select: false },
    leaseExpiresAt: { type: Date, default: null, index: true },
    providerMessageId: { type: String, default: null, maxlength: 160 },
    errorCode: { type: String, default: null, maxlength: 80 },
    errorMessage: { type: String, default: null, maxlength: 300 },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    receivedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

SmsGatewayMessageSchema.index({ direction: 1, provider: 1, status: 1, nextAttemptAt: 1, createdAt: 1 });

module.exports = SmsGatewayMessageSchema;
