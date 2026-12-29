/**
 * Test live du pull /sync/pull paginé sur le dryApi local (5000).
 *
 * Vérifie sur le VRAI serveur (nouveau code chargé après redémarrage) :
 *   1. le contrat meta (hasMore, nextCursor, errors) dès la page 1 ;
 *   2. la boucle de pagination récupère TOUS les documents (> 200, au-delà
 *      de l'ancien plafond qui tronquait à 200) ;
 *   3. les tombstones (deleted:true) sont renvoyés après le curseur ;
 *   4. un curseur illisible → 400 ;
 *   5. le total serveur == documents réellement reçus (rien ne manque).
 *
 * Usage : node tmp/test-pull-live.js
 */
require('dotenv').config();
const { MongoClient, ObjectId } = require('mongodb');

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:5000/api/v1/trivida';
const EMAIL = `live.pull.test.${Date.now()}@example.com`;
const PASSWORD = 'TestPull1234!';
const SEED_COUNT = 450; // > 200 pour forcer ≥ 3 pages à limit=200
const PAGE_LIMIT = 200;

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  PASS | ${name}`);
  else { failures++; console.log(`  FAIL | ${name}${detail ? ` — ${detail}` : ''}`); }
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* corps non JSON */ }
  return { status: res.status, json };
}

(async () => {
  const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const db = client.db('TrividaDB');
  const email = EMAIL;

  try {
    // ── 1. Compte de test ────────────────────────────────────────────────
    console.log('\n━ 1. COMPTE DE TEST ━');
    const reg = await api('/auth/register', {
      method: 'POST',
      body: { email, password: PASSWORD, name: 'Live Pull Test' },
    });
    check('inscription', reg.status < 300 && reg.json?.success, `status=${reg.status} msg=${reg.json?.message}`);
    const userId = reg.json?.data?.user?._id || reg.json?.data?.user?.id;
    check('userId récupéré', !!userId, JSON.stringify(reg.json?.data?.user || {}).slice(0, 200));

    const login = await api('/auth/login', { method: 'POST', body: { email, password: PASSWORD } });
    const token = login.json?.data?.token;
    check('login', login.status === 200 && !!token, `status=${login.status}`);
    if (!token) throw new Error('pas de token — arrêt');

    // ── 2. Seed : SEED_COUNT transactions + 1 tombstone ─────────────────
    console.log('\n━ 2. SEED (450 transactions + 1 tombstone) ━');
    const now = new Date();
    const docs = [];
    for (let i = 0; i < SEED_COUNT; i++) {
      const t = new Date(now.getTime() - (SEED_COUNT - i) * 60000); // 1 min d'écart, croissant
      docs.push({
        userId: new ObjectId(userId),
        localId: 10000 + i,
        type: i % 2 === 0 ? 'revenu' : 'depense',
        category: 'Salaire',
        amount: i % 2 === 0 ? 1000 : -500,
        date: t,
        description: `live tx ${i}`,
        createdAt: t,
        updatedAt: t,
      });
    }
    // Tombstone : une vraie suppression a un updatedAt RÉCENT (la ligne est
    // modifiée au moment du DELETE) → elle arrive en DERNIERE position et
    // doit être propagée à tous les appareils via le pull avec curseur.
    const tombTime = new Date(now.getTime() + 60000);
    docs.push({
      userId: new ObjectId(userId),
      localId: 99999,
      type: 'depense',
      category: 'Divers',
      amount: -1,
      date: tombTime,
      description: 'tombstone live',
      createdAt: tombTime,
      updatedAt: tombTime,
      deleted: true,
    });
    await db.collection('trividatransactions').insertMany(docs);
    const realCount = await db.collection('trividatransactions').countDocuments({ userId: new ObjectId(userId) });
    check('seed en base', realCount === SEED_COUNT + 1, `count=${realCount}`);

    // ── 3. Pull paginé complet (boucle client, même contrat que le web) ──
    console.log('\n━ 3. PULL PAGINÉ COMPLET (limit=200) ━');
    let cursor = null;
    let received = 0;
    let tombstones = 0;
    let pages = 0;
    let lastMeta = null;
    let finalCursor = null;
    const seenIds = new Set();
    let loop = false;

    for (;;) {
      if (pages >= 50) { loop = true; break; }
      const qs = `?limit=${PAGE_LIMIT}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const r = await api(`/sync/pull${qs}`, { token });
      pages++;
      if (r.status !== 200 || !r.json?.success) {
        check(`page ${pages} OK`, false, `status=${r.status} msg=${r.json?.message}`);
        break;
      }
      const data = r.json.data;
      const meta = data.meta || {};
      lastMeta = meta;
      for (const ch of data.changes || []) {
        received++;
        const id = ch.data?.localId ?? ch.data?.id;
        if (seenIds.has(String(id))) loop = true;
        seenIds.add(String(id));
        if (ch.data?.deleted) tombstones++;
      }
      // Point de reprise : nextCursor est renvoyé MÊME sur la dernière page.
      if (meta.nextCursor) finalCursor = meta.nextCursor;
      if (meta.hasMore) {
        if (!meta.nextCursor) { check('hasMore ⇒ nextCursor présent', false); break; }
        if (meta.nextCursor === cursor) { loop = true; break; }
        cursor = meta.nextCursor;
      } else break;
    }

    check('pas de boucle de curseur', !loop);
    check('au moins 3 pages (450 docs / 200)', pages >= 3, `pages=${pages}`);
    check('meta présent sur la page 1', !!lastMeta && 'hasMore' in lastMeta, JSON.stringify(lastMeta).slice(0, 200));
    check('meta.errors vide', Array.isArray(lastMeta?.errors) && lastMeta.errors.length === 0,
      JSON.stringify(lastMeta?.errors));
    check('reçu = SEED_COUNT + tombstone', received === SEED_COUNT + 1, `reçu=${received}`);
    check('tombstone reçu (deleted:true)', tombstones === 1, `tombstones=${tombstones}`);
    check('aucun doublon across pages', seenIds.size === received, `uniques=${seenIds.size}`);

    // ── 4. Reprise : un pull sans changement est stable ──────────────────
    console.log('\n━ 4. REPRIS AU CURSEUR FINAL (rien de nouveau) ━');
    check('point de reprise final mémorisé', !!finalCursor, 'nextCursor absent de la dernière page');
    const r4 = await api(`/sync/pull?limit=${PAGE_LIMIT}&cursor=${encodeURIComponent(finalCursor || '')}`, { token });
    check('status 200', r4.status === 200 && r4.json?.success, `status=${r4.status}`);
    check('0 changement', (r4.json?.data?.changes || []).length === 0,
      `n=${(r4.json?.data?.changes || []).length}`);
    check('hasMore=false', r4.json?.data?.meta?.hasMore === false);
    check('total serveur stable', (r4.json?.data?.meta?.total || 0) === SEED_COUNT + 1,
      `total=${r4.json?.data?.meta?.total}`);

    // ── 5. Curseur illisible → 400 ───────────────────────────────────────
    console.log('\n━ 5. CURSEUR ILLISIBLE → 400 ━');
    const r5 = await api('/sync/pull?cursor=zzz-not-a-cursor', { token });
    check('HTTP 400', r5.status === 400, `status=${r5.status}`);
    check('message clair', /curseur/i.test(r5.json?.message || ''), r5.json?.message);

    // ── 6. Totaux : somme des montants reçus == somme en base ───────────
    // Un pull SANS curseur exclut les tombstones (includeDeleted n'est actif
    // qu'avec un curseur) : on compare donc en excluant le tombstone.
    console.log('\n━ 6. TOTAUX (reçus vs base, hors tombstone) ━');
    const agg = await db.collection('trividatransactions').aggregate([
      { $match: { userId: new ObjectId(userId), deleted: { $ne: true } } },
      { $group: { _id: '$type', n: { $sum: 1 }, amount: { $sum: '$amount' } } },
    ]).toArray();
    const dbTotals = {};
    for (const g of agg) dbTotals[g._id] = { n: g.n, amount: g.amount };
    const r6 = await api(`/sync/pull?limit=500`, { token });
    const receivedByType = {};
    for (const ch of r6.json?.data?.changes || []) {
      const t = ch.data?.type;
      receivedByType[t] = receivedByType[t] || { n: 0, amount: 0 };
      receivedByType[t].n++;
      receivedByType[t].amount += Number(ch.data?.amount || 0);
    }
    check('total des pages == base hors tombstone (limit=500 → 1 page)',
      (r6.json?.data?.meta?.total || 0) === SEED_COUNT,
      `meta.total=${r6.json?.data?.meta?.total}`);
    check('somme des montants identique base/pull',
      JSON.stringify(Object.entries(dbTotals).map(([k, v]) => [k, v.n, v.amount]).sort()) ===
      JSON.stringify(Object.entries(receivedByType).map(([k, v]) => [k, v.n, v.amount]).sort()),
      `base=${JSON.stringify(dbTotals)} pull=${JSON.stringify(receivedByType)}`);
    check('aucun tombstone dans un pull complet', r6.json?.data?.changes?.every(ch => !ch.data?.deleted) !== false,
      'tombstone présent sans curseur');
  } finally {
    // ── Nettoyage ────────────────────────────────────────────────────────
    try {
      const u = await db.collection('users').findOne({ email });
      if (u) {
        await db.collection('trividatransactions').deleteMany({ userId: u._id });
        await db.collection('users').deleteOne({ _id: u._id });
      }
      console.log('\nNettoyage : compte de test et données supprimés.');
    } catch (e) { console.log('Nettoyage KO:', e.message); }
    await client.close();
  }

  console.log(`\n━━━ RÉSULTAT : ${failures === 0 ? 'TOUS LES CHECKS PASSÉS' : `${failures} ÉCHEC(S)`} ━━`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERREUR:', e); process.exit(1); });
