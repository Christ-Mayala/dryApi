'use strict';

/**
 * Tests unitaires — durcissement des entitlements (Phase 6, Mission 5).
 *
 * Couvre :
 *   - A6 : premium/business sans `premiumUntil` → Free après la fenêtre de
 *     transition documentée (surchargeable par env pour tests/ops) ;
 *   - A7 : `isPremium` dérivé de `premiumPlan + premiumUntil` (plus de double
 *     source de vérité) ;
 *   - A8 : jamais de `premiumPlan = null`, expiration écrite en `free` ;
 *   - limites d'appareils exposées par le registre.
 */

const {
  getEffectivePlan,
  getEntitlements,
  deriveIsPremium,
  applyExpiration,
  defaultPlanFields,
  normalizePlan,
} = require('../../dryApp/Trivida/features/auth/entitlements.registry');

const GRACE_ENV = 'TRIVIDA_LEGACY_PLAN_GRACE_UNTIL';
const DAY = 24 * 60 * 60 * 1000;

function withGrace(value, fn) {
  const saved = process.env[GRACE_ENV];
  if (value === undefined) delete process.env[GRACE_ENV];
  else process.env[GRACE_ENV] = value;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env[GRACE_ENV];
    else process.env[GRACE_ENV] = saved;
  }
}

function makeUser(overrides = {}) {
  return { premiumPlan: 'free', premiumUntil: null, isPremium: false, ...overrides };
}

describe('getEffectivePlan — expiration', () => {
  test('plan free → free', () => {
    expect(getEffectivePlan(makeUser())).toBe('free');
    expect(getEffectivePlan(null)).toBe('free');
    expect(getEffectivePlan(undefined)).toBe('free');
  });

  test('premium avec échéance future → premium', () => {
    const user = makeUser({ premiumPlan: 'premium', premiumUntil: new Date(Date.now() + 7 * DAY) });
    expect(getEffectivePlan(user)).toBe('premium');
  });

  test('premium échu → free', () => {
    const user = makeUser({ premiumPlan: 'premium', premiumUntil: new Date(Date.now() - DAY) });
    expect(getEffectivePlan(user)).toBe('free');
  });

  test('business échu → free', () => {
    const user = makeUser({ premiumPlan: 'business', premiumUntil: new Date(Date.now() - DAY) });
    expect(getEffectivePlan(user)).toBe('free');
  });

  test('basic (legacy) normalisé vers free', () => {
    expect(getEffectivePlan(makeUser({ premiumPlan: 'basic' }))).toBe('free');
  });

  test('standard (legacy) normalisé vers premium', () => {
    expect(normalizePlan('standard')).toBe('premium');
  });
});

describe('getEffectivePlan — A6 : premium sans premiumUntil', () => {
  test('pendant la fenêtre de transition par défaut → encore honoré', () => {
    // La fenêtre par défaut est documentée dans 45-ENTITLEMENT-HARDENING.md.
    // À la date des tests elle court jusqu'au 2027-03-31.
    const user = makeUser({ premiumPlan: 'premium', premiumUntil: null });
    expect(getEffectivePlan(user)).toBe('premium');
  });

  test('env = "none" → durcissement immédiat vers free', () => {
    withGrace('none', () => {
      const user = makeUser({ premiumPlan: 'business', premiumUntil: null });
      expect(getEffectivePlan(user)).toBe('free');
    });
  });

  test('env = date passée → free', () => {
    withGrace(new Date(Date.now() - DAY).toISOString(), () => {
      const user = makeUser({ premiumPlan: 'premium', premiumUntil: null });
      expect(getEffectivePlan(user)).toBe('free');
    });
  });

  test('env = date future → premium conservé', () => {
    withGrace(new Date(Date.now() + 30 * DAY).toISOString(), () => {
      const user = makeUser({ premiumPlan: 'premium', premiumUntil: null });
      expect(getEffectivePlan(user)).toBe('premium');
    });
  });

  test('env invalide → retombe sur la fenêtre par défaut', () => {
    withGrace('pas-une-date', () => {
      const user = makeUser({ premiumPlan: 'premium', premiumUntil: null });
      expect(getEffectivePlan(user)).toBe('premium');
    });
  });
});

