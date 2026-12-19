const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const asyncHandler = require('express-async-handler');
const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const ActionSchema = require('../../actions/model/action.schema');
const officeService = require('../services/office.service');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
const officeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });

const EXT_OFFICE = ['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp'];

const uploader = (req, res, next) => {
  upload.single('fichier')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return next(httpError('Fichier trop volumineux (max 25 Mo).', 413));
    return next(httpError(err.message || 'Televersement impossible.', 400));
  });
};

const journaliser = async (req, data) => {
  try {
    const Action = req.getModel('Action', ActionSchema);
    await Action.create({ utilisateurId: req.user?._id, ...data });
  } catch (_) {
    // non bloquant
  }
};

router.post(
  '/convertir',
  officeLimiter,
  protect,
  uploader,
  asyncHandler(async (req, res) => {
    if (!req.file) throw httpError('Aucun fichier recu', 400);
    const cible = String(req.body?.cible || '').toLowerCase();
    if (!['pdf', 'word', 'docx'].includes(cible)) throw httpError('Cible invalide (pdf ou word)', 400);

    const nom = String(req.file.originalname || 'document');
    const ext = (nom.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();

    // Verification du vrai type MIME via les octets magiques (pas seulement l'extension).
    const buf = req.file.buffer;
    const estZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    const estPdf = buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF
    const estOle = buf.length >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
    if (cible === 'pdf') {
      if (['.docx', '.xlsx', '.pptx'].includes(ext) && !estZip) throw httpError('Le fichier ne correspond pas au format annonce (signature invalide).', 400);
      if (ext === '.xls' && !estOle) throw httpError('Le fichier ne correspond pas au format announce (signature invalide).', 400);
    } else {
      if (!estPdf) throw httpError('Le fichier envoye doit etre un vrai PDF.', 400);
    }

    const identifiantHistorique = `FYL-${crypto.randomBytes(3).toString('hex').toUpperCase()}${path.extname(nom).toLowerCase()}`;
    const tailleAvant = req.file.size;
    const outil = cible === 'pdf' ? 'office-vers-pdf' : 'pdf-vers-word';

    try {
      let result;
      if (cible === 'pdf') {
        if (!EXT_OFFICE.includes(ext)) throw httpError('Format Office non pris en charge', 400);
        result = await officeService.officeVersPdf({ buffer: req.file.buffer, nomFichier: nom });
      } else {
        throw httpError('La conversion PDF vers Word se fait maintenant dans le navigateur.', 410);
      }

      await journaliser(req, {
        outil,
        nomFichier: identifiantHistorique,
        tailleAvant,
        tailleApres: result.buffer.length,
        statut: 'succes',
      });

      res.setHeader('Content-Type', result.typeMime);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.nomFichier)}`);
      res.setHeader('Content-Length', result.buffer.length);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(result.buffer);
    } catch (err) {
      await journaliser(req, { outil, nomFichier: identifiantHistorique, tailleAvant, tailleApres: 0, statut: 'echec' });
      throw err;
    }
  })
);

module.exports = router;
