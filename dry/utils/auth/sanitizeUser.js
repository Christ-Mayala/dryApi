/**
 * Sanitisation d'un document User avant envoi au client.
 *
 * Pourquoi ce module existe : `select: false` et le `transform` de `toJSON`
 * protègent les lectures (`find`, `res.json` d'un document Mongoose), mais PAS
 * `toObject()` sur un document qui vient d'être créé. `User.create(payload)`
 * conserve le hash bcrypt en mémoire, et `user.toObject()` le renvoie tel quel :
 * `POST /register` exposait donc le hash du mot de passe du nouvel utilisateur.
 *
 * Toute réponse contenant un User doit passer par ici (ou par `toJSON`), afin
 * que la liste des champs interdits reste définie à UN seul endroit.
 *
 * @module dry/utils/auth/sanitizeUser
 */

// Champs qui ne doivent jamais sortir de l'API.
const SENSITIVE_FIELDS = [
  'password',
  'refreshTokens',
  'resetCode',
  'resetCodeExpires',
  'emailVerificationToken',
  'emailVerificationExpires',
  'faylResetCode',
  'faylResetCodeExpires',
  'faylResetAttempts',
  'deleted',
  'deletedAt',
  'loginAttempts',
  'lockUntil',
];

/**
 * @param {object|import('mongoose').Document} doc Document User ou objet brut.
 * @returns {object} Copie sérialisable, sans champ sensible.
 */
const sanitizeUser = (doc) => {
  if (!doc) return doc;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  for (const key of SENSITIVE_FIELDS) {
    delete obj[key];
  }
  return obj;
};

module.exports = sanitizeUser;
module.exports.SENSITIVE_FIELDS = SENSITIVE_FIELDS;
