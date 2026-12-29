/**
 * Test live de la clé API IA personnelle sur le dryApi local (5000).
 *
 * Vérifie sur le VRAI serveur (nouveau code chargé après redémarrage) :
 *   1. /user/ai-quota renvoie un quota normal sans clé personnelle ;
 *   2. après enregistrement d'une clé personnelle, /user/ai-quota renvoie
 *      unlimited:true (offre « Illimité ») ;
 *   3. /ai/chat SANS clé dans le body utilise la clé chiffrée du compte
 *      (200 = la clé du compte a bien été envoyée à FreeLLM) ET ne consomme
 *      AUCUN quota (aiRequestsToday reste à 0) ;
 *   4. une clé dans le body a priorité sur la clé stockée ;
 *   5. sans clé personnelle, /ai/chat consomme bien le quota (fallback).
 *
 * Usage : node tmp/test-ai-key-live.js
 */
require('dotenv').config();
const { MongoClient, ObjectId } = require('mongodb');

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:5000/api/v1/trivida';
const EMAIL = `live.aikey.test.${Date.now()}@example.com`;
const PASSWORD = 'TestAiKey1234!';
const PERSONAL_KEY = process.env.FREELLM_API_KEY; // même clé que la globale : l'amont accepte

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

async function getAiRequestsToday(db, userId) {
  const u = await db.collection('users').findOne({ _id: new ObjectId(userId) }, { projection: { aiRequestsToday: 1 } });
  return u?.aiRequestsToday || 0;
}

(async () => {
  if (!PERSONAL_KEY) { console.log('FREELLM_API_KEY absent du .env — arrêt.'); process.exit(2); }
  const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const db = client.db('TrividaDB');
  const email = EMAIL;

  try {
    // ── 1. Compte de test ────────────────────────────────────────────────
    console.log('\n━ 1. COMPTE DE TEST ━');
    const reg = await api('/auth/register', {
      method: 'POST',
      body: { email, password: PASSWORD, name: 'Live AI Key Test' },
    });
    check('inscription', reg.status < 300 && reg.json?.success, `status=${reg.status} msg=${reg.json?.message}`);
    const userId = reg.json?.data?.user?._id || reg.json?.data?.user?.id;

    const login = await api('/auth/login', { method: 'POST', body: { email, password: PASSWORD } });
    const token = login.json?.data?.token;
    check('login', login.status === 200 && !!token, `status=${login.status}`);
    if (!token) throw new Error('pas de token — arrêt');

    const chatBody = { messages: [{ role: 'user', content: 'Réponds uniquement par : OK' }] };

    // ── 2. Sans clé : quota normal ───────────────────────────────────────
    console.log('\n━ 2. SANS CLÉ PERSONNELLE (quota normal) ━');
    const q1 = await api('/user/ai-quota', { token });
    const q1d = q1.json?.data;
    check('quota 200', q1.status === 200, `status=${q1.status} msg=${q1.json?.message}`);
    check('quota limité (free=3)', q1d?.dailyLimit === 3 && !q1d?.unlimited, JSON.stringify(q1d));

    // ── 3. Chat SANS clé → consomme le quota (fallback clé globale) ─────
    console.log('\n━ 3. CHAT SANS CLÉ → consommation du quota ━');
    const c1 = await api('/ai/chat', { method: 'POST', token, body: chatBody });
    check('chat 200 (clé globale)', c1.status === 200, `status=${c1.status} msg=${c1.json?.message}`);
    check('_quota.scope=user', c1.json?.data?._quota?.scope === 'user', JSON.stringify(c1.json?.data?._quota));
    const used1 = await getAiRequestsToday(db, userId);
    check('quota consommé (aiRequestsToday=1)', used1 === 1, `aiRequestsToday=${used1}`);

    // ── 4. Enregistrement d'une clé personnelle ──────────────────────────
    console.log('\n━ 4. ENREGISTREMENT CLÉ PERSONNELLE ━');
    const p1 = await api('/intel/preferences', {
      method: 'POST', token, body: { apiKey: PERSONAL_KEY },
    });
    check('preferences 200', p1.status < 300 && p1.json?.success !== false, `status=${p1.status} msg=${p1.json?.message}`);
    const q2 = await api('/user/ai-quota', { token });
    const q2d = q2.json?.data;
    check('quota unlimited après clé', q2d?.unlimited === true && q2d?.remaining === -1, JSON.stringify(q2d));

    // ── 5. Chat SANS clé dans le body → clé du compte, aucun décompte ────
    console.log('\n━ 5. CHAT SANS BODY KEY → clé du compte, quota NON consommé ━');
    const c2 = await api('/ai/chat', { method: 'POST', token, body: chatBody });
    check('chat 200 (clé du compte utilisée)', c2.status === 200, `status=${c2.status} msg=${c2.json?.message}`);
    const q2c = c2.json?.data?._quota;
    check('_quota.unlimited=true / scope=personal_key', q2c?.unlimited === true && q2c?.scope === 'personal_key', JSON.stringify(q2c));
    const used2 = await getAiRequestsToday(db, userId);
    check('aucun décompte (toujours 1)', used2 === 1, `aiRequestsToday=${used2}`);

    // ── 6. Clé dans le body → priorité ───────────────────────────────────
    console.log('\n━ 6. BODY apiKey → priorité sur la clé stockée ━');
    const c3 = await api('/ai/chat', { method: 'POST', token, body: { ...chatBody, apiKey: PERSONAL_KEY } });
    check('chat 200 (body key acceptée)', c3.status === 200, `status=${c3.status} msg=${c3.json?.message}`);
    check('_quota scope=personal_key', c3.json?.data?._quota?.scope === 'personal_key', JSON.stringify(c3.json?.data?._quota));
    const used3 = await getAiRequestsToday(db, userId);
    check('aucun décompte (toujours 1)', used3 === 1, `aiRequestsToday=${used3}`);

    // ── 7. Suppression de la clé → retour au quota normal ────────────────
    console.log('\n━ 7. SUPPRESSION CLÉ → retour quota normal ━');
    const p2 = await api('/intel/preferences', { method: 'POST', token, body: { apiKey: '' } });
    check('clé effacée', p2.status < 300, `status=${p2.status}`);
    const q3 = await api('/user/ai-quota', { token });
    check('quota de nouveau limité', q3.json?.data?.dailyLimit === 3 && !q3.json?.data?.unlimited, JSON.stringify(q3.json?.data));
    const c4 = await api('/ai/chat', { method: 'POST', token, body: chatBody });
    check('chat 200 (retour clé globale)', c4.status === 200, `status=${c4.status} msg=${c4.json?.message}`);
    check('_quota.scope=user', c4.json?.data?._quota?.scope === 'user', JSON.stringify(c4.json?.data?._quota));
    const used4 = await getAiRequestsToday(db, userId);
    check('quota de nouveau consommé (=2)', used4 === 2, `aiRequestsToday=${used4}`);
  } finally {
    // ── Nettoyage ────────────────────────────────────────────────────────
    try {
      const u = await db.collection('users').findOne({ email });
      if (u) await db.collection('users').deleteOne({ _id: u._id });
      console.log('\nNettoyage : compte de test supprimé.');
    } catch (e) { console.log('Nettoyage KO:', e.message); }
    await client.close();
  }

  console.log(`\n━━━ RÉSULTAT : ${failures === 0 ? 'TOUS LES CHECKS PASSÉS' : `${failures} ÉCHEC(S)`} ━━`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERREUR:', e); process.exit(1); });
