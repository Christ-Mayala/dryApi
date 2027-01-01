/**
 * Service de messagerie — Trivida Admin Panel
 * 
 * Envoie des messages aux utilisateurs via :
 *   - Email (via Brevo API ou SMTP)
 *   - WhatsApp (via CallMeBot API gratuite)
 *   - SMS MTN v3 (OAuth serveur)
 * 
 * Utilisé pour relancer les abonnés, envoyer des notifications, etc.
 */
const axios = require('axios');
const crypto = require('crypto');

let mtnTokenCache = null;

function getMtnSmsStatus(sms = {}, env = process.env) {
    const credentialsConfigured = Boolean(String(env.MTN_SMS_TOKEN || '').trim());
    const senderConfigured = Boolean(String(sms.senderId || env.MTN_SENDER_ID || '').trim());
    const endpointConfigured = Boolean(String(env.MTN_SMS_URL || 'https://sms.mtncongo.net/api/sms/').trim());
    return {
        provider: 'mtn-tinda',
        enabled: sms.enabled === true,
        credentialsConfigured,
        senderConfigured,
        endpointConfigured,
        senderId: String(sms.senderId || env.MTN_SENDER_ID || '').trim(),
        ready: credentialsConfigured && senderConfigured && endpointConfigured,
    };
}

function getMtnSmsV3Status(sms = {}, env = process.env) {
    const credentialsConfigured = Boolean(
        String(env.MTN_SMS_CLIENT_ID || '').trim() && String(env.MTN_SMS_CLIENT_SECRET || '').trim()
    );
    const senderAddress = String(sms.senderAddress || '').trim();
    const serviceCode = String(sms.serviceCode || '').trim();
    return {
        provider: 'mtn-v3',
        enabled: sms.enabled === true,
        credentialsConfigured,
        serviceCodeConfigured: Boolean(serviceCode),
        senderMatchesServiceCode: !senderAddress || senderAddress === serviceCode,
        ready: credentialsConfigured && Boolean(serviceCode) && (!senderAddress || senderAddress === serviceCode),
    };
}

function getSimGatewayStatus(env = process.env) {
    return {
        provider: 'sim-gateway',
        configured: Boolean(String(env.SMS_GATEWAY_TOKEN_TRIVIDA || '').trim()),
        enabled: Boolean(String(env.SMS_GATEWAY_TOKEN_TRIVIDA || '').trim()),
    };
}

function normalizeMtnTindaPhone(value) {
    if (typeof value !== 'string') return null;
    let digits = value.trim().replace(/[\s().-]/g, '');
    if (digits.startsWith('00242')) digits = digits.slice(2);
    if (digits.startsWith('+')) digits = digits.slice(1);
    if (/^0[0-9]{8}$/.test(digits)) digits = `242${digits}`;
    return /^242[0-9]{9}$/.test(digits) ? digits : null;
}

