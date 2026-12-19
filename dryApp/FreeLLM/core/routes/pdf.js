const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const pdfParse = require('pdf-parse').default || require('pdf-parse');
const { protect } = require('../../../../dry/middlewares/protection/auth.middleware');

const pdfLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'application/pdf') return cb(new Error('Fichier PDF requis'));
    cb(null, true);
  },
});

function createPDFRouter() {
  const router = express.Router();

  router.post('/extract-text', pdfLimiter, protect, upload.single('file'), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      const data = await pdfParse(req.file.buffer);
      
      res.json({
        success: true,
        text: data.text,
        numPages: data.numpages,
        metadata: data.metadata
      });
    } catch (error) {
      console.error('PDF extraction error:', error);
      res.status(500).json({ 
        success: false, 
        error: 'Failed to extract text from PDF',
      });
    }
  });

  return router;
}

module.exports = { createPDFRouter };
