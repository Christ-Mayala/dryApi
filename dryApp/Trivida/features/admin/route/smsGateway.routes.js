const express = require('express');
const crypto = require('crypto');
const SmsGatewayMessageSchema = require('../model/smsGatewayMessage.schema');

const router = express.Router();
const LEASE_MS = 90_000;
const MAX_ATTEMPTS = 4;

function autoriserPasserelle(req, res, next) {
    const configured = String(process.env.SMS_GATEWAY_TOKEN || '');
    const supplied = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const a = Buffer.from(configured);
    const b = Buffer.from(supplied);
    if (!configured || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ success: false, message: 'Passerelle SMS non autorisée.' });
    }
    next();
}

router.use(autoriserPasserelle);

router.get('/jobs/next', async (req, res, next) => {
    try {
        const Model = req.getModel('TrividaSmsGatewayMessage', SmsGatewayMessageSchema);
        const now = new Date();
        // Une requête interrompue après le début de l’envoi est ambiguë : ne jamais la renvoyer automatiquement.
        await Model.updateMany(
            { direction: 'outbound', provider: 'sim-gateway', status: 'sending', leaseExpiresAt: { $lte: now } },
            { $set: { status: 'unknown', leaseToken: null, leaseExpiresAt: null, errorCode: 'gateway_timeout', errorMessage: 'Le téléphone n’a pas confirmé le résultat de l’envoi.' } }
        );
        await Model.findOneAndUpdate(
            { direction: 'outbound', provider: 'sim-gateway', status: 'leased', leaseExpiresAt: { $lte: now } },
            { $set: { status: 'queued', leaseToken: null, leaseExpiresAt: null }, $inc: { attempts: -1 } },
            { sort: { createdAt: 1 }, returnDocument: 'after' }
        );
        const message = await Model.findOneAndUpdate(
            { direction: 'outbound', provider: 'sim-gateway', status: 'queued', nextAttemptAt: { $lte: now }, attempts: { $lt: MAX_ATTEMPTS } },
            { $set: { status: 'leased', leaseToken: crypto.randomBytes(24).toString('hex'), leaseExpiresAt: new Date(Date.now() + LEASE_MS) }, $inc: { attempts: 1 } },
            { sort: { createdAt: 1 }, returnDocument: 'after' }
        ).select('+leaseToken');
        if (!message) return res.json({ success: true, job: null });
        res.json({ success: true, job: { id: String(message._id), phone: message.phone, message: message.message, leaseToken: message.leaseToken, attempt: message.attempts } });
    } catch (error) { next(error); }
});

router.post('/jobs/:id/start', async (req, res, next) => {
    try {
        const Model = req.getModel('TrividaSmsGatewayMessage', SmsGatewayMessageSchema);
        const result = await Model.findOneAndUpdate(
            { _id: req.params.id, direction: 'outbound', status: 'leased', leaseExpiresAt: { $gt: new Date() }, leaseToken: String(req.body?.leaseToken || '') },
            { $set: { status: 'sending', leaseExpiresAt: new Date(Date.now() + LEASE_MS) } },
            { returnDocument: 'after' }
        ).select('+leaseToken');
        if (!result) return res.status(409).json({ success: false, message: 'Réservation expirée ou déjà traitée.' });
        res.json({ success: true });
    } catch (error) { next(error); }
});

router.post('/jobs/:id/result', async (req, res, next) => {
    try {
        const { leaseToken, outcome, mayHaveSent, providerMessageId, errorCode, errorMessage } = req.body || {};
        if (!['sent', 'delivered', 'failed'].includes(outcome)) return res.status(400).json({ success: false, message: 'Résultat invalide.' });
        const Model = req.getModel('TrividaSmsGatewayMessage', SmsGatewayMessageSchema);
        const status = outcome === 'failed' && mayHaveSent === true ? 'unknown' : outcome;
        const update = {
            status,
            leaseToken: null,
            leaseExpiresAt: null,
            providerMessageId: providerMessageId ? String(providerMessageId).slice(0, 160) : null,
            errorCode: errorCode ? String(errorCode).slice(0, 80) : null,
            errorMessage: errorMessage ? String(errorMessage).slice(0, 300) : null,
        };
        if (status === 'sent' || status === 'delivered') update.sentAt = new Date();
        if (status === 'delivered') update.deliveredAt = new Date();
        const result = await Model.findOneAndUpdate(
            { _id: req.params.id, direction: 'outbound', status: 'sending', leaseToken: String(leaseToken || '') },
            { $set: update },
            { returnDocument: 'after' }
        );
        if (!result) return res.status(409).json({ success: false, message: 'Résultat déjà enregistré ou réservation invalide.' });
        res.json({ success: true, status });
    } catch (error) { next(error); }
});

router.post('/inbound', async (req, res, next) => {
    try {
        const phone = String(req.body?.phone || '').trim();
        const message = String(req.body?.message || '').trim();
        const receivedAt = req.body?.receivedAt ? new Date(req.body.receivedAt) : new Date();
        if (!phone || phone.length > 24 || !message || message.length > 1600 || Number.isNaN(receivedAt.getTime())) {
            return res.status(400).json({ success: false, message: 'Contenu du SMS reçu invalide.' });
        }
        const Model = req.getModel('TrividaSmsGatewayMessage', SmsGatewayMessageSchema);
        const saved = await Model.create({ direction: 'inbound', provider: 'sim-gateway', phone, message, status: 'received', receivedAt });
        res.status(201).json({ success: true, id: String(saved._id) });
    } catch (error) { next(error); }
});

module.exports = router;
