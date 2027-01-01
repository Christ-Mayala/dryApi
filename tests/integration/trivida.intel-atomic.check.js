'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { resolveSystemBinary } = require('../_helpers/mongoMemory');
const { atomicPush } = require('../../dryApp/Trivida/features/sync/controller/intelAtomic');

const userId = 'intel-atomic-integration-test';
let replSet;
let connection;
let Transaction;
let SavingsGoal;
let Debt;
let passed = 0;

function model(entity) {
  return { transaction: Transaction, savings_goal: SavingsGoal, debt: Debt }[entity];
}

function makeOperations(currentAmount = 1000) {
  const date = Date.now();
  return [
    {
      entity: 'transaction', localId: '12', operation: 'INSERT',
      payload: {
        amount: 1000, type: 'depense', category: 'Épargne', description: 'Versement objectif',
        date, moduleType: 'savings', linkedId: '7', deviceId: 'replica-test-device',
      },
    },
    {
      entity: 'savings_goal', localId: '7', operation: 'UPDATE',
      payload: { name: 'Voyage', currentAmount },
    },
  ];
}

async function reset() {
  await Promise.all([Transaction.deleteMany({}), SavingsGoal.deleteMany({})]);
  await SavingsGoal.create({ userId, localId: 7, name: 'Voyage', currentAmount: 0, status: 'active' });
}

async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function main() {
  const cache = path.join(os.homedir(), '.cache', 'mongodb-binaries');
  const cachedName = fs.existsSync(cache)
    ? fs.readdirSync(cache).find((name) => name.startsWith('mongod-') && name.endsWith('.exe'))
    : null;
  const systemBinary = resolveSystemBinary() || (cachedName ? path.join(cache, cachedName) : undefined);
  replSet = await MongoMemoryReplSet.create({
    ...(systemBinary ? { binary: { systemBinary } } : {}),
    replSet: { count: 1 },
  });
  connection = await mongoose.createConnection(replSet.getUri()).asPromise();
  const makeModel = (name, fields) => connection.model(
    name,
    new mongoose.Schema({ userId: String, localId: Number, ...fields }, { strict: false })
  );
  Transaction = makeModel('AtomicCheckTransaction', { amount: Number, deleted: Boolean });
  SavingsGoal = makeModel('AtomicCheckSavingsGoal', { name: String, currentAmount: Number, status: String });
  Debt = makeModel('AtomicCheckDebt', { amount: Number, status: String });

  console.log('\nA131 — atomicité Intel sur MongoDB replica set éphémère');
  await check('lot complet et rejeu idempotent gardent une seule écriture', async () => {
    await reset();
    const operations = makeOperations();
    const first = await atomicPush({ operations, batchId: 'replica_batch_1', userId, model });
    const replay = await atomicPush({ operations, batchId: 'replica_batch_1', userId, model });
    assert.deepEqual(replay, first);
    assert.equal(await Transaction.countDocuments({ userId }), 1);
    assert.equal((await SavingsGoal.findOne({ userId, localId: 7 })).currentAmount, 1000);
    assert.equal(await connection.db.collection('trivida_intel_receipts').countDocuments({ _id: `${userId}:replica_batch_1` }), 1);
  });

  await check('échec après création transactionnelle annule transaction, objectif et reçu', async () => {
    await reset();
    await assert.rejects(
      atomicPush({ operations: makeOperations(1200), batchId: 'replica_batch_rollback', userId, model }),
      /Lot Intel incomplet, invalide ou en conflit/
    );
    assert.equal(await Transaction.countDocuments({ userId }), 0);
    assert.equal((await SavingsGoal.findOne({ userId, localId: 7 })).currentAmount, 0);
    assert.equal(await connection.db.collection('trivida_intel_receipts').countDocuments({ _id: `${userId}:replica_batch_rollback` }), 0);
  });

  await check('batchId réutilisé avec un autre contenu est refusé sans seconde écriture', async () => {
    await reset();
    await atomicPush({ operations: makeOperations(), batchId: 'replica_batch_conflict', userId, model });
    const changed = makeOperations();
    changed[0].payload.amount = 1100;
    await assert.rejects(
      atomicPush({ operations: changed, batchId: 'replica_batch_conflict', userId, model }),
      /Lot Intel incomplet, invalide ou en conflit/
    );
    assert.equal(await Transaction.countDocuments({ userId }), 1);
  });

  console.log(`\n${passed}/3 contrôles réussis`);
}

main()
  .catch((error) => {
    console.error('Échec A131 :', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (connection) await connection.close();
    if (replSet) await replSet.stop();
  });
