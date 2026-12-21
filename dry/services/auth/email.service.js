const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const logger = require('../../utils/logging/logger');
const config = require('../../../config/database');

class EmailService {
  constructor() {
    this.transporter = null;
    this.provider = 'none';
    this.templateDir = path.join(__dirname, '..', '..', 'templates', 'email');
    this.lastError = null;
    this.initializeTransporter();
  }

  resolveProvider() {
    const raw = (config.EMAIL_PROVIDER || 'auto').toLowerCase();
    if (raw === 'smtp' || raw === 'resend' || raw === 'brevo') return raw;
    // Auto-détection : si BREVO_API_KEY présent → brevo, si RESEND_API_KEY → resend
    if (raw === 'auto') {
      if (config.BREVO_API_KEY) return 'brevo';
      if (config.RESEND_API_KEY) return 'resend';
    }
    return 'auto';
  }

  initializeTransporter() {
    try {
      const provider = this.resolveProvider();
      const emailConfig = {
        host: config.EMAIL_HOST || 'smtp.gmail.com',
        port: parseInt(config.EMAIL_PORT || '587', 10),
        secure: config.EMAIL_SECURE === 'true' || config.EMAIL_PORT === '465',
        auth: {
          user: config.EMAIL_USER,
          pass: config.EMAIL_PASS,
        },
      };

      if (provider === 'brevo') {
        if (!config.BREVO_API_KEY) {
          logger('Email service BREVO demande mais BREVO_API_KEY manquant', 'warning');
          this.provider = 'none';
          this.transporter = null;
          return;
        }
        this.provider = 'brevo';
        this.transporter = null;
        logger('Email service configure avec Brevo API (HTTP)', 'info');
        return;
      }

      if (provider === 'resend') {
        if (!config.RESEND_API_KEY) {
          logger('Email service RESEND demande mais RESEND_API_KEY manquant', 'warning');
          this.provider = 'none';
          this.transporter = null;
          return;
        }
        this.provider = 'resend';
        this.transporter = null;
        logger('Email service configure avec Resend API', 'info');
        return;
      }

      if (config.NODE_ENV === 'development' && !config.EMAIL_USER && provider !== 'smtp') {
        this.transporter = nodemailer.createTestAccount().then((testAccount) => {
          return nodemailer.createTransport({
            host: 'smtp.ethereal.email',
            port: 587,
            secure: false,
            auth: {
              user: testAccount.user,
              pass: testAccount.pass,
            },
          });
        }).catch((err) => {
          logger(`Echec creation compte test Ethereal: ${err.message}`, 'error');
          this.provider = 'none';
          return null;
        });
        this.provider = 'ethereal';
        logger('Email service configure avec Ethereal (developpement)', 'info');
      } else if (config.EMAIL_USER && config.EMAIL_PASS) {
        this.transporter = nodemailer.createTransport({
          ...emailConfig,
          // Timeouts explicites pour éviter les ETIMEDOUT sur Render
          connectionTimeout: 10000,  // 10s pour établir la connexion
          greetingTimeout: 10000,    // 10s pour le handshake SMTP
          socketTimeout: 15000,      // 15s d'inactivité max
          pool: false,               // Pas de pool — connexion fraîche à chaque envoi
        });
        this.provider = 'smtp';
        logger('Email service configure avec SMTP', 'info');
      } else if (provider === 'auto' && config.RESEND_API_KEY) {
        this.provider = 'resend';
        this.transporter = null;
        logger('Email service configure avec Resend API', 'info');
      } else {
        logger('Email service non configure - mode simulation', 'warning');
        this.provider = 'none';
        this.transporter = null;
      }
    } catch (error) {
      logger(`Erreur initialisation email service: ${error.message}`, 'error');
      this.provider = 'none';
      this.transporter = null;
    }
  }