async function sendMtnTindaSMS({ to, message, smsConfig = {} }) {
    const token = String(process.env.MTN_SMS_TOKEN || '').trim();
    const smsStatus = getMtnSmsStatus(smsConfig);
    const sender = String(smsConfig.senderId || process.env.MTN_SENDER_ID || '').trim();
    const endpoint = String(process.env.MTN_SMS_URL || 'https://sms.mtncongo.net/api/sms/').trim();
    const recipient = normalizeMtnTindaPhone(to);
    const text = String(message || '').trim();

    if (!smsStatus.ready) return { success: false, channel: 'sms', error: 'Le fournisseur MTN Tinda n’est pas configuré côté serveur.' };
    if (!recipient) return { success: false, channel: 'sms', error: 'Le numéro doit être un numéro valide du Congo (+242).' };
    if (!text) return { success: false, channel: 'sms', error: 'Le contenu du SMS est obligatoire.' };

    try {
        const { data, status } = await axios.post(endpoint, {
            msg: text,
            sender,
            receivers: recipient,
        }, {
            headers: {
                Authorization: `Token ${token}`,
                'Content-Type': 'application/json; charset=utf-8',
                Accept: 'application/json',
            },
            timeout: 30000,
        });

        const providerStatus = String(data?.statut ?? data?.status ?? '');
        const resultText = String(data?.resultat ?? '');
        const accepted = (status === 200 || status === 201) && (
            providerStatus === '200' || providerStatus === '201' || /^(envoy|sent|success|ok)\b/i.test(resultText.trim())
        );
        if (!accepted) {
            return { success: false, channel: 'sms', error: 'MTN Tinda n’a pas confirmé l’acceptation du SMS.' };
        }
        return {
            success: true,
            channel: 'sms',
            method: 'mtn-tinda',
            providerReference: data?.id || null,
            providerStatus: providerStatus || String(status),
        };
    } catch (error) {
        const httpStatus = Number(error?.response?.status);
        return {
            success: false,
            channel: 'sms',
            error: httpStatus ? `MTN Tinda a refusé la requête (HTTP ${httpStatus}).` : 'MTN Tinda est inaccessible ou la réponse est incertaine; aucun nouvel essai automatique n’a été fait.',
        };
    }
}

function normalizeMtnMsisdn(value) {
    const raw = String(value || '').trim();
    const internationalPrefix = raw.startsWith('+') || raw.startsWith('00');
    const digits = raw.replace(/[^0-9]/g, '').replace(/^00/, '');
    if (!internationalPrefix && digits.length < 11) return null;
    return /^[1-9][0-9]{7,14}$/.test(digits) ? digits : null;
}

async function getMtnAccessToken(env = process.env) {
    const clientId = String(env.MTN_SMS_CLIENT_ID || '').trim();
    const clientSecret = String(env.MTN_SMS_CLIENT_SECRET || '').trim();
    if (!clientId || !clientSecret) throw new Error('Identifiants MTN SMS absents de la configuration serveur.');

    const fingerprint = crypto.createHash('sha256').update(`${clientId}\0${clientSecret}`).digest('hex');
    if (mtnTokenCache?.fingerprint === fingerprint && mtnTokenCache.expiresAt > Date.now() + 60000) {
        return mtnTokenCache.value;
    }

    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret });
    const response = await axios.post(
        'https://api.mtn.com/v1/oauth/access_token/accesstoken?grant_type=client_credentials',
        body.toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 }
    );
    const token = response.data?.access_token;
    const expiresIn = Number(response.data?.expires_in);
    if (response.status !== 200 || typeof token !== 'string' || !token || !Number.isFinite(expiresIn) || expiresIn <= 0) {
        throw new Error('MTN n’a pas fourni de jeton OAuth valide.');
    }
    mtnTokenCache = { fingerprint, value: token, expiresAt: Date.now() + expiresIn * 1000 };
    return token;
}

async function sendMtnSMS({ to, message, smsConfig }) {
    const status = getMtnSmsV3Status(smsConfig);
    if (!status.ready) return { success: false, channel: 'sms', error: 'MTN SMS n’est pas entièrement configuré.' };
    const recipient = normalizeMtnMsisdn(to);
    if (!recipient) return { success: false, channel: 'sms', error: 'Le numéro de téléphone doit être au format international.' };
    const bodyText = String(message || '').trim();
    if (!bodyText || bodyText.length > 1600) {
        return { success: false, channel: 'sms', error: 'Le SMS doit contenir entre 1 et 1 600 caractères.' };
    }

    try {
        const token = await getMtnAccessToken();
        const payload = {
            receiverAddress: [recipient],
            message: bodyText,
            clientCorrelatorId: crypto.randomUUID(),
            serviceCode: String(smsConfig.serviceCode).trim(),
            requestDeliveryReceipt: false,
        };
        const senderAddress = String(smsConfig.senderAddress || '').trim();
        if (senderAddress) payload.senderAddress = senderAddress;
        const response = await axios.post('https://api.mtn.com/v3/sms/messages/sms/outbound', payload, {
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            timeout: 15000,
        });
        const providerCode = String(response.data?.statusCode || '');
        if (response.status !== 200 || providerCode !== '0000') {
            return {
                success: false,
                channel: 'sms',
                error: providerCode && providerCode !== '0000'
                    ? `MTN a refusé l’envoi (${providerCode}).`
                    : `MTN a refusé l’envoi (HTTP ${response.status}).`,
            };
        }
        return {
            success: true,
            channel: 'sms',
            method: 'mtn',
            requestId: response.data?.transactionId || null,
            deliveryStatus: response.data?.data?.status || 'UNKNOWN',
        };
    } catch (error) {
        const statusCode = Number(error?.response?.status);
        return {
            success: false,
            channel: 'sms',
            error: statusCode ? `MTN a refusé l’envoi (HTTP ${statusCode}).` : 'Le service MTN SMS est momentanément inaccessible.',
        };
    }
}
const emailService = require('../../../../../dry/services/auth/email.service');
const config = require('../../../../../config/database');

