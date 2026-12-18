const emailService = require('../../../../../dry/services/auth/email.service');
const logger = require('../../../../../dry/utils/logging/logger');

/**
 * URL publique du frontend Fayl, utilisee dans les liens des emails.
 * Priorite : FAYL_FRONTEND_URL, puis premier domaine non-localhost de FRONTEND_URL,
 * puis http://localhost:5173.
 */
const resolveFrontUrl = (incoming) => {
  const direct = String(process.env.FAYL_FRONTEND_URL || '').trim();
  if (direct) return direct.replace(/\/$/, '');
  // Domaine fourni par la requête (Origin/Referer du front qui appelle l'API).
  const origin = String(incoming || '').trim();
  if (origin && /^https?:\/\//i.test(origin)) return origin.replace(/\/$/, '');
  // Sources possibles : ALLOWED_ORIGINS / CORS_ORIGINS / FRONTEND_URL (aucune n'est obligatoire).
  const sources = [
    process.env.ALLOWED_ORIGINS,
    process.env.CORS_ORIGINS,
    process.env.FRONTEND_URL,
  ];
  const list = sources
    .map((v) => String(v || ''))
    .join(',')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const fayl = list.find((url) => /fayl|mon-fayl/i.test(url));
  if (fayl) return fayl.replace(/\/$/, '');
  const remote = list.find((url) => !/localhost|127\.0\.0\.1/i.test(url));
  if (remote) return remote.replace(/\/$/, '');
  return 'http://localhost:5173';
};

const escapeHtml = (value) =>
  String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const renderFaylTemplate = (file, vars) => {
  const raw = emailService.loadTemplate(file);
  if (raw) return emailService.renderTemplate(raw, vars);
  return `<p>${escapeHtml(vars.MESSAGE || '')}</p>`;
};

/** Envoie l'email de verification d'adresse (lien vers /verifier-email). */
const sendVerificationEmail = async ({ email, name, token, origin }) => {
  const appUrl = resolveFrontUrl(origin);
  const lien = `${appUrl}/verifier-email?token=${encodeURIComponent(token)}`;
  const html = renderFaylTemplate('fayl-verification.html', {
    NAME: escapeHtml(name || ''),
    VERIFY_URL: lien,
    APP_URL: appUrl,
    YEAR: new Date().getFullYear(),
  });
  const ok = await emailService.sendGenericEmail({
    email,
    subject: 'Fayl — confirme ton adresse email',
    html,
    text: `Bonjour ${name || ''}, confirme ton adresse email en ouvrant ce lien : ${lien} (valable 24 heures).`,
    throwOnError: true,
  });
  return !!ok;
};

/** Envoie l'email de reinitialisation de mot de passe (code a 6 chiffres + lien). */
const sendPasswordResetEmail = async ({ email, name, code, origin }) => {
  const appUrl = resolveFrontUrl(origin);
  const lien = `${appUrl}/reinitialiser-mot-de-passe?email=${encodeURIComponent(email)}&code=${encodeURIComponent(code)}`;
  const html = renderFaylTemplate('fayl-password-reset.html', {
    NAME: escapeHtml(name || ''),
    CODE: escapeHtml(code),
    RESET_URL: lien,
    APP_URL: appUrl,
    YEAR: new Date().getFullYear(),
  });
  const ok = await emailService.sendGenericEmail({
    email,
    subject: 'Fayl — réinitialisation de ton mot de passe',
    html,
    text: `Bonjour ${name || ''}, ton code de reinitialisation est ${code}. Il expire dans 15 minutes. Lien : ${lien}`,
    throwOnError: true,
  });
  return !!ok;
};

/** Email de confirmation apres changement de mot de passe (non bloquant). */
const sendPasswordChangedEmail = async ({ email, name, origin }) => {
  try {
    const appUrl = resolveFrontUrl(origin);
    const html = renderFaylTemplate('fayl-password-changed.html', {
      NAME: escapeHtml(name || ''),
      APP_URL: appUrl,
      YEAR: new Date().getFullYear(),
    });
    await emailService.sendGenericEmail({
      email,
      subject: 'Fayl — ton mot de passe a été modifié',
      html,
      text: 'Ton mot de passe Fayl vient d’être modifié. Si tu n’es pas à l’origine de ce changement, contacte le support.',
    });
    return true;
  } catch (error) {
    logger(`Fayl: confirmation de changement de mot de passe non envoyee: ${error.message}`, 'warning');
    return false;
  }
};

module.exports = { sendVerificationEmail, sendPasswordResetEmail, sendPasswordChangedEmail, resolveFrontUrl };
