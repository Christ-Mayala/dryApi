'use strict';

jest.mock('axios', () => ({ post: jest.fn(), get: jest.fn() }));

const axios = require('axios');
const service = require('../../dryApp/Trivida/features/admin/services/adminMessaging.service');

describe('adminMessaging — fournisseur MTN SMS', () => {
  const oldId = process.env.MTN_SMS_CLIENT_ID;
  const oldSecret = process.env.MTN_SMS_CLIENT_SECRET;
  const oldTindaToken = process.env.MTN_SMS_TOKEN;
  const oldTindaUrl = process.env.MTN_SMS_URL;
  const oldSender = process.env.MTN_SENDER_ID;

  afterEach(() => {
    jest.clearAllMocks();
    if (oldId === undefined) delete process.env.MTN_SMS_CLIENT_ID;
    else process.env.MTN_SMS_CLIENT_ID = oldId;
    if (oldSecret === undefined) delete process.env.MTN_SMS_CLIENT_SECRET;
    else process.env.MTN_SMS_CLIENT_SECRET = oldSecret;
    if (oldTindaToken === undefined) delete process.env.MTN_SMS_TOKEN;
    else process.env.MTN_SMS_TOKEN = oldTindaToken;
    if (oldTindaUrl === undefined) delete process.env.MTN_SMS_URL;
    else process.env.MTN_SMS_URL = oldTindaUrl;
    if (oldSender === undefined) delete process.env.MTN_SENDER_ID;
    else process.env.MTN_SENDER_ID = oldSender;
  });

  test('reste non prêt sans identifiants OAuth serveur', () => {
    expect(service.getMtnSmsStatus({ senderAddress: 'Trivida', serviceCode: 'svc' }, {})).toMatchObject({
      ready: false,
      credentialsConfigured: false,
    });
  });

  test('normalise un numéro international et rejette un numéro trop court', () => {
    expect(service.normalizeMtnMsisdn('+242 06 123 45 67')).toBe('242061234567');
    expect(service.normalizeMtnMsisdn('123')).toBeNull();
    expect(service.normalizeMtnMsisdn('061234567')).toBeNull();
  });

  test('normalise les numéros locaux et internationaux MTN Congo', () => {
    expect(service.normalizeMtnTindaPhone('06 123 45 67')).toBe('242061234567');
    expect(service.normalizeMtnTindaPhone('+242 06 123 45 67')).toBe('242061234567');
    expect(service.normalizeMtnTindaPhone('+2250102030405')).toBeNull();
  });

  test('considère Tinda prêt avec le token et le Sender ID serveur', () => {
    expect(service.getMtnSmsStatus({}, { MTN_SMS_TOKEN: 'configured', MTN_SENDER_ID: 'contact' })).toMatchObject({
      provider: 'mtn-tinda',
      ready: true,
      senderId: 'contact',
    });
  });

  test('refuse de simuler un envoi quand aucun fournisseur n’est configuré', async () => {
    const result = await service.sendSMS({ to: '+242061234567', message: 'Test', smsConfig: {} });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Aucun fournisseur/);
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('envoie au format Tinda et exige une confirmation explicite du fournisseur', async () => {
    process.env.MTN_SMS_TOKEN = 'token-simule';
    process.env.MTN_SMS_URL = 'https://sms.mtncongo.net/api/sms/';
    process.env.MTN_SENDER_ID = 'contact';
    axios.post.mockResolvedValueOnce({ status: 200, data: { status: '200', id: 'tinda-test-1' } });

    const result = await service.sendSMS({
      to: '+242 06 123 45 67',
      message: 'Nouvelle version disponible.',
      smsConfig: { provider: 'mtn-tinda' },
    });

    expect(result).toMatchObject({ success: true, method: 'mtn-tinda', providerReference: 'tinda-test-1' });
    expect(axios.post).toHaveBeenCalledWith('https://sms.mtncongo.net/api/sms/', {
      msg: 'Nouvelle version disponible.',
      sender: 'contact',
      receivers: '242061234567',
    }, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Token token-simule' }) }));
  });

  test('demande un jeton OAuth puis transmet le SMS au connecteur MTN', async () => {
    process.env.MTN_SMS_CLIENT_ID = `test-${Date.now()}`;
    process.env.MTN_SMS_CLIENT_SECRET = 'secret-de-test';
    axios.post
      .mockResolvedValueOnce({ status: 200, data: { access_token: 'token-test', expires_in: 3600 } })
      .mockResolvedValueOnce({ status: 200, data: { statusCode: '0000', transactionId: 'mtn-test-1', data: { status: 'PENDING' } } });

    const result = await service.sendSMS({
      to: '+242 06 123 45 67',
      message: 'Nouvelle version Trivida disponible.',
      smsConfig: { provider: 'mtn', serviceCode: 'service-test' },
    });

    expect(result).toMatchObject({ success: true, channel: 'sms', method: 'mtn', requestId: 'mtn-test-1', deliveryStatus: 'PENDING' });
    expect(axios.post).toHaveBeenCalledTimes(2);
    expect(axios.post.mock.calls[0][0]).toBe('https://api.mtn.com/v1/oauth/access_token/accesstoken?grant_type=client_credentials');
    expect(axios.post.mock.calls[1][0]).toContain('/v3/sms/messages/sms/outbound');
    expect(axios.post.mock.calls[1][1]).toMatchObject({
      receiverAddress: ['242061234567'],
      message: 'Nouvelle version Trivida disponible.',
      serviceCode: 'service-test',
    });
    expect(axios.post.mock.calls[1][1].senderAddress).toBeUndefined();
  });
});
