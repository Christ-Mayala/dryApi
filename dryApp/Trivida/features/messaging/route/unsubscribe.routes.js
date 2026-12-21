/**
 * Routes de désinscription des emails de relance Trivida (publiques, sans auth).
 *
 *   GET  /api/v1/trivida/messaging/unsubscribe?token=...  → lien dans le pied d'email
 *   POST /api/v1/trivida/messaging/unsubscribe            → désinscription en un clic
 *                                                          (RFC 8058, List-Unsubscribe-Post)
 *
 * Le jeton est signé (HMAC) et ne contient que l'identifiant utilisateur : il ne
 * permet pas de lire ou modifier autre chose que le refus des relances.
 */
const express = require('express');
const router = express.Router();
const { verifyUnsubscribeToken } = require('../../admin/services/adminMessaging.service');

function page(title, message) {
    return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>` +
        `<body style="font-family:Arial,sans-serif;background:#f0f4f3;color:#1a1a2e;margin:0;padding:40px 16px;text-align:center;">` +
        `<div style="max-width:440px;margin:0 auto;background:#fff;border-radius:16px;padding:32px;">` +
        `<h1 style="font-size:20px;color:#006B4D;margin:0 0 12px;">${title}</h1>` +
        `<p style="font-size:15px;line-height:1.6;margin:0;">${message}</p></div></body></html>`;
}

async function unsubscribe(req, res) {
    const token = req.query.token || (req.body && (req.body.token || req.body.Token));
    const decoded = verifyUnsubscribeToken(token);
    if (!decoded) {
        res.status(400).type('html').send(page('Lien invalide', 'Ce lien de désinscription est invalide ou incomplet.'));
        return;
    }

    try {
        const User = req.getModel('User');
        await User.updateOne(
            { _id: decoded.userId },
            { $set: { emailOptOut: true, emailOptOutAt: new Date() } }
        );
    } catch (error) {
        console.error('[Unsubscribe] Erreur:', error.message);
        res.status(500).type('html').send(page('Erreur', 'La désinscription a échoué. Réessayez plus tard.'));
        return;
    }

    // Un POST « un clic » attend juste un 200 sans contenu HTML particulier.
    if (req.method === 'POST') {
        res.status(200).type('text').send('OK');
        return;
    }
    res.status(200).type('html').send(page(
        'Désinscription confirmée',
        'Vous ne recevrez plus les emails de relance de Trivida. Les emails liés à votre compte (mot de passe, paiement) continuent d\'être envoyés.'
    ));
}

router.get('/unsubscribe', unsubscribe);
router.post('/unsubscribe', express.urlencoded({ extended: false }), unsubscribe);

module.exports = router;