// ── Désinscription (anti-spam) ───────────────────────────────────────────────
// Chaque email de relance contient un lien de désinscription signé (HMAC) et
// les en-têtes List-Unsubscribe / List-Unsubscribe-Post (désinscription en un
// clic demandée par Gmail et Outlook pour les expéditeurs en volume).

function unsubscribeSecret() {
    return String(config.JWT_SECRET || process.env.JWT_SECRET || 'trivida-unsubscribe-dev-secret');
}

function signUnsubscribeToken(userId) {
    const payload = Buffer.from(JSON.stringify({ u: String(userId), t: Date.now() })).toString('base64url');
    const sig = crypto.createHmac('sha256', unsubscribeSecret()).update(payload).digest('base64url');
    return `${payload}.${sig}`;
}

function verifyUnsubscribeToken(token) {
    if (typeof token !== 'string' || !token.includes('.')) return null;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', unsubscribeSecret()).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        return data && data.u ? { userId: String(data.u), issuedAt: Number(data.t) || 0 } : null;
    } catch (_) {
        return null;
    }
}

function unsubscribeBaseUrl() {
    const raw = process.env.API_PUBLIC_URL || process.env.BACKEND_URL || process.env.PUBLIC_API_URL || 'https://dryapi.onrender.com';
    return String(raw).replace(/\/$/, '');
}

function buildUnsubscribeUrl(userId) {
    return `${unsubscribeBaseUrl()}/api/v1/trivida/messaging/unsubscribe?token=${encodeURIComponent(signUnsubscribeToken(userId))}`;
}

/**
 * Détecte les éléments qui font classer un email en spam par Gmail/Outlook.
 * C'est un avertissement, pas un blocage : l'admin voit la liste avant/après envoi.
 * @returns {string[]} liste de conseils (vide si le message est propre)
 */
