const asyncHandler = require('express-async-handler');
const jwt = require('jsonwebtoken');
const { signRefreshToken, verifyRefreshToken, hashToken } = require('../../../../../dry/utils/auth/jwt.util');
const config = require('../../../../../config/database');
const send = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');

const state = req => req.getModel('TrividaWebState', require('../model/webState.schema'));
const flags = ['analyticsEnabled', 'aiFinancialContextEnabled', 'intelSimpleActionsEnabled', 'intelSensitiveActionsEnabled'];
const handle = value => hashToken('trivida-device:' + value);
const unauthorized = () => httpError('Session expirée. Reconnectez-vous.', 401);

// Rotation atomique réservée aux navigateurs. Les clients mobiles gardent leur contrat.
exports.rotate = asyncHandler(async (req, res) => {
  const { refreshToken, device } = req.body;
  let payload;
  try { payload = verifyRefreshToken(refreshToken); } catch { throw unauthorized(); }
  if (payload?.type !== 'refresh' || !payload.id) throw unauthorized();
  const previous = hashToken(refreshToken);
  const next = signRefreshToken(payload.id);
  const current = hashToken(next);
  const label = ['Chrome','Safari','Firefox','Edge'].includes(device) ? device : 'Navigateur';
  const User = req.getModel('User');
  const user = await User.findOneAndUpdate({
    _id: payload.id, refreshTokens: previous, status: { $nin: ['deleted','banned'] },
  }, {
    $set: { 'refreshTokens.$': current },
  }, { returnDocument: 'after' }).select('+refreshTokens').lean();
  if (!user) throw unauthorized();
  // Les métadonnées ne participent jamais à la validation d’un jeton.
  await state(req).updateOne({ _id: user._id }, {
    $set: { ['webDevices.' + handle(current)]: { label, at: new Date() } },
    $unset: { ['webDevices.' + handle(previous)]: 1 },
  }, { upsert: true }).catch(() => {});
  const token = jwt.sign({ id: user._id }, config.JWT_SECRET, { expiresIn: '10m' });
  send(res, { token, refreshToken: next });
});

exports.sessions = asyncHandler(async (req, res) => {
  const user = await req.getModel('User').findById(req.user._id).select('+refreshTokens').lean();
  if (!user) throw unauthorized();
  const current = req.body.refreshToken ? hashToken(req.body.refreshToken) : null;
  const meta = await state(req).findById(user._id).lean();
  const devices = user.refreshTokens.map(value => {
    const id = handle(value);
    const info = meta?.webDevices?.[id];
    return { id, current: value === current, label: info?.label || 'Autre appareil', at: info?.at || null };
  });
  send(res, devices);
});

exports.revoke = asyncHandler(async (req, res) => {
  const User = req.getModel('User');
  const { deviceId, refreshToken, all } = req.body;
  const filter = { _id: req.user._id };
  if (all === true) {
    await User.updateOne(filter, { $set: { refreshTokens: [] } });
    await state(req).updateOne(filter, { $unset: { webDevices: 1 } });
  } else {
    const user = await User.findById(filter._id).select('+refreshTokens').lean();
    const target = deviceId
      ? user?.refreshTokens.find(value => handle(value) === deviceId)
      : typeof refreshToken === 'string' && hashToken(refreshToken);
    if (!target) throw httpError('Session introuvable', 404);
    const result = await User.updateOne({ ...filter, refreshTokens: target }, {
      $pull: { refreshTokens: target },
    });
    await state(req).updateOne(filter, { $unset: { ['webDevices.' + handle(target)]: 1 } });
    if (!result.matchedCount) throw httpError('Actualisez la liste des sessions.', 409);
  }
  send(res, { revoked: true });
});

exports.privacy = asyncHandler(async (req, res) => {
  const User = state(req);
  const filter = { _id: req.user._id };
  const patch = {};
  if (req.method === 'PATCH') {
    const keys = Object.keys(req.body || {});
    if (!keys.length || keys.some(k => !flags.includes(k) || typeof req.body[k] !== 'boolean')) {
      throw httpError('Préférence incorrecte', 400);
    }
    if (keys.includes('aiFinancialContextEnabled')) patch['webPrivacy.revision'] = require('node:crypto').randomUUID();
    for (const key of keys) patch['webPrivacy.' + key] = req.body[key];
  }
  const query = req.method === 'PATCH'
    ? User.findOneAndUpdate(filter, { $set: patch }, { returnDocument: 'after', upsert: true })
    : User.findOne(filter);
  const user = await query.lean() || {};
  send(res, { ...Object.fromEntries(flags.map(key => [key, user.webPrivacy?.[key] === true])), revision: user.webPrivacy?.revision || null });
});

// Compteur uniquement, sans chemin, message, montant ou contenu de navigation.
exports.visit = asyncHandler(async (req, res) => {
  const result = await state(req).updateOne({
    _id: req.user._id, 'webPrivacy.analyticsEnabled': true,
  }, { $inc: { webVisits: 1 } });
  if (!result.matchedCount) throw httpError('Statistiques désactivées', 403);
  send(res, { counted: true });
});
