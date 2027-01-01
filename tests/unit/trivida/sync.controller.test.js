/**
 * Tests unitaires — Sync Controller (multi-appareils)
 *
 * Couvre :
 *   1. INSERT idempotent (ré-écriture du même enregistrement)
 *   2. INSERT collision cross-device (contenu différent → split)
 *   3. INSERT nouveau document
 *   4. UPDATE via localId canonique
 *   5. UPDATE via aliases (après split)
 *   6. UPDATE introuvable → erreur
 *   7. DELETE via localId canonique
 *   8. DELETE via aliases (après split)
 *   9. DELETE introuvable → succès idempotent (déjà absent)
 *  10. Invoice INSERT collision → numéro renommé
 *  11. Pull → fallback localId pour doc sans localId
 *  12. Pull → deduplication invoiceNumber
 *  13. Stats → retours corrects
 *  14. Push opération non supportée → erreur dans errors[]
 */

jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../../dry/utils/http/response');

const sendResponse = require('../../../dry/utils/http/response');
const syncController = require('../../../dryApp/Trivida/features/sync/controller/sync.controller');

describe('Sync Controller (multi-appareils)', () => {
    let mockTransactionModel;
    let mockInvoiceModel;
    let mockUserModel;
    let req;
    let res;

    const USER_ID = 'USER123';

    const makeDoc = (overrides = {}) => ({
        _id: 'DOC_' + Math.random().toString(36).slice(2, 8),
        userId: USER_ID,
        localId: 1,
        type: 'depense',
        category: 'Transport',
        amount: 1500,
        date: new Date('2026-01-15'),
        description: 'Essence voiture',
        deleted: false,
        updatedAt: new Date(),
        createdAt: new Date(),
        ...overrides,
    });

    const makeInvoice = (overrides = {}) => ({
        _id: 'INV_' + Math.random().toString(36).slice(2, 8),
        userId: USER_ID,
        localId: 5,
        invoiceNumber: 'FAC-001',
        amount: 25000,
        date: new Date('2026-01-10'),
        status: 'impayée',
        deleted: false,
        updatedAt: new Date(),
        createdAt: new Date(),
        ...overrides,
    });

    const makeResponse = () => {
        const r = { locals: {} };
        r.status = jest.fn().mockReturnValue(r);
        r.json = jest.fn().mockReturnValue(r);
        r.send = jest.fn().mockReturnValue(r);
        return r;
    };

    beforeEach(() => {
        jest.clearAllMocks();

        mockTransactionModel = {
            findOne: jest.fn(),
            find: jest.fn(),
            findOneAndUpdate: jest.fn(),
            updateOne: jest.fn(),
            countDocuments: jest.fn().mockResolvedValue(0),
            exists: jest.fn().mockResolvedValue(null),
        };

        mockInvoiceModel = {
            findOne: jest.fn(),
            find: jest.fn(),
            findOneAndUpdate: jest.fn(),
            updateOne: jest.fn(),
            countDocuments: jest.fn().mockResolvedValue(0),
            exists: jest.fn().mockResolvedValue(null),
        };

        mockUserModel = {
            findByIdAndUpdate: jest.fn().mockResolvedValue({ _id: USER_ID }),
            updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        };

        req = {
            body: { operations: [] },
            query: {},
            user: { _id: USER_ID, premiumPlan: 'premium', lastSyncAt: null },
            getModel: jest.fn((name) => {
                if (name === 'User') return mockUserModel;
                if (name === 'TrividaInvoice') return mockInvoiceModel;
                if (name === 'TrividaTransaction') return mockTransactionModel;
                return mockTransactionModel;
            }),
        };

        res = makeResponse();
        sendResponse.mockImplementation((_res, _data, _msg) => { _res.json({ success: true }); return _res; });
    });

    // ─── helpers ──────────────────────────────────────────────────────────────

    /** Configure les mocks pour que Model.find({userId,$or}) renvoie `docs` */
    function mockFindForVariants(model, docs) {
        model.find.mockImplementation(() => ({
            lean: jest.fn().mockResolvedValue(docs),
        }));
    }

    /** Configure le chaînage mongoose Model.find().sort().limit().lean() pour pull */
    function mockFindForPull(model, docs, count = docs.length) {
        model.find.mockReturnValue({
            setOptions: jest.fn().mockReturnThis(),
            sort: jest.fn().mockReturnValue({
                limit: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue(docs),
                }),
            }),
        });
        model.countDocuments.mockResolvedValue(count);
    }

    /** Modèle vide (pull) pour toutes les autres entités */
    function makeEmptyPullModel() {
        return {
            find: jest.fn().mockReturnValue({
                setOptions: jest.fn().mockReturnThis(),
                sort: jest.fn().mockReturnValue({
                    limit: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
                }),
            }),
            countDocuments: jest.fn().mockResolvedValue(0),
            updateOne: jest.fn().mockResolvedValue(),
        };
    }

    /** Configurer req.getModel pour le pull complet (transaction + invoice) */
    function mockPullGetModel(extra) {
        req.getModel.mockImplementation((name) => {
            if (name === 'User') return mockUserModel;
            if (name === 'TrividaTransaction') return mockTransactionModel;
            if (name === 'TrividaInvoice') return mockInvoiceModel;
            return makeEmptyPullModel();
        });
        if (extra) extra();
    }

    // ─── Évaluateur en mémoire pour tester la vraie pagination keyset ────────

    function compareVals(a, b) {
        const av = a instanceof Date ? a.getTime() : a;
        const bv = b instanceof Date ? b.getTime() : b;
        if (typeof av === 'number' || typeof bv === 'number') {
            return av > bv ? 1 : av < bv ? -1 : 0;
        }
        const as = String(av);
        const bs = String(bv);
        return as > bs ? 1 : as < bs ? -1 : 0;
    }

    function matchesFilter(doc, filter) {
        if (!filter) return true;
        if (filter.$and) return filter.$and.every((f) => matchesFilter(doc, f));
        if (filter.$or) return filter.$or.some((f) => matchesFilter(doc, f));
        return Object.entries(filter).every(([key, cond]) => {
            const val = doc[key];
            if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
                if ('$ne' in cond) return val !== cond.$ne;
                if ('$gt' in cond) return val != null && compareVals(val, cond.$gt) > 0;
                if ('$gte' in cond) return val != null && compareVals(val, cond.$gte) >= 0;
                if ('$in' in cond) return cond.$in.map(String).includes(String(val));
            }
            return compareVals(val, cond) === 0;
        });
    }

    /** Modèle Mongo simulé : find(query) filtre/trie/pagine réellement. */
    function makePaginatedModel(docs) {
        const model = {
            updateOne: jest.fn().mockResolvedValue(),
            countDocuments: jest.fn(async (query) => docs.filter((d) => matchesFilter(d, query)).length),
            find: jest.fn((query) => {
                let max = Infinity;
                const chain = {
                    setOptions: () => chain,
                    sort: () => chain,
                    limit: (n) => { max = n; return chain; },
                    lean: async () => docs
                        .filter((d) => matchesFilter(d, query))
                        .sort((a, b) =>
                            compareVals(a.updatedAt, b.updatedAt)
                            || compareVals(a.createdAt, b.createdAt)
                            || compareVals(String(a._id), String(b._id)))
                        .slice(0, max),
                };
                return chain;
            }),
        };
        return model;
    }

    // ─── Tests ────────────────────────────────────────────────────────────────

    it('refuse le lot si l’enregistrement atomique perd la course du quota appareil', async () => {
        req.user = { _id: USER_ID, premiumPlan: 'free', deviceIds: [] };
        req.body.operations = [{
            entity: 'transaction',
            localId: '1',
            operation: 'INSERT',
            payload: { deviceId: 'DEVICE_B', amount: 1200 },
        }];
        mockUserModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

        await syncController.push(req, res, jest.fn());

        expect(sendResponse).toHaveBeenCalledWith(
            res,
            { reason: 'device_limit_reached', plan: 'free', limit: 1 },
            "Limite d'appareils atteinte pour ce plan",
            false,
            undefined,
            403
        );
        expect(mockTransactionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    describe('push — INSERT', () => {
        it('1. INSERT idempotent → met à jour le doc existant même contenu', async () => {
            const existing = makeDoc({ localId: 1, amount: 1500 });
            const incoming = { ...existing, amount: 1500, id: 1 };

            mockFindForVariants(mockTransactionModel, [existing]);
            mockTransactionModel.findOneAndUpdate.mockResolvedValue({ ...existing, amount: 1500 });

            req.body.operations = [{
                entity: 'transaction',
                localId: '1',
                operation: 'INSERT',
                payload: incoming,
            }];

            await syncController.push(req, res, jest.fn());

            expect(mockTransactionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
            const firstCall = mockTransactionModel.findOneAndUpdate.mock.calls[0][0];
            expect(firstCall).toEqual({ _id: existing._id });

            const payload = sendResponse.mock.calls[0][1];
            expect(payload.results).toHaveLength(1);
            expect(payload.results[0].status).toBe('created');
            expect(payload.results[0].localId).toBe('1');
            expect(payload.errors).toHaveLength(0);
        });

        it('2. INSERT collision cross-device → crée un doc split avec localId dérivé', async () => {
            // Appareil A : localId=1 amount=5000 (déjà stocké)
            const existingA = makeDoc({ localId: 1, amount: 5000, description: 'Taxi' });
            // Appareil B pousse localId=1 amount=1500 Ession (contenu différent)
            const incoming = { localId: 1, amount: 1500, type: 'depense', category: 'Transport', date: new Date(), description: 'Essence', id: 1 };

            mockFindForVariants(mockTransactionModel, [existingA]);
            // allocateUniqueLocalId : aucun candidat occupé (chaînable)
            mockTransactionModel.findOne.mockImplementation(() => ({
                select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
            }));
            // Le upsert crée le doc split
            const splitDoc = makeDoc({ localId: 7777, amount: 1500, aliases: ['1'], deviceId: 'DEV_B' });
            mockTransactionModel.findOneAndUpdate.mockResolvedValue(splitDoc);

            req.body.operations = [{
                entity: 'transaction',
                localId: '1',
                operation: 'INSERT',
                payload: incoming,
            }];

            await syncController.push(req, res, jest.fn());

            expect(mockTransactionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
            const upsertCall = mockTransactionModel.findOneAndUpdate.mock.calls[0];
            expect(upsertCall[1].$addToSet).toEqual({ aliases: '1' });
            expect(upsertCall[1].$set.localId).toBeGreaterThanOrEqual(1);

            const payload = sendResponse.mock.calls[0][1];
            expect(payload.results).toHaveLength(1);
            expect(payload.results[0].localId).toBe('1'); // echo original pour confirmation
            expect(payload.results[0].status).toBe('created');
        });

        it('3. INSERT nouveau document (aucun conflit) → upsert classique', async () => {
            const incoming = { localId: 3, amount: 2000, type: 'revenu', category: 'Salaire', date: new Date(), id: 3 };

            mockFindForVariants(mockTransactionModel, []);
            const newDoc = makeDoc({ localId: 3, amount: 2000 });
            mockTransactionModel.findOneAndUpdate.mockResolvedValue(newDoc);

            req.body.operations = [{
                entity: 'transaction',
                localId: '3',
                operation: 'INSERT',
                payload: incoming,
            }];

            await syncController.push(req, res, jest.fn());

            expect(mockTransactionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
            expect(mockTransactionModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
                localId: '3', userId: USER_ID, deviceId: null,
            });

            const payload = sendResponse.mock.calls[0][1];
            expect(payload.results).toHaveLength(1);
            expect(payload.results[0].serverId).toBe(newDoc._id);
        });
    });

    describe('push — UPDATE', () => {
        it('4. UPDATE trouvé par localId canonique → mis à jour', async () => {
            const existing = makeDoc({ localId: 2, amount: 3000 });
            const incoming = { ...existing, amount: 3500, id: 2 };

            mockFindForVariants(mockTransactionModel, [existing]);
            mockTransactionModel.findOne.mockResolvedValue(existing);
            mockTransactionModel.findOneAndUpdate.mockResolvedValue({ ...existing, amount: 3500 });

            req.body.operations = [{
                entity: 'transaction',
                localId: '2',
                operation: 'UPDATE',
                payload: incoming,
            }];

            await syncController.push(req, res, jest.fn());

            expect(mockTransactionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
            expect(mockTransactionModel.findOneAndUpdate.mock.calls[0][1].$set.amount).toBe(3500);
            expect(sendResponse.mock.calls[0][1].results[0].status).toBe('updated');
        });

        it('5. UPDATE trouvé via aliases (post-split) → met à jour le bon doc', async () => {
            const splitDoc = makeDoc({ localId: 8888, amount: 1500, aliases: ['1'] });
            const incoming = { ...splitDoc, amount: 1600, id: '1' };

            mockFindForVariants(mockTransactionModel, [splitDoc]);
            mockTransactionModel.findOne.mockResolvedValue(splitDoc);
            mockTransactionModel.findOneAndUpdate.mockResolvedValue({ ...splitDoc, amount: 1600 });

            req.body.operations = [{
                entity: 'transaction',
                localId: '1',
                operation: 'UPDATE',
                payload: incoming,
            }];

            await syncController.push(req, res, jest.fn());

            expect(mockTransactionModel.findOneAndUpdate.mock.calls[0][0]).toEqual({ _id: splitDoc._id });
            expect(sendResponse.mock.calls[0][1].results[0].status).toBe('updated');
        });

        // Changement de comportement assumé : un UPDATE dont le document est
        // inconnu crée désormais le document (upsert) au lieu d'échouer.
        // C'est le cas réel rencontré avec recurring_flow : le flux existait
        // côté client mais aucun INSERT n'avait jamais été poussé, donc
        // l'UPDATE ne pouvait aboutir et la donnée était perdue.
        it('6. UPDATE introuvable → crée le document (upsert)', async () => {
            mockFindForVariants(mockTransactionModel, []);
            mockTransactionModel.findOne.mockResolvedValue(null);
            const created = makeDoc({ _id: 'NEW1', localId: 999 });
            mockTransactionModel.findOneAndUpdate.mockResolvedValue(created);

            req.body.operations = [{
                entity: 'transaction',
                localId: '999',
                operation: 'UPDATE',
                payload: { localId: '999', id: 999, amount: 100 },
            }];

            await syncController.push(req, res, jest.fn());

            const body = sendResponse.mock.calls[0][1];
            expect(body.errors).toHaveLength(0);
            expect(body.results).toHaveLength(1);
            expect(body.results[0].status).toBe('created');
            // upsert: true est indispensable, sans quoi rien n'est persisté.
            expect(mockTransactionModel.findOneAndUpdate).toHaveBeenCalledWith(
                expect.anything(),
                expect.anything(),
                expect.objectContaining({ upsert: true })
            );
        });
    });

    describe('push — DELETE', () => {
        it('7. DELETE trouvé par localId canonique → soft-delete', async () => {
            const existing = makeDoc({ localId: 4 });
            mockFindForVariants(mockTransactionModel, [existing]);
            mockTransactionModel.findOne.mockResolvedValue(existing);
            mockTransactionModel.findOneAndUpdate.mockResolvedValue(existing);

            req.body.operations = [{
                entity: 'transaction',
                localId: '4',
                operation: 'DELETE',
                payload: { id: '4' },
            }];

            await syncController.push(req, res, jest.fn());

            expect(mockTransactionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
            expect(mockTransactionModel.findOneAndUpdate.mock.calls[0][1].$set.deleted).toBe(true);
            expect(sendResponse.mock.calls[0][1].results[0].status).toBe('deleted');
        });

        it('8. DELETE via aliases (après split) → soft-delete le doc split', async () => {
            const splitDoc = makeDoc({ localId: 6666, aliases: ['1'], amount: 1500 });
            mockFindForVariants(mockTransactionModel, [splitDoc]);
            mockTransactionModel.findOne.mockResolvedValue(splitDoc);
            mockTransactionModel.findOneAndUpdate.mockResolvedValue(splitDoc);

            req.body.operations = [{
                entity: 'transaction',
                localId: '1',
                operation: 'DELETE',
                payload: { id: '1' },
            }];

            await syncController.push(req, res, jest.fn());

            expect(mockTransactionModel.findOneAndUpdate.mock.calls[0][1].$set.deleted).toBe(true);
            expect(sendResponse.mock.calls[0][1].results[0].status).toBe('deleted');
        });

        it('9. DELETE introuvable → succès idempotent (aucune erreur)', async () => {
            // Un DELETE sur un document déjà absent atteint l'état voulu.
            // Le compter comme une erreur faisait tourner l'opération en
            // boucle jusqu'au dead-letter pour rien.
            mockFindForVariants(mockTransactionModel, []);
            mockTransactionModel.findOne.mockResolvedValue(null);

            req.body.operations = [{
                entity: 'transaction',
                localId: '404',
                operation: 'DELETE',
                payload: { id: '404' },
            }];

            await syncController.push(req, res, jest.fn());

            expect(sendResponse.mock.calls[0][1].errors).toHaveLength(0);
            expect(sendResponse.mock.calls[0][1].results[0].status).toBe('already_absent');
            // Aucune écriture inutile sur un document inexistant.
            expect(mockTransactionModel.findOneAndUpdate).not.toHaveBeenCalled();
        });
    });

    describe('push — invoice number uniqueness', () => {
        it('10. INSERT invoice collision → numéro renommé pour éviter le conflit', async () => {
            const existingInvoice = makeInvoice({ localId: 5, invoiceNumber: 'FAC-001', amount: 10000 });
            const incoming = { ...existingInvoice, amount: 10000, id: 5 };

            // Même contenu → update; nextFreeInvoiceNumber constate que
            // FAC-001 est pris par une AUTRE facture → renomme en FAC-001-2.
            mockFindForVariants(mockInvoiceModel, [existingInvoice]);
            mockInvoiceModel.findOneAndUpdate.mockResolvedValue(existingInvoice);
            // findOne chaînable : FAC-001 est pris par une AUTRE facture en DB
            mockInvoiceModel.findOne.mockImplementation((filter) => ({
                select: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue(filter.invoiceNumber === 'FAC-001' ? { _id: 'OTHER_INVOICE' } : null),
                }),
            }));
            mockInvoiceModel.updateOne.mockResolvedValue();

            req.body.operations = [{
                entity: 'invoice',
                localId: '5',
                operation: 'INSERT',
                payload: incoming,
            }];

            req.getModel.mockImplementation((name) => {
                if (name === 'User') return mockUserModel;
                if (name === 'TrividaInvoice') return mockInvoiceModel;
                return mockTransactionModel;
            });

            await syncController.push(req, res, jest.fn());

            expect(mockInvoiceModel.updateOne).toHaveBeenCalled();
            const updateArgs = mockInvoiceModel.updateOne.mock.calls[0][1].$set;
            expect(updateArgs.invoiceNumber).toBe('FAC-001-2');

            const payload = sendResponse.mock.calls[0][1];
            expect(payload.results).toHaveLength(1);
            expect(payload.results[0].status).toBe('created');
        });
    });

    describe('pull', () => {
        it('11. Retourne un localId fallback pour les docs sans localId', async () => {
            const docWithoutLocalId = makeDoc({ localId: undefined, amount: 100 });

            mockFindForPull(mockTransactionModel, [docWithoutLocalId]);
            mockFindForPull(mockInvoiceModel, []);
            mockPullGetModel();

            req.query = {};  // pull complet

            await syncController.pull(req, res, jest.fn());

            const payload = sendResponse.mock.calls[0][1];
            const txChanges = payload.changes.filter(c => c.entity === 'transaction');
            expect(txChanges).toHaveLength(1);
            expect(typeof txChanges[0].data.localId).toBe('number');
            expect(txChanges[0].data.localId).toBeGreaterThan(0);
        });

        it('12. Invoice deduplication: deux factures même numéro → renommage dans la réponse', async () => {
            const inv1 = makeInvoice({ _id: 'I1', localId: 10, invoiceNumber: 'FAC-100' });
            const inv2 = makeInvoice({ _id: 'I2', localId: 11, invoiceNumber: 'FAC-100' });

            mockFindForPull(mockInvoiceModel, [inv1, inv2]);
            mockFindForPull(mockTransactionModel, []);
            // nextFreeInvoiceNumber : FAC-100 pris par I1 (real DB) → renomme
            mockInvoiceModel.findOne.mockImplementation((filter) => ({
                select: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue(filter.invoiceNumber === 'FAC-100' ? { _id: 'I1' } : null),
                }),
            }));
            mockInvoiceModel.updateOne.mockResolvedValue();
            mockPullGetModel();

            req.query = {};

            await syncController.pull(req, res, jest.fn());

            const payload = sendResponse.mock.calls[0][1];
            const invoiceChanges = payload.changes.filter(c => c.entity === 'invoice');
            expect(invoiceChanges).toHaveLength(2);
            const numbers = invoiceChanges.map(c => c.data.invoiceNumber);
            expect(numbers[0]).toBe('FAC-100');
            expect(numbers[1]).toBe('FAC-100-2');
            expect(new Set(numbers).size).toBe(2); // 2 uniques
        });

        it('12b. Pagination keyset : toutes les transactions sont récupérées page par page, sans doublon', async () => {
            const base = new Date('2026-09-01T10:00:00.000Z').getTime();
            const docs = Array.from({ length: 5 }, (_, i) => makeDoc({
                _id: `DOC_${i + 1}`,
                localId: i + 1,
                updatedAt: new Date(base + i * 1000),
                createdAt: new Date(base + i * 1000),
            }));
            mockTransactionModel = makePaginatedModel(docs);
            mockFindForPull(mockInvoiceModel, []);
            mockPullGetModel();

            const collected = [];
            let cursor = null;
            let pages = 0;
            let lastMeta = null;

            do {
                pages++;
                req.query = { limit: '2', ...(cursor ? { cursor } : {}) };
                res = makeResponse();
                await syncController.pull(req, res, jest.fn());
                const payload = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
                lastMeta = payload.meta;
                collected.push(...payload.changes.filter((c) => c.entity === 'transaction').map((c) => c.data.localId));
                cursor = payload.meta.nextCursor;
                if (pages === 1) {
                    expect(payload.changes).toHaveLength(2);
                    expect(payload.meta.hasMore).toBe(true);
                    expect(typeof payload.meta.nextCursor).toBe('string');
                    expect(payload.meta.entities.transaction).toMatchObject({ total: 5, returned: 2, hasMore: true });
                }
                expect(pages).toBeLessThan(10);
            } while (lastMeta.hasMore && cursor);

            expect(pages).toBe(3);
            expect(collected).toEqual([1, 2, 3, 4, 5]);
            expect(new Set(collected).size).toBe(5);
            expect(lastMeta.hasMore).toBe(false);
            // La dernière page renvoie quand même la position atteinte : le client
            // la stocke comme curseur de reprise pour ses pulls incrémentaux.
            expect(typeof lastMeta.nextCursor).toBe('string');
            expect(lastMeta.errors).toEqual([]);

            // Re-pull avec le curseur final sans nouveauté → aucune modification.
            req.query = { limit: '2', cursor: lastMeta.nextCursor };
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());
            const repull = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
            expect(repull.changes).toHaveLength(0);
            expect(repull.meta.hasMore).toBe(false);
        });

        it('12g. Curseur keyset : les tombstones (DELETE) survenus après le curseur sont propagés', async () => {
            const base = new Date('2026-09-01T10:00:00.000Z').getTime();
            const docs = [
                makeDoc({ _id: 'DOC_1', localId: 1, updatedAt: new Date(base), createdAt: new Date(base) }),
                makeDoc({ _id: 'DOC_2', localId: 2, updatedAt: new Date(base + 1000), createdAt: new Date(base + 1000) }),
                makeDoc({
                    _id: 'DOC_3', localId: 3, deleted: true,
                    updatedAt: new Date(base + 5000), createdAt: new Date(base + 2000),
                    deletedAt: new Date(base + 5000),
                }),
            ];
            mockTransactionModel = makePaginatedModel(docs);
            mockFindForPull(mockInvoiceModel, []);
            mockPullGetModel();

            // 1er pull complet : les docs supprimés ne sont pas envoyés.
            req.query = { limit: '2' };
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());
            const page1 = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
            expect(page1.changes.map((c) => c.data.localId)).toEqual([1, 2]);
            expect(typeof page1.meta.nextCursor).toBe('string');

            // 2e pull avec le curseur : la suppression postérieure est propagée.
            req.query = { limit: '2', cursor: page1.meta.nextCursor };
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());
            const page2 = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
            const txChanges = page2.changes.filter((c) => c.entity === 'transaction');
            expect(txChanges).toHaveLength(1);
            expect(txChanges[0].operation).toBe('DELETE');
            expect(txChanges[0].data.localId).toBe(3);
        });

        it('12c. Pagination keyset : la 2e page applique un filtre strictement postérieur à la clé', async () => {
            const base = new Date('2026-09-01T10:00:00.000Z').getTime();
            // Même updatedAt pour les 3 docs : départage par createdAt puis _id.
            const docs = [
                makeDoc({ _id: 'DOC_B', localId: 2, updatedAt: new Date(base), createdAt: new Date(base) }),
                makeDoc({ _id: 'DOC_A', localId: 1, updatedAt: new Date(base), createdAt: new Date(base) }),
                makeDoc({ _id: 'DOC_C', localId: 3, updatedAt: new Date(base), createdAt: new Date(base + 1000) }),
            ];
            mockTransactionModel = makePaginatedModel(docs);
            mockFindForPull(mockInvoiceModel, []);
            mockPullGetModel();

            req.query = { limit: '2' };
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());
            const page1 = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
            expect(page1.changes.map((c) => c.data.localId)).toEqual([1, 2]);
            expect(page1.meta.hasMore).toBe(true);

            req.query = { limit: '2', cursor: page1.meta.nextCursor };
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());
            const page2 = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
            expect(page2.changes.map((c) => c.data.localId)).toEqual([3]);
            expect(page2.meta.hasMore).toBe(false);

            // La requête de la 2e page combine le filtre tenant et le keyset.
            const secondQuery = mockTransactionModel.find.mock.calls[1][0];
            expect(secondQuery.$and).toHaveLength(2);
        });

        it('12d. Curseur numérique historique : traité comme `since` (compatibilité)', async () => {
            const docs = [
                makeDoc({
                    _id: 'DOC_1', localId: 1,
                    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
                    createdAt: new Date('2026-01-01T00:00:00.000Z'),
                }),
                makeDoc({
                    _id: 'DOC_2', localId: 2,
                    updatedAt: new Date('2026-02-01T00:00:00.000Z'),
                    createdAt: new Date('2026-02-01T00:00:00.000Z'),
                }),
            ];
            mockTransactionModel = makePaginatedModel(docs);
            mockFindForPull(mockInvoiceModel, []);
            mockPullGetModel();

            req.query = { cursor: String(new Date('2026-01-15T00:00:00.000Z').getTime()) };
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());

            const payload = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
            expect(payload.changes.map((c) => c.data.localId)).toEqual([2]);
            expect(payload.meta.hasMore).toBe(false);
        });

        it('12e. Erreur sur une entité : signalée dans meta.errors pour ne pas avancer le curseur', async () => {
            mockTransactionModel.find.mockImplementation(() => { throw new Error('DB down'); });
            mockFindForPull(mockInvoiceModel, []);
            mockPullGetModel();

            req.query = {};
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());

            const payload = sendResponse.mock.calls[sendResponse.mock.calls.length - 1][1];
            expect(payload.meta.errors).toContain('transaction');
        });

        it('12f. Curseur opaque invalide : erreur 400 explicite', async () => {
            req.query = { cursor: 'not-a-valid-cursor' };
            res = makeResponse();
            await syncController.pull(req, res, jest.fn());

            expect(sendResponse).toHaveBeenLastCalledWith(
                res, null, 'Curseur de synchronisation invalide', false, undefined, 400,
            );
        });
    });

    describe('stats', () => {
        it('13. Retourne les comptes et lastSyncAt', async () => {
            mockTransactionModel.countDocuments.mockResolvedValue(42);
            mockInvoiceModel.countDocuments.mockResolvedValue(7);

            req.getModel.mockImplementation((name) => {
                if (name === 'User') return mockUserModel;
                if (name === 'TrividaTransaction') return mockTransactionModel;
                if (name === 'TrividaInvoice') return mockInvoiceModel;
                return mockTransactionModel;
            });

            req.user.lastSyncAt = new Date('2026-09-01');
            await syncController.stats(req, res, jest.fn());

            const payload = sendResponse.mock.calls[0][1];
            expect(payload.lastSync).toBeInstanceOf(Date);
            expect(payload.transaction).toBe(42);
            expect(payload.invoice).toBe(7);
        });
    });

    describe('push — erreurs', () => {
        it('14. Opération sur entité inconnue → erreur dans errors[]', async () => {
            req.body.operations = [{
                entity: 'unknown_entity',
                localId: '1',
                operation: 'INSERT',
                payload: { id: 1 },
            }];

            await syncController.push(req, res, jest.fn());

            expect(sendResponse.mock.calls[0][1].errors).toHaveLength(1);
            expect(sendResponse.mock.calls[0][1].errors[0].error).toMatch(/supportée/);
            expect(sendResponse.mock.calls[0][1].results).toHaveLength(0);
        });
    });
});
