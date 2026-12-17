'use strict';

/**
 * Tests unitaires — limite d'appareils (Phase 6, Mission 5 / A7).
 *
 * Règles du registre : Free 1 appareil, Premium 3, Business 3.
 * Un client legacy sans `deviceId` reste autorisé (pas de régression), mais
 * aucun appareil n'est enregistré pour lui.
 */

const { resolveDeviceAccess } = require('../../dryApp/Trivida/features/auth/device.service');

const DAY = 24 * 60 * 60 * 1000;

function user(plan, deviceIds = [], premiumUntil) {
  return {
    premiumPlan: plan,
    premiumUntil:
      premiumUntil !== undefined
        ? premiumUntil
        : plan === 'free'
          ? null
          : new Date(Date.now() + DAY),
    deviceIds,
  };
}

describe('resolveDeviceAccess — Free (limite 1)', () => {
  test('premier appareil → autorisé et à enregistrer', () => {
    expect(resolveDeviceAccess(user('free', []), 'D1')).toEqual({
      ok: true,
      plan: 'free',
      limit: 1,
      register: true,
    });
  });

  test('appareil déjà connu → autorisé sans ré-enregistrement', () => {
    expect(resolveDeviceAccess(user('free', ['D1']), 'D1')).toEqual({
      ok: true,
      plan: 'free',
      limit: 1,
      register: false,
    });
  });

  test('deuxième appareil → refusé', () => {
    expect(resolveDeviceAccess(user('free', ['D1']), 'D2')).toEqual({
      ok: false,
      plan: 'free',
      limit: 1,
      reason: 'device_limit_reached',
    });
  });

  test('client legacy sans deviceId → autorisé, pas d\'enregistrement', () => {
    expect(resolveDeviceAccess(user('free', ['D1']), null)).toEqual({
      ok: true,
      plan: 'free',
      limit: 1,
      register: false,
    });
  });
});

describe('resolveDeviceAccess — Premium (limite 3)', () => {
  test('3e appareil → autorisé et à enregistrer', () => {
    expect(resolveDeviceAccess(user('premium', ['A', 'B']), 'C')).toEqual({
      ok: true,
      plan: 'premium',
      limit: 3,
      register: true,
    });
  });

  test('4e appareil → refusé', () => {
    expect(resolveDeviceAccess(user('premium', ['A', 'B', 'C']), 'D')).toEqual({
      ok: false,
      plan: 'premium',
      limit: 3,
      reason: 'device_limit_reached',
    });
  });
});

describe('resolveDeviceAccess — Business (limite 3)', () => {
  test('3e appareil → autorisé', () => {
    expect(resolveDeviceAccess(user('business', ['A', 'B']), 'C').ok).toBe(true);
  });

  test('4e appareil → refusé', () => {
    const result = resolveDeviceAccess(user('business', ['A', 'B', 'C']), 'D');
    expect(result.ok).toBe(false);
    expect(result.limit).toBe(3);
  });
});

describe('resolveDeviceAccess — robustesse', () => {
  test('premium échu retombe sur la limite Free', () => {
    const expired = user('premium', ['A'], new Date(Date.now() - DAY));
    const result = resolveDeviceAccess(expired, 'B');
    expect(result.plan).toBe('free');
    expect(result.limit).toBe(1);
    expect(result.ok).toBe(false);
  });

  test('deviceIds absent/non-tableau → considéré vide', () => {
    const result = resolveDeviceAccess({ premiumPlan: 'free', premiumUntil: null }, 'D1');
    expect(result.ok).toBe(true);
    expect(result.register).toBe(true);
  });

  test('utilisateur null → Free, aucun crash', () => {
    expect(resolveDeviceAccess(null, 'D1')).toEqual({
      ok: true,
      plan: 'free',
      limit: 1,
      register: true,
    });
  });
});
