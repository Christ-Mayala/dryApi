// Contrat Web et mobile, avec une base éphémère et aucun fournisseur externe.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
Object.assign(process.env, {
  NODE_ENV: 'test', JWT_SECRET: crypto.randomUUID(), SESSION_SECRET: crypto.randomUUID(),
  SEND_WELCOME_EMAIL_ON_REGISTER: 'false', REDIS_ENABLED: 'false', EMAIL_PROVIDER: 'mock',
});
const express = require('express');
const mongoose = require('mongoose');
const { startMongoMemoryServer } = require('../_helpers/mongoMemory');
const model = require('../../dry/core/factories/modelFactory');
const routes = require('../../dryApp/Trivida/features/auth/route/auth.routes');
const credentials = { email: 'fixture@example.test', password: 'Test-local-2026!' };

async function main() {
  const mongo = await startMongoMemoryServer();
  let server;
  try {
    await mongoose.connect(mongo.getUri());
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.appName = 'Trivida';
      req.getModel = (name, schema) => model('Trivida', name, schema);
      res.set('Access-Control-Allow-Origin', 'http://127.0.0.1:3500');
      res.set('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      res.set('Access-Control-Allow-Methods', 'GET,PATCH,POST,OPTIONS');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
    app.use('/api/v1/trivida/auth', routes);
    app.use((err, req, res, next) => {
      res.status(err.statusCode || 500).json({ success: false, message: err.message });
    });
    const fixture = process.argv.includes('--fixture');
    await new Promise(resolve => { server = app.listen(fixture ? 3501 : 0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/trivida/auth/';
    const call = async (path, body, token, expected = 200, method = 'POST') => {
      const res = await fetch(base + path, {
        method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      assert.equal(res.status, expected, path + ' ' + res.status + ' ' + result.message);
      return result.data;
    };
    const mobile = await call('register', { ...credentials, name: 'Amina' });
    if (fixture) {
      await call('web/revoke', { all: true }, mobile.token);
      // Ce point de terminaison existe uniquement sur la base temporaire de ce test.
      app.post('/fixture/reset', async (req, res) => {
        await model('Trivida','User').updateOne({ email: credentials.email }, { $set: { refreshTokens: [] } });
        await model('Trivida','TrividaWebState',require('../../dryApp/Trivida/features/auth/model/webState.schema')).deleteMany({});
        res.sendStatus(204);
      });
      console.log('Base de test disponible sur 3501');
      await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
      return;
    }
    const login = await call('login', credentials);
    const web = await call('web/rotate', { refreshToken: login.refreshToken, device: 'Chrome' });
    assert.ok(web.token && web.refreshToken !== login.refreshToken);
    await call('web/rotate', { refreshToken: login.refreshToken }, null, 401);
    await call('web/rotate', { refreshToken: web.token }, null, 401);
    await call('web/sessions', {}, null, 401);
    const list = await call('web/sessions', { refreshToken: web.refreshToken }, web.token);
    assert.equal(list.length, 2);
    assert.equal(list.find(x => x.current).label, 'Chrome');
    assert.ok(!JSON.stringify(list).includes(web.refreshToken));
    await call('web/visit', {}, web.token, 403);
    await call('web/privacy', { role: true }, web.token, 400, 'PATCH');
    await call('web/privacy', { analyticsEnabled: true, aiFinancialContextEnabled: true }, web.token, 200, 'PATCH');
    await call('web/visit', {}, web.token);
    const choices = await call('web/privacy', undefined, mobile.token, 200, 'GET');
    assert.equal(choices.aiFinancialContextEnabled, true);
    await call('web/privacy', { analyticsEnabled: false }, web.token, 200, 'PATCH');
    await call('web/visit', {}, web.token, 403);
    await call('web/revoke', { refreshToken: web.refreshToken }, web.token);
    await call('web/rotate', { refreshToken: web.refreshToken }, null, 401);
    const renewed = await call('refresh', { refreshToken: mobile.refreshToken });
    assert.ok(renewed.token && renewed.refreshToken);
    await call('web/revoke', { all: true }, renewed.token);
    await call('refresh', { refreshToken: renewed.refreshToken }, null, 401);
    console.log('Contrats Trivida Web et mobile validés');
  } finally {
    server?.close();
    await mongoose.disconnect();
    await mongo.stop();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
