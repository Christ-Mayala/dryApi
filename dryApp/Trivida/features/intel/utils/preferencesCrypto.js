/**
 * Chiffrement au repos de la clé API personnelle (FreeLLM) stockée dans le
 * compte utilisateur.
 *
 * AES-256-GCM avec une clé dérivée d'un secret serveur (PREFERENCES_ENC_KEY,
 * à défaut JWT_SECRET). Le format stocké est `v1:<iv b64>:<tag b64>:<data b64>`.
 * Si le déchiffrement échoue (secret changé, donnée corrompue), on renvoie null :
 * l'app redemandera simplement la clé, sans jamais bloquer le compte.
 */
const crypto = require('crypto');

const PREFIX = 'v1';

function getKey() {
  const secret =
    process.env.PREFERENCES_ENC_KEY ||
    process.env.JWT_SECRET ||
    'trivida-preferences-dev-key';
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function encryptSecret(plain) {
  if (typeof plain !== 'string' || !plain) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptSecret(stored) {
  if (typeof stored !== 'string' || !stored.startsWith(`${PREFIX}:`)) return null;
  try {
    const [, ivB64, tagB64, dataB64] = stored.split(':');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getKey(),
      Buffer.from(ivB64, 'base64')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch (e) {
    return null;
  }
}

module.exports = { encryptSecret, decryptSecret };