function analyzeSpamRisk(subject, body) {
    const warnings = [];
    const s = String(subject || '');
    const b = String(body || '');
    const both = `${s}\n${b}`;

    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    if (emojiRe.test(s)) warnings.push('Sujet : retirez les emojis (facteur spam).');
    if (emojiRe.test(b)) warnings.push('Message : limitez les emojis (2 maximum).');
    if (/!{2,}/.test(s) || /!{2,}/.test(b)) warnings.push('Évitez « !! » dans le sujet et le message.');
    if (/\p{L}\p{L}/u.test(s) && s === s.toUpperCase()) warnings.push('Sujet : évitez les MAJUSCULES.');
    const capsWords = s.match(/\b[A-ZÉÀÙÂÊÎÔÛÇ]{4,}\b/g) || [];
    if (capsWords.length) warnings.push('Sujet : évitez les mots en MAJUSCULES.');
    if (s.length > 65) warnings.push('Sujet : plus de 65 caractères, il sera coupé sur mobile.');
    const risky = ['gratuit', '100%', 'garanti', 'offre spéciale', 'cliquez ici', 'urgent', 'gagnez', 'promo', 'felicitations', 'félicitations'];
    const lower = both.toLowerCase();
    const found = risky.filter(w => lower.includes(w));
    if (found.length) warnings.push(`Mots à risque spam : ${found.join(', ')}.`);
    if ((b.match(/https?:\/\//g) || []).length > 2) warnings.push('Plus de 2 liens : un seul lien suffit (la boutique).');
    if (lower.includes('cher client') || lower.includes('chers clients')) warnings.push('Évitez « Cher client » : utilisez « Bonjour {name} ».');
    return warnings;
}

/**
 * Envoyer un email via le service email existant (Brevo/SMTP)
 * @param {Object} params
 * @param {string} params.to - Adresse email du destinataire
 * @param {string} params.subject - Sujet
 * @param {string} params.html - Contenu HTML
 * @param {string} [params.text] - Version texte brut (recommandée : moins de spam)
 * @param {Object} [params.headers] - En-têtes additionnels (List-Unsubscribe, etc.)
 * @returns {Promise<Object>} Résultat de l'envoi
 */
async function sendEmail({ to, subject, html, text, headers }) {
    try {
        await emailService.sendGenericEmail({
            email: to,
            subject,
            html,
            text,
            headers,
            throwOnError: true,
        });
        return { success: true, channel: 'email', to };
    } catch (error) {
        console.error('[Messaging] Erreur envoi email:', error.message);
        // Le service email renvoie false sans lever d'erreur si throwOnError est absent.
        return { success: false, channel: 'email', to, error: error.message };
    }
}

/**
 * Envoyer un message WhatsApp via CallMeBot API
 * @param {Object} params
 * @param {string} params.phone - Numéro de téléphone (format +242...)
 * @param {string} params.message - Message texte
 * @param {string} params.apiKey - Clé API CallMeBot
 * @returns {Promise<Object>} Résultat de l'envoi
 */
function normalizeWhatsAppPhone(phone) {
    return String(phone || '').replace(/[^0-9]/g, '');
}

async function sendWhatsApp({ phone, message, apiKey }) {
    const normalizedPhone = normalizeWhatsAppPhone(phone);
    if (!apiKey) {
        return { success: false, channel: 'whatsapp', phone: normalizedPhone, error: 'Clé API WhatsApp non configurée', raw: null };
    }

    if (!normalizedPhone) {
        return { success: false, channel: 'whatsapp', phone: normalizedPhone, error: 'Numéro de téléphone manquant', raw: null };
    }

    try {
        // CallMeBot API : GET https://api.callmebot.com/whatsapp.php?phone=...&text=...&apikey=...
        const encodedMessage = encodeURIComponent(message);
        const url = `https://api.callmebot.com/whatsapp.php?phone=${normalizedPhone}&text=${encodedMessage}&apikey=${apiKey}`;

        const response = await axios.get(url, { timeout: 10000 });
        const raw = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);

        if (raw && raw.toLowerCase().includes('success')) {
            return { success: true, channel: 'whatsapp', phone: normalizedPhone, raw };
        }

        return { success: false, channel: 'whatsapp', phone: normalizedPhone, error: raw || 'Réponse inconnue', raw };
    } catch (error) {
        console.error('[Messaging] Erreur WhatsApp:', error.message);
        return { success: false, channel: 'whatsapp', phone: normalizedPhone, error: error.message, raw: error.response?.data || null };
    }
}

/**
 * Tester l'envoi WhatsApp via CallMeBot et renvoyer la réponse brute.
 * @param {Object} params
 * @param {string} params.phone - Numéro destinataire
 * @param {string} params.apiKey - Clé API CallMeBot
 * @param {string} [params.message] - Message de test
 * @returns {Promise<Object>} Résultat avec la réponse brute de CallMeBot
 */
async function testWhatsApp({ phone, apiKey, message }) {
    return sendWhatsApp({ phone, message: message || 'Test Trivida WhatsApp', apiKey });
}

/**
 * Remplacer les variables dans un template de message
 * @param {string} template - Template avec {variables}
 * @param {Object} vars - Variables à remplacer
 * @returns {string} Template avec les valeurs
 */
function renderTemplate(template, vars) {
    let result = template;
    for (const [key, value] of Object.entries(vars)) {
        result = result.replace(new RegExp(`\\{${key}\\}`, 'g'), value || '');
    }
    return result;
}

/**
 * Envoyer un SMS via une SIM physique (gateway Android local)
 * 
 * Principe : l'admin installe une app SMS Gateway sur son téléphone Android.
 * L'app expose une API HTTP locale sur le réseau (ex: http://192.168.1.100:8080).
 * Le backend envoie les SMS via cette API — le message part du vrai numéro de SIM.
 * 
 * Apps recommandées (gratuites) :
 *   - "SMS Gateway" by onemarcfifty (F-Droid)
 *   - "SMS Gateway API" (Play Store)
 * 
 * @param {Object} params
 * @param {string} params.to - Numéro de téléphone (format international)
 * @param {string} params.message - Texte du SMS
 * @param {Object} params.smsConfig - { gatewayUrl, senderNumber }
 * @returns {Promise<Object>} Résultat de l'envoi
 */
async function sendSMS({ to, message, smsConfig }) {
    if (!to) {
        return { success: false, channel: 'sms', to, error: 'Numéro de téléphone manquant' };
    }
    
    if (smsConfig?.provider === 'mtn-tinda') return sendMtnTindaSMS({ to, message, smsConfig });
    if (smsConfig?.provider === 'mtn') return sendMtnSMS({ to, message, smsConfig });

    // ── Mode 1 : Gateway Android local (SIM physique) ──
    if (smsConfig?.gatewayUrl) {
        try {
            const gatewayUrl = smsConfig.gatewayUrl.replace(/\/$/, '');
            const response = await axios.post(`${gatewayUrl}/send`, {
                phone: to,
                message: message,
            }, {
                headers: { 'Content-Type': 'application/json' },
                timeout: 15000,
            });
            
            if (response.data?.success || response.status === 200) {
                console.log(`[SMS] ✅ Envoyé via SIM physique à ${to}`);
                return { success: true, channel: 'sms', to, method: 'sim_gateway' };
            }
            return { success: false, channel: 'sms', to, error: response.data?.error || 'Échec envoi SMS' };
        } catch (error) {
            console.error('[SMS] Erreur gateway local:', error.message);
            return { success: false, channel: 'sms', to, error: `Gateway inaccessible: ${error.message}` };
        }
    }
    
    // ── Mode 2 : Provider cloud (fallback) ──
    if (smsConfig?.apiKey) {
        const provider = smsConfig.provider || 'africastalking';
        
        try {
            if (provider === 'africastalking') {
                const url = 'https://api.africastalking.com/version1/messaging';
                const response = await axios.post(url, {
                    username: smsConfig.username || 'sandbox',
                    to: [to],
                    message: message,
                    from: smsConfig.senderNumber || '',
                }, {
                    headers: { 'apiKey': smsConfig.apiKey, 'Content-Type': 'application/json' },
                    timeout: 10000,
                });
                
                if (response.data?.SMSMessageData?.recipients?.[0]?.status === 'Success') {
                    return { success: true, channel: 'sms', to, method: 'africastalking' };
                }
                return { success: false, channel: 'sms', to, error: response.data?.SMSMessageData?.Message || 'Échec' };
            }
            
            if (provider === 'twilio') {
                const url = `https://api.twilio.com/2010-04-01/Accounts/${smsConfig.accountSid}/Messages.json`;
                const response = await axios.post(url,
                    new URLSearchParams({ To: to, From: smsConfig.senderNumber, Body: message }).toString(),
                    { auth: { username: smsConfig.accountSid, password: smsConfig.apiKey }, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 }
                );
                if (response.data?.sid) return { success: true, channel: 'sms', to, method: 'twilio' };
                return { success: false, channel: 'sms', to, error: response.data?.message || 'Échec' };
            }
            
            if (provider === 'termii') {
                const url = 'https://api.termii.com/api/sms/send';
                const response = await axios.post(url, {
                    api_key: smsConfig.apiKey, type: 'plain', to, from: smsConfig.senderNumber || 'Trivida', channel: 'generic', msg: message,
                }, { timeout: 10000 });
                if (response.data?.code === 'ok') return { success: true, channel: 'sms', to, method: 'termii' };
                return { success: false, channel: 'sms', to, error: response.data?.message || 'Échec' };
            }
        } catch (error) {
            console.error(`[SMS] Erreur ${provider}:`, error.message);
            return { success: false, channel: 'sms', to, error: error.message };
        }
    }
    
    return { success: false, channel: 'sms', error: 'Aucun fournisseur SMS pris en charge n’est configuré.' };
}

// Templates propres (sans emoji, sans mots a risque spam). Source de verite
// pour l'admin; le front peut aussi les afficher en local.
const MESSAGE_TEMPLATES = {
    relance_inactive: { category: 'relance', subject: 'Nous ne vous avons pas vu recemment', body: 'Bonjour {name},\n\nIl y a un moment que nous ne vous avons pas vu sur Trivida. Vos donnees sont toujours synchronisees et pretes.\n\nReconnectez-vous pour ne rien manquer de vos finances.\n\nA bientot,\nL\'equipe Trivida' },
    relance_no_sync: { category: 'relance', subject: 'Vos donnees ne sont pas a jour', body: 'Bonjour {name},\n\nNous avons remarque que vos donnees n\'ont pas ete synchronisees depuis un moment. Connectez-vous pour garder vos finances a jour.\n\nVotre sante financiere compte pour nous.' },
    relance_churn: { category: 'relance', subject: 'Votre abonnement expire bientot', body: 'Bonjour {name},\n\nVotre plan {plan} arrive a echeance le {expiry}. Renouvelez pour continuer a profiter de toutes les fonctionnalites.\n\nNe perdez pas vos donnees et votre historique.' },
    relance_no_transaction: { category: 'relance', subject: 'Commencez a suivre vos finances', body: 'Bonjour {name},\n\nVous avez telecharge Trivida mais vous n\'avez pas encore enregistre de transaction.\n\nC\'est simple :\n1. Ouvrez l\'app\n2. Appuyez sur Ajouter\n3. Enregistrez votre premiere recette ou depense\n\nVos finances meritent d\'etre suivies.' },
    relance_reengage: { category: 'relance', subject: 'Revenez sur Trivida', body: 'Bonjour {name},\n\nIl y a un moment que Trivida ne vous a pas vu. Vos donnees sont toujours la, synchronisees et pretes.\n\nRevenez pour :\n- Suivre vos depenses du jour\n- Voir votre sante financiere\n- Atteindre vos objectifs d\'epargne\n\nA bientot,\nL\'equipe Trivida' },
    relance_streak: { category: 'relance', subject: 'Votre serie de connexion', body: 'Bonjour {name},\n\nVous risquez de perdre votre serie de connexion.\n\nOuvrez Trivida maintenant pour la maintenir active. Chaque jour compte dans votre parcours financier.\n\nNe lachez pas.' },
    relance_inactive_long: { category: 'relance', subject: 'Vos finances vous attendent', body: 'Bonjour {name},\n\nVos comptes n\'ont pas bouge depuis longtemps. Reconnectez-vous pour garder le controle de votre budget.\n\nL\'equipe Trivida' },
    promo_upgrade: { category: 'promotion', subject: 'Decouvrez les avantages Premium', body: 'Bonjour {name},\n\nDecouvrez tout le potentiel de Trivida avec le plan Premium :\n- Transactions illimitees\n- Assistant IA financier\n- Rapports avances\n- Sans publicite\n\nActivez Premium depuis l\'app.' },
    promo_intel: { category: 'promotion', subject: 'Decouvrez Trivida Intel Finance', body: 'Bonjour {name},\n\nDecouvrez notre assistant IA qui analyse vos habitudes financieres et vous donne des conseils personnalises pour atteindre vos objectifs.\n\nEssayez-le maintenant dans l\'app.' },
    promo_referral: { category: 'promotion', subject: 'Parrainez vos proches', body: 'Bonjour {name},\n\nInvitez vos amis a rejoindre Trivida et recevez des avantages pour chaque parrainage reussi.\n\nPartagez votre lien depuis l\'app.' },
    info_maintenance: { category: 'info', subject: 'Maintenance planifiee', body: 'Bonjour {name},\n\nUne maintenance est prevue le [DATE]. L\'app sera temporairement indisponible pendant environ [DUREE].\n\nVos donnees sont sauvegardees. Merci de votre comprehension.' },
    info_update: { category: 'info', subject: 'Mise a jour disponible', body: 'Bonjour {name},\n\nUne nouvelle version de Trivida est disponible sur le Play Store.\n\nNouvelles fonctionnalites et corrections de bugs.\n\nMettez a jour pour profiter des dernieres ameliorations.' },
    info_new_feature: { category: 'info', subject: 'Nouvelle fonctionnalite disponible', body: 'Bonjour {name},\n\nUne nouvelle fonctionnalite est disponible dans Trivida. Mettez a jour l\'app pour en profiter.\n\nL\'equipe Trivida' },
    info_tips: { category: 'info', subject: 'Conseil pour vos finances', body: 'Bonjour {name},\n\nPetit conseil du jour : enregistrez vos depenses chaque jour pour garder le controle de votre budget.\n\nL\'equipe Trivida' },
    update_available: { category: 'update', subject: 'Nouvelle version de Trivida disponible', body: 'Bonjour {name},\n\nLa version {version} de Trivida est disponible. Elle apporte des corrections et des ameliorations.\n\nPour en profiter, installez la mise a jour depuis le Play Store :\n{updateUrl}\n\nMerci de votre confiance,\nL\'equipe Trivida' },
    update_reminder: { category: 'update', subject: 'Pensez a mettre a jour Trivida', body: 'Bonjour {name},\n\nVotre version de Trivida n\'est pas a jour. La version {version} est disponible sur le Play Store.\n\nMettez a jour ici :\n{updateUrl}\n\nL\'equipe Trivida' },
    update_final: { category: 'update', subject: 'Dernier rappel : mise a jour de Trivida', body: 'Bonjour {name},\n\nLa version {version} de Trivida est disponible depuis plusieurs jours. Les anciennes versions ne recoivent plus les corrections.\n\nInstallez la mise a jour depuis le Play Store :\n{updateUrl}\n\nL\'equipe Trivida' },
    update_security: { category: 'update', subject: 'Mise a jour de securite disponible', body: 'Bonjour {name},\n\nUne mise a jour de securite est disponible. Installez la version {version} depuis le Play Store pour proteger vos donnees.\n\n{updateUrl}\n\nL\'equipe Trivida' },
    update_bugfix: { category: 'update', subject: 'Corrections disponibles pour Trivida', body: 'Bonjour {name},\n\nDes corrections sont disponibles dans la version {version}. Mettez a jour depuis le Play Store.\n\n{updateUrl}\n\nL\'equipe Trivida' },
    welcome_new: { category: 'info', subject: 'Bienvenue sur Trivida', body: 'Bonjour {name},\n\nBienvenue sur Trivida. Votre compte est pret. Commencez a gerer vos finances des maintenant.\n\nL\'equipe Trivida' },
    welcome_tips: { category: 'info', subject: 'Premiers pas sur Trivida', body: 'Bonjour {name},\n\nVoici quelques conseils pour bien demarrer :\n- Enregistrez vos premieres transactions\n- Definissez un budget mensuel\n- Suivez vos objectifs d\'epargne\n\nL\'equipe Trivida' },
    tip_budget: { category: 'info', subject: 'Gerez votre budget mensuel', body: 'Bonjour {name},\n\nDefinissez un budget mensuel dans Trivida pour garder le controle de vos depenses.\n\nL\'equipe Trivida' },
    tip_savings: { category: 'info', subject: 'Epargnez regulierement', body: 'Bonjour {name},\n\nFixez un objectif d\'epargne dans Trivida et suivez vos progres chaque mois.\n\nL\'equipe Trivida' },
    tip_debt: { category: 'info', subject: 'Gerez vos dettes efficacement', body: 'Bonjour {name},\n\nSuivez vos dettes dans Trivida pour ne rien oublier et planifier vos remboursements.\n\nL\'equipe Trivida' },
};

function getMessageTemplates() {
    return MESSAGE_TEMPLATES;
}

/**
 * Envoyer un message en lot (email +/ou WhatsApp +/ou SMS)
 * @param {Object} params
 * @param {Array} params.users - Liste d'utilisateurs [{name, email, telephone}]
 * @param {string} params.subject - Sujet email
 * @param {string} params.message - Corps du message
 * @param {string} params.channel - 'email' | 'whatsapp' | 'sms' | 'both'
 * @param {Object} params.whatsappConfig - { enabled, apiKey }
 * @param {Object} params.smsConfig - { provider, apiKey, senderNumber }
 * @returns {Promise<Object>} Résultats
 */
async function sendBulkMessage({ users, subject, message, channel, whatsappConfig, smsConfig }) {
    const results = {
        total: users.length,
        email: { sent: 0, failed: 0, errors: [] },
        whatsapp: { sent: 0, failed: 0, errors: [] },
        sms: { sent: 0, failed: 0, errors: [] },
    };
    
    for (const user of users) {
        // Email
        if (channel === 'email' || channel === 'both' || channel === 'email_sms') {
            if (user.email) {
                const result = await sendEmail({
                    to: user.email,
                    subject,
                    html: message.replace(/\n/g, '<br>'),
                });
                if (result.success) {
                    results.email.sent++;
                } else {
                    results.email.failed++;
                    results.email.errors.push({ email: user.email, error: result.error });
                }
            }
        }
        
        // WhatsApp
        if ((channel === 'whatsapp' || channel === 'both') && whatsappConfig?.enabled) {
            if (user.telephone) {
                const result = await sendWhatsApp({
                    phone: user.telephone,
                    message,
                    apiKey: whatsappConfig.apiKey,
                });
                if (result.success) {
                    results.whatsapp.sent++;
                } else {
                    results.whatsapp.failed++;
                    results.whatsapp.errors.push({ phone: user.telephone, error: result.error });
                }
            }
        }
        
        // SMS
        if ((channel === 'sms' || channel === 'email_sms') && smsConfig?.enabled) {
            if (user.telephone) {
                const result = await sendSMS({
                    to: user.telephone,
                    message,
                    smsConfig,
                });
                if (result.success) {
                    results.sms.sent++;
                } else {
                    results.sms.failed++;
                    results.sms.errors.push({ phone: user.telephone, error: result.error });
                }
            }
        }
        
        // Petit délai entre les envois (rate limit)
        await new Promise(r => setTimeout(r, 200));
    }
    
    return results;
}

module.exports = {
    sendEmail,
    sendWhatsApp,
    testWhatsApp,
    sendSMS,
    getMtnSmsStatus,
    getSimGatewayStatus,
    normalizeMtnTindaPhone,
    normalizeMtnMsisdn,
    renderTemplate,
    sendBulkMessage,
    analyzeSpamRisk,
    signUnsubscribeToken,
    verifyUnsubscribeToken,
    buildUnsubscribeUrl,
    getMessageTemplates,
    MESSAGE_TEMPLATES,
};
