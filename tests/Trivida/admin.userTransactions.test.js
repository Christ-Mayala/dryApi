'use strict';

/**
 * Tests — GET /admin/users/:id/transactions (liste complète paginée).
 *
 * Garanties :
 *  - pagination correcte (skip/limit, plafond de limit, tri date desc)
 *  - filtre type propagé
 *  - utilisateur introuvable → 404
 *  - erreur de mesure → items null (« n/d » côté admin), jamais [] qui
 *    signifierait « 0 transaction ».
 */
jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../dry/utils/http/response');
jest.mock('../../dry/utils/http/httpError', () => ({
  httpError: (message, statusCode = 400) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
  },
}));

const sendResponse = require('../../dry/utils/http/response');
const admin = require('../../dryApp/Trivida/features/admin/controller/admin.controller');

sendResponse.mockImplementation((res, data, message, success = true, pagination, status = 200) => {
  res.statusCode = status;
  res.body = data;
  res.message = message;
  return res;
});

function makeRes() {
  return { locals: {} };
}

function makeUserModel(exists = true) {
  return {
    findById: jest.fn(() => ({
      select: jest.fn(() => ({ lean: async() => (exists ? { _id: 'U1' } : null) })),
    })),
  };
}

function makeTxModel({ total = 0, items = [], fail = false } = {}) {
  const chain = {
    sort: jest.fn(() => chain),
    skip: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    select: jest.fn(() => chain),
    lean: jest.fn(async() => {
      if (fail) throw new Error('mongo down');
      return items;
    }),
  };
  const TxModel = {
    countDocuments: jest.fn(async() => {
      if (fail) throw new Error('mongo down');
      return total;
    }),
    find: jest.fn(() => chain),
    _chain: chain,
  };
  return TxModel;
}

function makeReq({ query = {}, userExists = true, tx } = {}) {
  const TxModel = tx || makeTxModel();
  const UserModel = makeUserModel(userExists);
  return {
    params: { id: 'U1' },
    query,
    getModel: (name) => (name === 'User' ? UserModel : TxModel),
    _Tx: TxModel,
  };
}

describe('admin.getUserTransactions', () => {
  test('pagine par défaut : page 1, limit 50, tri date desc', async() => {
    const items = [{ _id: 'T1', amount: 100 }, { _id: 'T2', amount: 50 }];
    const req = makeReq({ tx: makeTxModel({ total: 120, items }) });
    const res = makeRes();

    await admin.getUserTransactions(req, res);

    expect(res.body.items).toHaveLength(2);
    expect(res.body.pagination).toEqual({ page: 1, limit: 50, total: 120, pages: 3 });
    expect(req._Tx.find).toHaveBeenCalledWith({ userId: 'U1', deleted: { $ne: true } });
    expect(req._Tx._chain.sort).toHaveBeenCalledWith({ date: -1, _id: -1 });
    expect(req._Tx._chain.skip).toHaveBeenCalledWith(0);
    expect(req._Tx._chain.limit).toHaveBeenCalledWith(50);
  });

  test('page 3 avec limit 200 → skip 400', async() => {
    const req = makeReq({ query: { page: '3', limit: '200' }, tx: makeTxModel({ total: 1000 }) });
    const res = makeRes();

    await admin.getUserTransactions(req, res);

    expect(req._Tx._chain.skip).toHaveBeenCalledWith(400);
    expect(req._Tx._chain.limit).toHaveBeenCalledWith(200);
    expect(res.body.pagination).toEqual({ page: 3, limit: 200, total: 1000, pages: 5 });
  });

  test('plafonne la limit à 200 même si la requête exagère', async() => {
    const req = makeReq({ query: { limit: '9999' }, tx: makeTxModel() });
    const res = makeRes();

    await admin.getUserTransactions(req, res);

    expect(req._Tx._chain.limit).toHaveBeenCalledWith(200);
    expect(res.body.pagination.limit).toBe(200);
  });

  test('propage le filtre type', async() => {
    const req = makeReq({ query: { type: 'revenu' }, tx: makeTxModel() });
    const res = makeRes();

    await admin.getUserTransactions(req, res);

    expect(req._Tx.find).toHaveBeenCalledWith({ userId: 'U1', deleted: { $ne: true }, type: 'revenu' });
  });

  test('utilisateur introuvable → 404', async() => {
    const req = makeReq({ userExists: false });
    const res = makeRes();

    await expect(admin.getUserTransactions(req, res)).rejects.toMatchObject({ statusCode: 404 });
  });

  test('erreur de mesure → items null (pas une liste vide trompeuse)', async() => {
    const req = makeReq({ tx: makeTxModel({ fail: true }) });
    const res = makeRes();

    await admin.getUserTransactions(req, res);

    expect(res.body.items).toBeNull();
    expect(res.body.pagination.total).toBeNull();
  });
});
