#!/usr/bin/env node
/**
 * Rapport d'activation et de rétention Trivida — données RÉELLES uniquement.
 *
 * Ce script lit les événements analytics réellement stockés et affiche le
 * funnel d'activation, la rétention et les compteurs d'usage. Il n'invente
 * aucune valeur : sans base accessible, il s'arrête avec une erreur explicite
 * plutôt que d'afficher des chiffres fictifs.
 *
 * Usage :
 *   MONGO_URI="mongodb+srv://..." npm run report:analytics
 *   MONGO_URI="..." npm run report:analytics -- --days=30
 *
 * Lecture seule : aucune écriture, aucune suppression.
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'production';

const mongoose = require('mongoose');
const config = require('../../config/database');
const getModel = require('../../dry/core/factories/modelFactory');
const AnalyticsEventSchema = require('../../dryApp/Trivida/features/analytics/model/analyticsEvent.schema');

function argValue(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

const FUNNEL = [
  ['app_open', 'Ouverture de l\'app'],
  ['onboarding_completed', 'Onboarding terminé'],
  ['register_completed', 'Inscription réussie'],
  ['first_transaction', 'Première transaction'],
  ['first_saving_goal', 'Premier objectif d\'épargne'],
  ['day_return', 'Retour J+1'],
  ['week_return', 'Retour J+7'],
];

async function main() {
  const days = Math.min(365, Math.max(1, parseInt(argValue('days', '30'), 10) || 30));
  const uri = process.env.MONGO_URI || config.MONGO_URI;
  if (!uri) {
    console.error('❌ MONGO_URI est requis. Aucune donnée ne sera inventée.');
    process.exitCode = 1;
    return;
  }

  await mongoose.connect(uri);
  const Event = getModel('Trivida', 'TrividaAnalyticsEvent', AnalyticsEventSchema);
  const User = getModel('Trivida', 'User');
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const totalUsers = await User.countDocuments({});
  const newUsers = await User.countDocuments({ createdAt: { $gte: since } });

  console.log(`\n📊 Trivida — activation et rétention (${days} derniers jours)`);
  console.log(`   Comptes au total : ${totalUsers}`);
  console.log(`   Nouveaux comptes : ${newUsers}\n`);

  console.log('Funnel (utilisateurs uniques ayant émis l\'événement)');
  let previous = null;
  for (const [event, label] of FUNNEL) {
    const users = (await Event.distinct('userId', { event, date: { $gte: since } })).length;
    const conversion = previous && previous > 0 ? `${Math.round((users / previous) * 100)} %` : '—';
    console.log(`   ${label.padEnd(30)} ${String(users).padStart(6)}   conversion ${conversion}`);
    previous = users;
  }

  console.log('\nEngagement');
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [dau, wau, mau] = await Promise.all([
    Event.distinct('userId', { date: { $gte: startOfDay } }).then((ids) => ids.length),
    Event.distinct('userId', { date: { $gte: new Date(startOfDay - 6 * 86400000) } }).then((ids) => ids.length),
    Event.distinct('userId', { date: { $gte: new Date(startOfDay - 29 * 86400000) } }).then((ids) => ids.length),
  ]);
  console.log(`   DAU ${dau} · WAU ${wau} · MAU ${mau}`);

  console.log('\nRétention par cohorte (app_open)');
  for (const offset of [1, 3, 7, 30]) {
    const eligible = await Event.distinct('userId', {
      event: 'app_open',
      date: { $gte: since, $lt: new Date(Date.now() - offset * 86400000) },
    });
    if (eligible.length === 0) {
      console.log(`   D${offset} : aucune cohorte éligible`);
      continue;
    }
    const returned = await Event.distinct('userId', {
      userId: { $in: eligible },
      event: 'app_open',
      date: { $gte: new Date(Date.now() - offset * 86400000) },
    });
    console.log(
      `   D${offset} : ${returned.length}/${eligible.length} (${Math.round((returned.length / eligible.length) * 100)} %)`
    );
  }

  console.log('\nConservation des événements');
  const oldest = await Event.findOne({}).sort({ date: 1 }).select('date').lean();
  console.log(
    oldest
      ? `   Plus ancien événement : ${new Date(oldest.date).toISOString()} — définir une purge au-delà de 12 mois.`
      : '   Aucun événement stocké.'
  );

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error('❌ Rapport analytics impossible :', error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
