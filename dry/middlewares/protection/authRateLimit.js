const { createRateLimiter } = require('./distributedRateLimiter');

const isProd = (process.env.NODE_ENV || '').toLowerCase() === 'production';

const authLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: isProd ? 5 : 15,
    message: {
        success: false,
        message: 'Trop de tentatives de connexion, veuillez réessayer plus tard.',
    },
});

module.exports = authLimiter;