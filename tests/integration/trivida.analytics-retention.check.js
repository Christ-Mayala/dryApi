#!/usr/bin/env node
/**
 * Vérification — conservation des événements analytics (12 mois).
 *
 * Exécution réelle contre un MongoDB en mémoire, sans toucher à une base de
 * production. Chaque assertion porte sur des documents réellement écrits puis
 * purgés.
 *
 * Usage : npm run test:retention
 */
const assert = require('assert');
const mongoose = require('mongoose');
const { startMongoMemoryServer } = require('../_helpers/mongoMemory');
const AnalyticsEventSchema = require('../../dryApp/Trivida/features/analytics/model/analyticsEvent.schema');
const { purgeOldAnalyticsEvents, RETENTION_DAYS } = require('../../dryApp/Trivida/features/analytics/utils/retention');

let passed = 0;
const failures = [];
const DAY = 86400000;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  ✗ ${name}`);
    console.log(`      ${error.message}`);
  }
}

async function main() {
  console.log('\n🧹 Analytics — conservation des événements\n');

  const mongod = await startMongoMemoryServer();
  await mongoose.connect(mongod.getUri());
  const Event = mongoose.model('RetentionCheckEvent', AnalyticsEventSchema);
  const userId = new mongoose.Types.ObjectId();
  const now = new Date('2026-12-05T12:00:00.000Z');

  const seed = (daysAgo, event = 'app_open') =>
    Event.create({
      userId,
      event,
      date: new Date(now.getTime() - daysAgo * DAY),
      props: { platform: 'android' },
    });

  await Event.deleteMany({});

  await test('la période de conservation par défaut est de 365 jours', () => {
    assert.strictEqual(RETENTION_DAYS, 365);
  });

  await test('seuls les événements de plus de 12 mois sont supprimés', async () => {
    await Event.deleteMany({});
    await seed(400);
    await seed(366);
    await seed(364);
    await seed(1);

    const result = await purgeOldAnalyticsEvents({ Model: Event, now });
    assert.strictEqual(result.deleted, 2, `supprimés : ${result.deleted}`);
    assert.strictEqual(await Event.countDocuments({}), 2, 'des événements récents ont été supprimés');
  });

  await test('un événement exactement à la limite est conservé', async () => {
    await Event.deleteMany({});
    await seed(365);
    const result = await purgeOldAnalyticsEvents({ Model: Event, now });
    assert.strictEqual(result.deleted, 0);
    assert.strictEqual(await Event.countDocuments({}), 1);
  });

  await test('la purge fonctionne par lots sans en oublier', async () => {
    await Event.deleteMany({});
    for (let i = 0; i < 7; i += 1) await seed(500 + i);
    const result = await purgeOldAnalyticsEvents({ Model: Event, now, batchSize: 2 });
    assert.strictEqual(result.deleted, 7, `supprimés : ${result.deleted}`);
    assert.ok(result.batches >= 4, `lots : ${result.batches}`);
    assert.strictEqual(await Event.countDocuments({}), 0);
  });

  await test('la purge est idempotente', async () => {
    await Event.deleteMany({});
    await seed(800);
    const first = await purgeOldAnalyticsEvents({ Model: Event, now });
    const second = await purgeOldAnalyticsEvents({ Model: Event, now });
    assert.strictEqual(first.deleted, 1);
    assert.strictEqual(second.deleted, 0);
  });

  await test('la purge ne touche aucune donnée d’un autre type', async () => {
    await Event.deleteMany({});
    await seed(500, 'transaction_created');
    await seed(500, 'app_open');
    const result = await purgeOldAnalyticsEvents({ Model: Event, now });
    assert.strictEqual(result.deleted, 2, 'la purge doit être globale par date, pas par type');
  });

  await test('un modèle invalide ou une durée invalide est refusé', async () => {
    await assert.rejects(() => purgeOldAnalyticsEvents({ Model: null }), /modèle Mongoose/);
    await assert.rejects(
      () => purgeOldAnalyticsEvents({ Model: Event, retentionDays: 0 }),
      /nombre positif/
    );
  });

  await Event.deleteMany({});
  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${passed}/${passed + failures.length} vérifications réussies\n`);
  if (failures.length) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error('❌ Suite interrompue :', error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
