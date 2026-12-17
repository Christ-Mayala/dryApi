/**
 * Politique de conservation des événements analytics Trivida.
 *
 * Règle produit : les événements bruts sont conservés 12 mois, puis purgés.
 * La suppression d'un compte purge immédiatement ses événements (voir
 * trividaAuth.controller.js > deleteMe) : cette fonction ne traite que l'âge.
 *
 * La purge est faite par lots pour ne pas bloquer la base sur un gros volume,
 * et elle est idempotente : la relancer ne supprime rien de plus.
 *
 * Aucune donnée n'est inventée : la fonction renvoie uniquement le nombre réel
 * de documents supprimés.
 */

const RETENTION_DAYS = 365;
const DEFAULT_BATCH_SIZE = 5000;

/**
 * Supprime les événements analytics plus anciens que la période de conservation.
 *
 * @param {object} options
 * @param {import('mongoose').Model} options.Model - modèle AnalyticsEvent
 * @param {Date} [options.now] - date de référence (injectable pour les tests)
 * @param {number} [options.retentionDays] - durée de conservation en jours
 * @param {number} [options.batchSize] - taille des lots de suppression
 * @returns {Promise<{deleted:number,cutoff:Date,retentionDays:number,batches:number}>}
 */
async function purgeOldAnalyticsEvents({
  Model,
  now = new Date(),
  retentionDays = RETENTION_DAYS,
  batchSize = DEFAULT_BATCH_SIZE,
} = {}) {
  if (!Model || typeof Model.find !== 'function' || typeof Model.deleteMany !== 'function') {
    throw new Error('purgeOldAnalyticsEvents : un modèle Mongoose est requis');
  }
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    throw new Error('purgeOldAnalyticsEvents : retentionDays doit être un nombre positif');
  }
  if (!Number.isFinite(batchSize) || batchSize <= 0) {
    throw new Error('purgeOldAnalyticsEvents : batchSize doit être un nombre positif');
  }

  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  let deleted = 0;
  let batches = 0;

  // Boucle bornée : chaque lot supprime au plus batchSize documents.
  // On s'arrête dès qu'un lot est incomplet (plus rien d'ancien).
  for (;;) {
    const ids = await Model.find({ date: { $lt: cutoff } })
      .select('_id')
      .limit(batchSize)
      .lean();

    if (!ids.length) break;

    const result = await Model.deleteMany({ _id: { $in: ids.map((doc) => doc._id) } });
    const removed = result?.deletedCount || 0;
    deleted += removed;
    batches += 1;

    if (ids.length < batchSize || removed === 0) break;
  }

  return { deleted, cutoff, retentionDays, batches };
}

module.exports = { purgeOldAnalyticsEvents, RETENTION_DAYS };
