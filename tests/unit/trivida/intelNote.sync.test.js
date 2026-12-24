/**
 * Règle de conflit serveur pour deux appareils qui modifient la même note
 * hors ligne : l'horodatage client le plus récent gagne ; à égalité, le
 * deviceId le plus grand gagne. Le perdant reçoit la version gagnante.
 */
jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../../dry/utils/http/response');

const sendResponse = require('../../../dry/utils/http/response');
const syncController = require('../../../dryApp/Trivida/features/sync/controller/sync.controller');

const USER = 'USER_NOTE';

function chain(value) {
  return {
    lean: async () => value,
    select: () => chain(value),
  };
}

function setup(existing) {
  const noteModel = {
    find: jest.fn(() => ({ lean: async () => [existing] })),
    findOne: jest.fn(async () => existing),
    findOneAndUpdate: jest.fn(async (_filter, update) => ({ ...existing, ...(update.$set || {}) })),
    updateOne: jest.fn().mockResolvedValue(),
    countDocuments: jest.fn().mockResolvedValue(0),
  };
  const userModel = {
    findByIdAndUpdate: jest.fn().mockResolvedValue({ _id: USER }),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const workspaceModel = {
    find: jest.fn(() => ({ lean: async () => [] })),
  };
  const req = {
    body: { operations: [] },
    query: {},
    user: { _id: USER, lastSyncAt: null },
    getModel: jest.fn((name) => {
      if (name === 'User') return userModel;
      if (name === 'TrividaWorkspace') return workspaceModel;
      if (name === 'TrividaIntelNote') return noteModel;
      return noteModel;
    }),
  };
  const res = { locals: {} };
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  let captured = null;
  sendResponse.mockImplementation((_res, data) => { captured = data; _res.json(data); return _res; });
  return { req, res, noteModel, getPayload: () => captured };
}

const makeExisting = (overrides = {}) => ({
  _id: 'NOTE_SERVER',
  userId: USER,
  localId: 5,
  kind: 'reminder',
  title: 'Titre serveur récent',
  content: 'Contenu serveur',
  remindAt: new Date('2027-02-01T08:00:00.000Z'),
  status: 'active',
  deviceId: 'device-A',
  clientUpdatedAt: 2000,
  createdAt: new Date('2027-01-01T00:00:00.000Z'),
  updatedAt: new Date('2027-01-02T00:00:00.000Z'),
  ...overrides,
});

const pushUpdate = async (setupResult, payload) => {
  setupResult.req.body.operations = [{
    entity: 'intel_note',
    localId: '5',
    operation: 'UPDATE',
    payload: { localId: 5, kind: 'reminder', content: '', status: 'active', ...payload },
  }];
  await syncController.push(setupResult.req, setupResult.res);
  return setupResult.getPayload();
};

describe('Conflit intel_note — deux appareils hors ligne', () => {
  it('garde la version serveur plus récente et renvoie la version gagnante', async () => {
    const existing = makeExisting();
    const s = setup(existing);
    const payload = await pushUpdate(s, {
      title: 'Titre appareil B plus ancien',
      clientUpdatedAt: 1000,
      deviceId: 'device-B',
    });

    expect(s.noteModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(payload.errors).toHaveLength(0);
    expect(payload.results).toHaveLength(1);
    expect(payload.results[0].status).toBe('conflict_server_wins');
    expect(payload.results[0].serverData.title).toBe('Titre serveur récent');
    expect(payload.results[0].serverData.content).toBe('Contenu serveur');
    expect(payload.results[0].serverData.remindAt).toEqual(existing.remindAt);
    expect(payload.results[0].serverData.deviceId).toBeUndefined();
  });

  it('accepte la version locale plus récente', async () => {
    const existing = makeExisting({ clientUpdatedAt: 1000 });
    const s = setup(existing);
    const payload = await pushUpdate(s, {
      title: 'Titre appareil B plus récent',
      clientUpdatedAt: 3000,
      deviceId: 'device-B',
    });

    expect(s.noteModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const updateArg = s.noteModel.findOneAndUpdate.mock.calls[0][1];
    expect(updateArg.$set.title).toBe('Titre appareil B plus récent');
    expect(updateArg.$set.clientUpdatedAt).toBe(3000);
    expect(payload.results[0].status).toBe('updated');
    expect(payload.results[0].serverData).toBeUndefined();
  });

  it('à horodatage égal, le deviceId le plus grand gagne (déterministe)', async () => {
    const existing = makeExisting({ clientUpdatedAt: 5000, deviceId: 'device-B' });

    const loser = setup(existing);
    const loserPayload = await pushUpdate(loser, {
      title: 'Appareil A',
      clientUpdatedAt: 5000,
      deviceId: 'device-A',
    });
    expect(loser.noteModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(loserPayload.results[0].status).toBe('conflict_server_wins');
    expect(loserPayload.results[0].serverData.title).toBe('Titre serveur récent');

    const winner = setup(existing);
    const winnerPayload = await pushUpdate(winner, {
      title: 'Appareil C',
      clientUpdatedAt: 5000,
      deviceId: 'device-C',
    });
    expect(winner.noteModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(winnerPayload.results[0].status).toBe('updated');
  });

  it('sans horodatage client (ancienne version), le comportement reste compatible', async () => {
    const existing = makeExisting({ clientUpdatedAt: null });
    const s = setup(existing);
    const payload = await pushUpdate(s, {
      title: 'Ancien client',
      deviceId: 'device-B',
    });

    expect(s.noteModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(payload.results[0].status).toBe('updated');
  });
});
