const express = require('express');
const router = express.Router();
const sendResponse = require('../../../../../dry/utils/http/response');
const { detectCapabilities } = require('../../office/services/office.service');

router.get('/', (req, res) => {
  const capabilities = detectCapabilities();
  const mem = process.memoryUsage();
  sendResponse(
    res,
    {
      service: 'fayl',
      statut: 'ok',
      traitement: 'local',
      version: '1.0.0',
      demarrage: {
        uptimeSecondes: Math.round(process.uptime()),
        memoireMo: {
          rss: Math.round(mem.rss / 1024 / 1024),
          heapUtilise: Math.round(mem.heapUsed / 1024 / 1024),
          heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
        },
      },
      capacites: {
        officeVersPdf: capabilities.officeVersPdf,
        pdfVersWord: capabilities.pdfVersWord,
      },
    },
    'API Fayl operationnelle'
  );
});

module.exports = router;
