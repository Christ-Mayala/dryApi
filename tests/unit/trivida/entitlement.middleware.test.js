'use strict';

/**
 * Tests unitaires — Middleware d'enforcement des droits Trivida.
 *
 * Vérifie `requirePlan` (plan minimum) et `requireFeature` (fonctionnalité) :
 *  - 401 si non authentifié ;
 *  - 403 si le plan/la fonctionnalité est insuffisant ;
 *  - passe au middleware suivant sinon.
 */

jest.mock('../../../dry/utils/http/response');

const sendResponse = require('../../../dry/utils/http/response');
const {
  requireFeature,
  requirePlan,
} = require('../../../dryApp/Trivida/features/auth/middleware/entitlement.middleware');

sendResponse.mockImplementation((res, data, message, success = true, pagination, status = 200) => {
  res.statusCode = status;
  res.body = data;
  res.success = success;
  res.message = message;
  return res;
});

function makeRes() {
  return { statusCode: 200, body: undefined };
}

function makeUser(plan) {
  return {
    _id: 'U1',
    premiumPlan: plan,
    premiumUntil: plan === 'free' ? null : new Date(Date.now() + 30 * 864e5),
  };
}

describe('requirePlan', () => {
  test('laisse passer un plan suffisant (business ≥ business)', () => {
    const next = jest.fn();
    requirePlan('business')({ user: makeUser('business') }, makeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(sendResponse).not.toHaveBeenCalled();
  });

  test('laisse passer un plan supérieur (business ≥ premium)', () => {
    const next = jest.fn();
    requirePlan('premium')({ user: makeUser('business') }, makeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('bloque un plan insuffisant (premium < business) en 403', () => {
    const next = jest.fn();
    const res = makeRes();
    requirePlan('business')({ user: makeUser('premium') }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  test('bloque un non authentifié en 401', () => {
    const next = jest.fn();
    const res = makeRes();
    requirePlan('business')({ user: null }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});

describe('requireFeature', () => {
  test('laisse passer une fonctionnalité incluse (collaboration @ business)', () => {
    const next = jest.fn();
    requireFeature('collaboration')({ user: makeUser('business') }, makeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('bloque une fonctionnalité absente du plan en 403', () => {
    const next = jest.fn();
    const res = makeRes();
    requireFeature('collaboration')({ user: makeUser('premium') }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual(expect.objectContaining({ feature: 'collaboration' }));
  });

  test('bloque un non authentifié en 401', () => {
    const next = jest.fn();
    const res = makeRes();
    requireFeature('collaboration')({ user: null }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});
