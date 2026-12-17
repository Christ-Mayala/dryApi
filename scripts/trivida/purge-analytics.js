#!/usr/bin/env node
/**
 * Purge des événements analytics au-delà de la période de conservation.
 *
 * Usage :
 *   MONGO_URI="mongodb+srv://..." npm run analytics:purge
 *   MONGO_URI="..." npm run analytics:purge -- --days=365 --dry-run
 *
 * À planifier une fois par mois (cron / tâche planifiée). `--dry-run` compte
 * les documents concernés sans rien supprimer.
 *
 * La suppression d'un compte purge déjà ses événements immédiatement ; ce
 * script ne traite que l'ancienneté globale.
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'production';

const mongoose = require('mongoose');
const config = require('../../config/database');
const getModel = require('../../dry/core/factories/modelFactory');
const AnalyticsEventSchema = require('../../dryApp/Trivida/features/analytics/model/analyticsEvent.schema');
const { purgeOldAnalyticsEvents, RETENTION_DAYS } = require('../../dryApp/Trivida/features/analytics/utils/retention');

function argValue(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const days = Math.max(1, parseInt(argValue('days', String(RETENTION_DAYS)), 10) || RETENTION_DAYS);
  const uri = process.env.MONGO_URI || config.MONGO_URI;

  if (!uri) {
    console.error('❌ MONGO_URI est requis. Aucune purge ne sera exécutée.');
    process.exitCode = 1;
    return;
  }

  await mongoose.connect(uri);
  const Event = getModel('Trivida', 'TrividaAnalyticsEvent', AnalyticsEventSchema);
  const cutoff = new Date(Date.now() - days * 86400000);

  if (dryRun) {
    const count = await Event.countDocuments({ date: { $lt: cutoff } });
    console.log(`\n🔎 Simulation : ${count} événement(s) antérieur(s) au ${cutoff.toISOString()} seraient supprimés.`);
  } else {
    const result = await purgeOldAnalyticsEvents({ Model: Event, retentionDays: days });
    console.log(`\n🧹 Purge terminée : ${result.deleted} événement(s) supprimé(s) en ${result.batches} lot(s).`);
    console.log(`   Date limite : ${result.cutoff.toISOString()} (conservation ${result.retentionDays} jours).`);
  }

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error('❌ Purge analytics impossible :', error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
