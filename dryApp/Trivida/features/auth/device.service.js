'use strict';

/**
 * Limite d'appareils Trivida — logique pure, sans I/O.
 *
 * Source unique des limites : `entitlements.registry` (Free 1, Premium 3,
 * Business 3). L'enregistrement effectif d'un appareil est laissé à l'appelant
 * (opération atomique `$addToSet`), cette fonction se contente de décider.
 *
 * Un client legacy qui n'envoie pas de `deviceId` reste autorisé pour ne pas
 * casser la synchronisation en place, mais aucun appareil n'est enregistré.
 */

const { PLANS, getEffectivePlan } = require('./entitlements.registry');

function normalizeDeviceIds(deviceIds) {
  return Array.isArray(deviceIds) ? deviceIds.filter((id) => id != null) : [];
}

/**
 * @param {object|null} user - utilisateur (plan + deviceIds)
 * @param {string|null|undefined} deviceId - identifiant fourni par le client
 * @returns {{ ok: boolean, plan: string, limit: number, register?: boolean, reason?: string }}
 */
function resolveDeviceAccess(user, deviceId) {
  const plan = getEffectivePlan(user);
  const limit = PLANS[plan].deviceLimit;
  const known = normalizeDeviceIds(user && user.deviceIds);

  const id = deviceId == null ? '' : String(deviceId).trim();

  // Client legacy sans identifiant : autorisé, mais rien à enregistrer.
  if (!id) return { ok: true, plan, limit, register: false };

  // Appareil déjà connu : autorisé sans ré-enregistrement.
  if (known.includes(id)) return { ok: true, plan, limit, register: false };

  if (known.length < limit) return { ok: true, plan, limit, register: true };

  return { ok: false, plan, limit, reason: 'device_limit_reached' };
}

module.exports = { resolveDeviceAccess };