describe('deriveIsPremium — A7 (source unique de vérité)', () => {
  test('free → false', () => {
    expect(deriveIsPremium(makeUser())).toBe(false);
  });

  test('premium actif → true', () => {
    const user = makeUser({ premiumPlan: 'premium', premiumUntil: new Date(Date.now() + DAY) });
    expect(deriveIsPremium(user)).toBe(true);
  });

  test('premium échu → false malgré isPremium=true resté en base', () => {
    const user = makeUser({
      premiumPlan: 'premium',
      premiumUntil: new Date(Date.now() - DAY),
      isPremium: true,
    });
    expect(deriveIsPremium(user)).toBe(false);
  });

  test('sans premiumUntil durci (env none) → false', () => {
    withGrace('none', () => {
      const user = makeUser({ premiumPlan: 'business', isPremium: true });
      expect(deriveIsPremium(user)).toBe(false);
    });
  });
});

describe('applyExpiration — A8 (jamais premiumPlan=null)', () => {
  test('premium échu → premiumPlan=free, isPremium=false, retour true', () => {
    const user = makeUser({
      premiumPlan: 'premium',
      premiumUntil: new Date(Date.now() - DAY),
      isPremium: true,
    });
    expect(applyExpiration(user)).toBe(true);
    expect(user.premiumPlan).toBe('free');
    expect(user.isPremium).toBe(false);
  });

  test('premium actif → inchangé, retour false', () => {
    const user = makeUser({ premiumPlan: 'premium', premiumUntil: new Date(Date.now() + DAY) });
    expect(applyExpiration(user)).toBe(false);
    expect(user.premiumPlan).toBe('premium');
  });

  test('free → inchangé, retour false', () => {
    const user = makeUser();
    expect(applyExpiration(user)).toBe(false);
    expect(user.premiumPlan).toBe('free');
  });

  test('null → false sans jeter', () => {
    expect(applyExpiration(null)).toBe(false);
  });
});

describe('defaultPlanFields — A8', () => {
  test('un nouveau compte est free, jamais null', () => {
    expect(defaultPlanFields()).toEqual({
      isPremium: false,
      premiumPlan: 'free',
      premiumUntil: null,
    });
  });

  test('retourne un nouvel objet à chaque appel (immuabilité)', () => {
    const a = defaultPlanFields();
    const b = defaultPlanFields();
    expect(a).not.toBe(b);
    a.premiumPlan = 'business';
    expect(b.premiumPlan).toBe('free');
  });
});

describe('getEntitlements — cohérence après expiration', () => {
  test('premium échu → droits Free, aucun accès Premium', () => {
    const user = makeUser({
      premiumPlan: 'premium',
      premiumUntil: new Date(Date.now() - DAY),
      aiRequestsToday: 0,
    });
    const ent = getEntitlements(user);
    expect(ent.plan).toBe('free');
    expect(ent.features.business_module).toBe(false);
    expect(ent.features.export).toBe(false);
    expect(ent.features.ocr_scan).toBe(false);
    expect(ent.limits.devices).toBe(1);
    expect(ent.prices.monthly).toBe(0);
  });

  test('premium actif → quota et limites Premium', () => {
    const user = makeUser({ premiumPlan: 'premium', premiumUntil: new Date(Date.now() + DAY) });
    const ent = getEntitlements(user);
    expect(ent.plan).toBe('premium');
    expect(ent.aiDailyQuota).toBe(20);
    expect(ent.limits.devices).toBe(3);
    expect(ent.features.export).toBe(true);
  });

  test('business actif → collaboration et workspace', () => {
    const user = makeUser({ premiumPlan: 'business', premiumUntil: new Date(Date.now() + DAY) });
    const ent = getEntitlements(user);
    expect(ent.plan).toBe('business');
    expect(ent.features.collaboration).toBe(true);
    expect(ent.features.business_workspace).toBe(true);
  });
});