  loadTemplate(filename) {
    try {
      const filePath = path.join(this.templateDir, filename);
      if (!fs.existsSync(filePath)) return null;
      return fs.readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
  }

  renderTemplate(raw, vars = {}) {
    const out = raw || '';
    return out.replace(/{{([^{}]+)}}/g, (match, key) => {
      const value = vars[key.trim()];
      return value === null || value === undefined ? match : String(value);
    });
  }

  resolveAppUrl(tenantId) {
    const raw = config.FRONTEND_URL || 'http://localhost:4200';
    const origins = raw.split(',').map(o => o.trim());
    
    if (!tenantId || origins.length <= 1) return origins[0];

    const tid = String(tenantId).toLowerCase().replace(/[^a-z0-9]/g, '');
    
    let bestMatch = null;
    let highestScore = -1;

    for (const url of origins) {
      const normalizedUrl = url.toLowerCase().replace(/[^a-z0-9]/g, '');
      let score = 0;

      // Priorité 1 : Le nom complet est présent (ex: "lastreet" dans "la-street")
      if (normalizedUrl.includes(tid)) {
        score += 100;
      } 
      // Priorité 2 : Correspondance partielle sur le début (ex: "spirit" pour "spiritemeraude")
      else if (normalizedUrl.includes(tid.substring(0, 6))) {
        score += 50;
      }

      if (score > highestScore) {
        highestScore = score;
        bestMatch = url;
      }
    }

    if (bestMatch && highestScore > 0) {
      return bestMatch;
    }

    return origins[0];
  }

  async sendViaResend(options) {
    const apiKey = config.RESEND_API_KEY;
    if (!apiKey) throw new Error('RESEND_API_KEY manquant');

    const from = config.EMAIL_FROM || 'onboarding@resend.dev';
    const payload = {
      from,
      to: [options.email],
      subject: options.subject || 'Notification',
      html: options.html || '<p>Notification</p>',
      text: options.text,
      ...(options.headers ? { headers: options.headers } : {}),
    };

    // Timeout de 10 secondes sur l'appel Resend API
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message = data && (data.message || data.error);
        const err = new Error(message || `Resend HTTP ${response.status}`);
        err.code = 'RESEND_HTTP_ERROR';
        err.httpStatus = response.status;
        err.responseBody = data;
        throw err;
      }

      return true;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error.name === 'AbortError') {
        throw new Error('Resend API timeout après 10s');
      }
      throw error;
    }
  }

  async sendViaBrevo(options) {
    const apiKey = config.BREVO_API_KEY;
    if (!apiKey) throw new Error('BREVO_API_KEY manquant');

    const fromEmail = config.EMAIL_FROM || config.FROM_EMAIL || 'noreply@example.com';
    // Brevo attend { email, name } séparément
    // Supporte "Nom <email>" ou juste "email"
    const fromMatch = fromEmail.match(/^(.+?)\s*<(.+?)>$/);
    const senderEmail = fromMatch ? fromMatch[2].trim() : fromEmail.trim();
    const senderName  = fromMatch ? fromMatch[1].trim() : (config.APP_NAME || 'Notification');

    const payload = {
      sender: { name: senderName, email: senderEmail },
      to: [{ email: options.email }],
      subject: options.subject || 'Notification',
      htmlContent: options.html || '<p>Notification</p>',
      textContent: options.text,
      // En-têtes anti-spam : List-Unsubscribe / List-Unsubscribe-Post
      // (désinscription en un clic dans Gmail et Outlook).
      ...(options.headers ? { headers: options.headers } : {}),
    };

    if (Array.isArray(options.attachments) && options.attachments.length) {
      payload.attachment = options.attachments
        .filter((a) => a && a.content && a.filename)
        .map((a) => ({
          name: String(a.filename),
          content: String(a.content),
          ...(a.encoding ? { encoding: String(a.encoding) } : {}),
        }));
    }

    // Timeout porté à 30s (réseaux lents) + 1 nouvelle tentative sur
    // timeout / erreur réseau. Un refus HTTP de Brevo n'est pas réessayé.
    const TIMEOUT_MS = 30000;
    const MAX_TENTATIVES = 2;

    const envoyer = async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

      try {
        const response = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            'api-key': apiKey,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        const data = await response.json().catch(() => null);
        if (!response.ok) {
          const message = data && (data.message || data.code);
          const err = new Error(message || `Brevo HTTP ${response.status}`);
          err.code = 'BREVO_HTTP_ERROR';
          err.httpStatus = response.status;
          throw err;
        }

        return true;
      } catch (error) {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') {
          const err = new Error(`Brevo API timeout après ${TIMEOUT_MS / 1000}s`);
          err.code = 'BREVO_TIMEOUT';
          throw err;
        }
        throw error;
      }
    };

    for (let tentative = 1; ; tentative += 1) {
      try {
        return await envoyer();
      } catch (error) {
        // Réessai uniquement sur timeout ou erreur réseau (fetch = TypeError).
        const reseau = error.code === 'BREVO_TIMEOUT' || error.name === 'TypeError';
        if (tentative >= MAX_TENTATIVES || !reseau) throw error;
        logger(
          `Email Brevo: tentative ${tentative}/${MAX_TENTATIVES} échouée (${error.message}), nouvel essai`,
          'warning'
        );
      }
    }
  }

  async sendGenericEmail(options) {
    try {
      if (!options || !options.email) {
        const err = new Error('Adresse email destination manquante');
        err.code = 'EMAIL_MISSING_DESTINATION';
        throw err;
      }

      this.lastError = null;

      if (this.provider === 'brevo') {
        await this.sendViaBrevo(options);
        logger(`Email envoye via Brevo API a ${options.email}`, 'info');
        return true;
      }

      if (this.provider === 'resend') {
        await this.sendViaResend(options);
        logger(`Email envoye via Resend a ${options.email}`, 'info');
        return true;
      }

      if (!this.transporter) {
        logger(`Email simulation -> ${options.email} | ${options.subject || 'Sans sujet'}`, 'info');
        return true;
      }

      const mailOptions = {
        from:
          config.EMAIL_FROM ||
          `"${config.APP_NAME || 'DRY API'}" <${config.EMAIL_USER}>`,
        to: options.email,
        subject: options.subject || 'Notification',
        html: options.html || '<p>Notification</p>',
        text: options.text,
        ...(options.headers ? { headers: options.headers } : {}),
      };

      let transporter = this.transporter;
      if (transporter && typeof transporter.then === 'function') {
        transporter = await transporter;
      }

      const result = await transporter.sendMail(mailOptions);

      if (config.NODE_ENV === 'development' && result.messageId) {
        const previewUrl = nodemailer.getTestMessageUrl(result);
        if (previewUrl) {
          logger(`Email envoyé (preview): ${previewUrl}`, 'info');
        } else {
          logger(`Email envoyé à ${options.email}`, 'info');
        }
      } else {
        logger(`Email envoyé à ${options.email}`, 'info');
      }

      return true;
    } catch (error) {
      this.lastError = {
        name: error?.name || 'Error',
        message: error?.message || String(error),
        code: error?.code || error?.errno || error?.type,
        status: error?.status || error?.statusCode || error?.httpStatus,
        stack: typeof error?.stack === 'string' ? error.stack.split('\n').slice(0, 12).join('\n') : undefined,
        responseBody: error?.responseBody || error?.response?.data,
      };

      const details = [
        this.lastError.message,
        this.lastError.code ? `code=${this.lastError.code}` : null,
        this.lastError.status ? `status=${this.lastError.status}` : null,
      ].filter(Boolean).join(' | ');

      logger(`Erreur envoi email: ${details}`, 'error');

      if (options?.throwOnError) {
        throw error;
      }
      return false;
    }
  }

  getLastError() {
    return this.lastError;
  }

  async sendPasswordResetEmail(email, resetCode, tenantId) {
    try {
      if (!email || !resetCode) return { success: false, message: 'Parametres invalides' };

      const subject = 'Reinitialisation de votre mot de passe';
      const html = this.generatePasswordResetTemplate(resetCode, tenantId);

      const ok = await this.sendGenericEmail({
        email,
        subject,
        html,
        text: `Votre code de reinitialisation de mot de passe est: ${resetCode}. Ce code expire dans 15 minutes.`,
      });

      return { success: !!ok, messageId: ok ? 'sent' : 'failed' };
    } catch (error) {
      logger(`Erreur envoi email reinitialisation: ${error.message}`, 'error');
      logger(`CODE RESET (fallback): ${resetCode}`, 'info');
      return { success: true, messageId: 'fallback-mode', code: resetCode };
    }
  }

  async sendPasswordResetConfirmationEmail(email, tenantId) {
    try {
      if (!email) return { success: false, message: 'Email requis' };

      const subject = 'Votre mot de passe a ete reinitialise';
      const html = this.generatePasswordResetConfirmationTemplate(tenantId);

      const ok = await this.sendGenericEmail({
        email,
        subject,
        html,
        text: 'Votre mot de passe a ete reinitialise avec succes. Si vous n\'avez pas effectue cette action, contactez le support.',
      });

      return { success: !!ok, messageId: ok ? 'sent' : 'failed' };
    } catch (error) {
      logger(`Erreur envoi email confirmation: ${error.message}`, 'error');
      return { success: false, error: error.message };
    }
  }

  generatePasswordResetTemplate(resetCode, tenantId) {
    const appName = tenantId || config.APP_NAME || 'DRY API';
    const appUrl = this.resolveAppUrl(tenantId);

    // Template dédié Trivida — OTP sans lien web, app mobile
    if (String(tenantId).toLowerCase() === 'trivida') {
      const raw = this.loadTemplate('trivida-password-reset.html');
      if (raw) {
        // Passer le code complet — plus simple et plus fiable que les digits séparés
        const code = String(resetCode).padStart(6, '0');
        // Aussi passer les digits individuels pour compatibilité template
        const digits = code.split('');
        return this.renderTemplate(raw, {
          RESET_CODE: code,
          D1: digits[0], D2: digits[1], D3: digits[2],
          D4: digits[3], D5: digits[4], D6: digits[5],
          YEAR: new Date().getFullYear(),
        });
      }
    }

    const raw = this.loadTemplate('password-reset.html');
    if (!raw) {
      return `Code: ${resetCode}`;
    }

    return this.renderTemplate(raw, {
      RESET_CODE: resetCode,
      APP_NAME: appName,
      APP_URL: appUrl,
      YEAR: new Date().getFullYear(),
    });
  }

  generatePasswordResetConfirmationTemplate(tenantId) {
    const appName = tenantId || config.APP_NAME || 'DRY API';
    const appUrl = this.resolveAppUrl(tenantId);

    // Template dédié Trivida — confirmation sans bouton web, app mobile
    if (String(tenantId).toLowerCase() === 'trivida') {
      const raw = this.loadTemplate('trivida-password-reset-confirmation.html');
      if (raw) {
        return this.renderTemplate(raw, {
          YEAR: new Date().getFullYear(),
        });
      }
    }

    const raw = this.loadTemplate('password-reset-confirmation.html');
    if (!raw) {
      return 'Mot de passe réinitialisé avec succès';
    }

    return this.renderTemplate(raw, {
      APP_NAME: appName,
      APP_URL: appUrl,
      YEAR: new Date().getFullYear(),
    });
  }

  /**
   * Gabarit de l'e-mail de bienvenue, adapté au tenant (Trivida, SCIM, NOVA…).
   *
   * Toutes les variables du gabarit sont fournies : un placeholder non renseigné
   * resterait affiché tel quel dans l'e-mail reçu (cas du bouton NOVA qui
   * pointait vers « {{APP_URL}}/login » faute d'URL injectée).
   */
  generateWelcomeTemplate(name, tenantId) {
    const appName = tenantId || config.APP_NAME || 'DRY API';
    const appUrl = this.resolveAppUrl(tenantId);
    const annee = new Date().getFullYear();
    const tenant = String(tenantId || '').toLowerCase();

    // Trivida — application mobile : aucun bouton vers une version web.
    if (tenant === 'trivida') {
      const raw = this.loadTemplate('trivida-welcome.html');
      if (raw) {
        return this.renderTemplate(raw, { NAME: name, YEAR: annee });
      }
    }

    // SCIM — thème sombre / or.
    if (tenant === 'scim') {
      const raw = this.loadTemplate('scim-welcome.html');
      if (raw) {
        return this.renderTemplate(raw, { NAME: name, APP_URL: appUrl, YEAR: annee });
      }
    }

    // NOVA — thème noir et or.
    if (tenant === 'nova') {
      const raw = this.loadTemplate('nova-welcome.html');
      if (raw) {
        return this.renderTemplate(raw, {
          // Le gabarit commence par « Bienvenue {{NAME}} ! » : un nom vide
          // laisserait une phrase tronquée, d'où ce repli lisible.
          NAME: String(name || '').trim() || 'à bord',
          APP_NAME: appName,
          APP_URL: appUrl,
          YEAR: annee,
        });
      }
    }

    // Gabarit générique (compatibilité).
    const raw = this.loadTemplate('welcome.html');
    if (!raw) {
      return `Bienvenue ${name}`;
    }
    return this.renderTemplate(raw, {
      NAME: name,
      APP_NAME: appName,
      APP_URL: appUrl,
      YEAR: annee,
    });
  }

  generateLeadNotificationTemplate(lead, professionalName, tenantId, prosCount = 0) {
    const appName = tenantId || config.APP_NAME || 'La STREET';
    const appUrl = this.resolveAppUrl(tenantId);
    const raw = this.loadTemplate('lead-notification.html');
    
    // Wording Urgence atténué pour les filtres anti-spam
    let urgencyLabel = 'Planifié';
    if (lead.urgency === 'aujourd-hui') urgencyLabel = 'Dès que possible';
    if (lead.urgency === 'demain') urgencyLabel = 'Prochainement';

    const competitionText = prosCount > 1 
      ? `<p style="font-size: 13px; color: #64748b;">Note : Cette demande a été partagée avec <strong>${prosCount} professionnels</strong> qualifiés.</p>`
      : `<p style="font-size: 13px; color: #64748b;">Note : Une réponse rapide vous permettra d'être mis en relation prioritairement.</p>`;

    if (!raw) {
      // Fallback au cas où le fichier template est manquant
      return `<h2>Nouvelle demande de service</h2><p>Expertise demandée : ${lead.serviceType}</p>`;
    }

    return this.renderTemplate(raw, {
      PROFESSIONAL_NAME: (professionalName || '').trim(),
      SERVICE_TYPE: (lead.serviceType || '').trim(),
      LOCATION: (lead.location || '').trim() || 'Congo',
      URGENCY_LABEL: (urgencyLabel || '').trim(),
      DESCRIPTION: (lead.description || '').trim().substring(0, 100) + '...',
      COMPETITION_TEXT: (competitionText || '').trim(),
      LEAD_URL: `${appUrl}/leads/${lead._id}`,
      APP_NAME: appName,
      YEAR: new Date().getFullYear()
    });
  }

  generateAgenceCreatedTemplate(userName, agenceName, link, tenantId) {
    const appName = tenantId || config.APP_NAME || 'DRY API';
    const appUrl = this.resolveAppUrl(tenantId);
    const raw = this.loadTemplate('agence-created.html');

    if (!raw) {
      return `<p>Agence ${agenceName} creee</p>`;
    }

    return this.renderTemplate(raw, {
      USER_NAME: userName,
      AGENCE_NAME: agenceName,
      LINK: link,
      APP_NAME: appName,
      APP_URL: appUrl,
      YEAR: new Date().getFullYear(),
    });
  }

  generateNotificationTemplate(message, tenantId) {
    const appName = tenantId || config.APP_NAME || 'DRY API';
    const appUrl = this.resolveAppUrl(tenantId);
    const raw = this.loadTemplate('notification.html');

    if (!raw) {
      return `<p>${message}</p>`;
    }

    return this.renderTemplate(raw, {
      MESSAGE: message,
      APP_NAME: appName,
      APP_URL: appUrl,
      YEAR: new Date().getFullYear(),
    });
  }

  generateAdminDirectEmailTemplate(message, name, tenantId) {
    const appName = tenantId || config.APP_NAME || 'La STREET';
    const appUrl = this.resolveAppUrl(tenantId);
    const raw = this.loadTemplate('admin-direct-email.html');

    const vars = {
      MESSAGE: message,
      NAME: name || 'Client',
      APP_NAME: appName,
      APP_URL: appUrl,
      YEAR: new Date().getFullYear(),
    };

    if (!raw) {
      // Fallback au cas où le template admin serait absent
      return this.generateNotificationTemplate(message, tenantId);
    }

    // On permet aussi de remplacer des variables à l'intérieur du message lui-même
    // ex: si l'admin écrit "Bonjour {name}" dans son message
    let renderedMessage = message;
    renderedMessage = renderedMessage.replace(/\{name\}/g, vars.NAME);
    renderedMessage = renderedMessage.replace(/\{app_name\}/g, vars.APP_NAME);
    vars.MESSAGE = renderedMessage;

    return this.renderTemplate(raw, vars);
  }

  /**
   * Génère le HTML du reçu de paiement SenePay.
   * @param {Object} params
   * @param {string} params.name            - Nom de l'utilisateur
   * @param {number} params.amount          - Montant payé
   * @param {string} params.currency        - Devise (XAF, XOF…)
   * @param {string} params.orderReference  - Référence commande
   * @param {string} params.transactionId   - ID transaction SenePay
   * @param {string} params.operator        - Opérateur mobile money
   * @param {number} params.fees            - Frais prélevés
   * @param {number} params.netAmount       - Montant net crédité
   * @param {string} params.paidAt          - Date du paiement (ISO)
   * @param {string} params.tenantId        - ID de l'application
   */
  generatePaymentReceiptTemplate({
    name, amount, currency, orderReference, transactionId,
    operator, fees, netAmount, paidAt, tenantId,
  }) {
    const appName = tenantId || config.APP_NAME || 'DRY API';
    const appUrl  = this.resolveAppUrl(tenantId);
    const raw     = this.loadTemplate('payment-receipt.html');

    const formatDate = (iso) => {
      try {
        return new Intl.DateTimeFormat('fr-FR', {
          dateStyle: 'long', timeStyle: 'short',
          timeZone: 'Africa/Brazzaville',
        }).format(new Date(iso));
      } catch { return iso || ''; }
    };

    if (!raw) {
      return `<p>Paiement confirmé — Référence : ${orderReference} — Montant : ${amount} ${currency}</p>`;
    }

    return this.renderTemplate(raw, {
      NAME:            name || 'Client',
      AMOUNT:          String(amount),
      CURRENCY:        currency || 'XAF',
      ORDER_REFERENCE: orderReference || '-',
      TRANSACTION_ID:  transactionId  || '-',
      OPERATOR:        (operator || '-').toUpperCase(),
      FEES:            String(fees ?? 0),
      NET_AMOUNT:      String(netAmount ?? amount),
      PAID_AT:         formatDate(paidAt),
      APP_NAME:        appName,
      APP_URL:         appUrl,
      YEAR:            new Date().getFullYear(),
    });
  }

  /**
   * Envoie le reçu de paiement à l'utilisateur.
   */
  async sendPaymentReceipt({ email, name, amount, currency, orderReference,
    transactionId, operator, fees, netAmount, paidAt, tenantId }) {
    try {
      if (!email) return { success: false, message: 'Email requis' };
      const appName = tenantId || config.APP_NAME || 'DRY API';
      const html = this.generatePaymentReceiptTemplate({
        name, amount, currency, orderReference, transactionId,
        operator, fees, netAmount, paidAt, tenantId,
      });
      const ok = await this.sendGenericEmail({
        email,
        subject: `Reçu de paiement — ${orderReference} — ${appName}`,
        html,
        text: `Paiement confirmé. Référence : ${orderReference}. Montant : ${amount} ${currency}. Transaction : ${transactionId}.`,
      });
      return { success: !!ok };
    } catch (error) {
      logger(`Erreur envoi reçu paiement: ${error.message}`, 'error');
      return { success: false, error: error.message };
    }
  }

  async verifyConfiguration() {
    try {
      if (this.provider === 'resend') {
        if (!config.RESEND_API_KEY) {
          return { configured: false, error: 'RESEND_API_KEY manquant' };
        }
        return { configured: true };
      }

      if (!this.transporter) {
        return { configured: false, error: 'Transporteur non configure' };
      }

      let transporter = this.transporter;
      if (transporter && typeof transporter.then === 'function') {
        transporter = await transporter;
      }

      await transporter.verify();
      return { configured: true };
    } catch (error) {
      return { configured: false, error: error.message };
    }
  }
}

module.exports = new EmailService();
