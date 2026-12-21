'use strict';

jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../dry/utils/http/response');
jest.mock('../../dry/utils/http/httpError', () => ({
  httpError: (m, c = 400) => { const e = new Error(m); e.statusCode = c; return e; },
}));

const svc = require('../../dryApp/Trivida/features/admin/services/adminMessaging.service');

describe('adminMessaging — anti-spam', () => {
  test('analyzeSpamRisk renvoie des conseils pour un message à risque', () => {
    const w = svc.analyzeSpamRisk('GRATUIT !!!', 'Cher client, offre spéciale 100%');
    expect(Array.isArray(w)).toBe(true);
    expect(w.length).toBeGreaterThan(0);
  });
  test('analyzeSpamRisk renvoie vide pour un message propre', () => {
    const w = svc.analyzeSpamRisk('Nouvelle version disponible', 'Bonjour Jean, la version 1.2.6 est prête.');
    expect(w).toEqual([]);
  });
  test('signUnsubscribeToken / verifyUnsubscribeToken round-trip', () => {
    const token = svc.signUnsubscribeToken('user-42');
    const decoded = svc.verifyUnsubscribeToken(token);
    expect(decoded).not.toBeNull();
    expect(decoded.userId).toBe('user-42');
  });
  test('verifyUnsubscribeToken rejette un token altéré', () => {
    const token = svc.signUnsubscribeToken('user-42');
    expect(svc.verifyUnsubscribeToken(token.replace(/.$/, 'A'))).toBeNull();
    expect(svc.verifyUnsubscribeToken('garbage')).toBeNull();
  });
  test('buildUnsubscribeUrl contient le token', () => {
    const url = svc.buildUnsubscribeUrl('user-42');
    expect(url).toContain('/api/v1/trivida/messaging/unsubscribe?token=');
  });
});