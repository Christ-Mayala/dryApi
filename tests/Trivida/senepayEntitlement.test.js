'use strict';

/**
 * Tests unitaires — logique d'entitlement SenePay (Phase 6, Mission 3).
 * Couvre : résolution de prix serveur, validation montant/plan,
 * idempotence des activations, calcul d'expiration.
 */

const {
  resolvePlanPrice,
  validatePlanAmount,
  isSessionOwnedBy,
  subscriptionDays,
  findDuplicatePayment,
  computePremiumUntil,
  buildIdempotentFilter,
} = require('../../dryApp/Trivida/features/payments/senepayEntitlement.service');

describe('resolvePlanPrice', () => {
  test('premium mensuel = 2000 XAF', () => {
    expect(resolvePlanPrice('premium', 'monthly')).toEqual({
      plan: 'premium',
      billingMode: 'monthly',
      price: 2000,
    });
  });

  test('premium annuel = 18000 XAF', () => {
    expect(resolvePlanPrice('premium', 'annual')).toEqual({
      plan: 'premium',
      billingMode: 'annual',
      price: 18000,
    });
  });

  test('business mensuel = 8000 XAF', () => {
    expect(resolvePlanPrice('business', 'monthly')).toEqual({
      plan: 'business',
      billingMode: 'monthly',
      price: 8000,
    });
  });

  test('business annuel = 72000 XAF', () => {
    expect(resolvePlanPrice('business', 'annual')).toEqual({
      plan: 'business',
      billingMode: 'annual',
      price: 72000,
    });
  });

  test('legacy "standard" normalisé vers premium', () => {
    expect(resolvePlanPrice('standard', 'monthly')).toEqual({
      plan: 'premium',
      billingMode: 'monthly',
      price: 2000,
    });
  });

  test('free n\'est pas achetable', () => {
    expect(resolvePlanPrice('free', 'monthly')).toBeNull();
    expect(resolvePlanPrice('basic', 'monthly')).toBeNull();
    expect(resolvePlanPrice('starter', 'monthly')).toBeNull();
  });

  test('plan inconnu n\'est pas achetable', () => {
    expect(resolvePlanPrice('gold', 'monthly')).toBeNull();
    expect(resolvePlanPrice(undefined, 'monthly')).toBeNull();
  });

  test('billingMode inconnu retombe sur mensuel', () => {
    expect(resolvePlanPrice('premium', 'weird').billingMode).toBe('monthly');
    expect(resolvePlanPrice('premium', undefined).billingMode).toBe('monthly');
  });
});

describe('validatePlanAmount', () => {
  test('accepte le montant exact du plan', () => {
    const r = validatePlanAmount('premium', 'monthly', 2000);
    expect(r.ok).toBe(true);
    expect(r.plan).toBe('premium');
    expect(r.price).toBe(2000);
  });

  test('accepte un montant numérique sous forme de chaîne', () => {
    expect(validatePlanAmount('business', 'annual', '72000').ok).toBe(true);
  });

  test('rejette un montant inférieur (escalade)', () => {
    const r = validatePlanAmount('business', 'monthly', 2000);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('amount_mismatch');
    expect(r.expected).toBe(8000);
    expect(r.got).toBe(2000);
  });

  test('rejette un montant supérieur', () => {
    expect(validatePlanAmount('premium', 'monthly', 5000).ok).toBe(false);
  });

  test('rejette un plan non achetable', () => {
    const r = validatePlanAmount('free', 'monthly', 0);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('plan_not_purchasable');
  });

  test('rejette un montant non numérique', () => {
    expect(validatePlanAmount('premium', 'monthly', 'abc').ok).toBe(false);
    expect(validatePlanAmount('premium', 'monthly', null).ok).toBe(false);
  });
});

describe('subscriptionDays', () => {
  test('mensuel = 30 jours', () => {
    expect(subscriptionDays('monthly')).toBe(30);
  });
  test('annuel = 365 jours', () => {
    expect(subscriptionDays('annual')).toBe(365);
  });
  test('valeur inconnue = 30 jours', () => {
    expect(subscriptionDays(undefined)).toBe(30);
    expect(subscriptionDays('weekly')).toBe(30);
  });
});

describe('findDuplicatePayment', () => {
  const history = [
    { orderReference: 'DRY-1', transactionId: 'TX-1' },
    { orderReference: 'DRY-2', transactionId: null },
  ];

  test('détecte un doublon par orderReference', () => {
    expect(findDuplicatePayment(history, { orderReference: 'DRY-1' })).toBe(true);
  });

  test('détecte un doublon par transactionId', () => {
    expect(findDuplicatePayment(history, { transactionId: 'TX-1' })).toBe(true);
  });

  test('pas de doublon si référence inconnue', () => {
    expect(findDuplicatePayment(history, { orderReference: 'DRY-9', transactionId: 'TX-9' })).toBe(false);
  });

  test('transactionId null ne matche pas', () => {
    expect(findDuplicatePayment(history, { transactionId: null })).toBe(false);
  });

  test('historique absent = pas de doublon', () => {
    expect(findDuplicatePayment(null, { orderReference: 'DRY-1' })).toBe(false);
    expect(findDuplicatePayment(undefined, { orderReference: 'DRY-1' })).toBe(false);
  });
});

describe('computePremiumUntil', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 0, 1);

  test('depuis maintenant quand pas d\'abonnement en cours', () => {
    const until = computePremiumUntil(now, null, 30);
    expect(until.getTime()).toBe(now + 30 * DAY);
  });

  test('prolonge depuis la fin future (ne raccourcit pas)', () => {
    const current = now + 10 * DAY;
    const until = computePremiumUntil(now, new Date(current), 30);
    expect(until.getTime()).toBe(current + 30 * DAY);
  });

  test('depuis maintenant quand l\'abonnement est expiré', () => {
    const current = now - 10 * DAY;
    const until = computePremiumUntil(now, new Date(current), 30);
    expect(until.getTime()).toBe(now + 30 * DAY);
  });
});

describe('buildIdempotentFilter', () => {
  test('inclut _id et la garde $ne sur orderReference', () => {
    const f = buildIdempotentFilter('abc', { orderReference: 'DRY-1' });
    expect(f._id).toBe('abc');
    expect(f['paymentHistory.orderReference']).toEqual({ $ne: 'DRY-1' });
  });

  test('inclut aussi transactionId s\'il est fourni', () => {
    const f = buildIdempotentFilter('abc', { orderReference: 'DRY-1', transactionId: 'TX-1' });
    expect(f['paymentHistory.transactionId']).toEqual({ $ne: 'TX-1' });
  });

  test('ignore transactionId vide', () => {
    const f = buildIdempotentFilter('abc', { orderReference: 'DRY-1', transactionId: null });
    expect(f['paymentHistory.transactionId']).toBeUndefined();
  });
});

describe('isSessionOwnedBy', () => {
  test('accepte la session du propriétaire', () => {
    expect(isSessionOwnedBy({ userId: 'u1' }, 'u1').ok).toBe(true);
  });

  test('accepte un ObjectId sérialisé en chaîne identique', () => {
    expect(isSessionOwnedBy({ userId: 'abc123' }, 'abc123').ok).toBe(true);
  });

  test('refuse la session d\'un autre utilisateur', () => {
    const r = isSessionOwnedBy({ userId: 'u2' }, 'u1');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('session_not_owned');
  });

  test('refuse quand userId demandeur est absent', () => {
    expect(isSessionOwnedBy({ userId: 'u2' }, null).ok).toBe(false);
  });

  test('tolère une session historique sans userId (legacy)', () => {
    const r = isSessionOwnedBy({}, 'u1');
    expect(r.ok).toBe(true);
    expect(r.legacy).toBe(true);
  });
});

describe('validatePlanAmount — devise', () => {
  test('accepte XAF (casse insensible)', () => {
    expect(validatePlanAmount('premium', 'monthly', 2000, 'XAF').ok).toBe(true);
    expect(validatePlanAmount('premium', 'monthly', 2000, 'xaf').ok).toBe(true);
  });

  test('refuse une devise différente du registre', () => {
    const r = validatePlanAmount('premium', 'monthly', 2000, 'USD');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('currency_mismatch');
    expect(r.expected).toBe('XAF');
  });

  test('devise absente = pas de contrôle (compatibilité)', () => {
    expect(validatePlanAmount('premium', 'monthly', 2000).ok).toBe(true);
  });
});
