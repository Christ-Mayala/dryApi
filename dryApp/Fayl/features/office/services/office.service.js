const { execFile } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const TIMEOUT_MS = 120000;

const run = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = String(stdout || '');
        err.stderr = String(stderr || '');
        return reject(err);
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });

const probe = async (cmd, args) => {
  try {
    await run(cmd, args);
    return true;
  } catch (e) {
    return false;
  }
};

let cachedCaps = null;

const findSoffice = () => {
  const candidates = [
    process.env.SOFFICE_PATH,
    'soffice',
    'libreoffice',
    'C:/Program Files/LibreOffice/program/soffice.exe',
    'C:/Program Files (x86)/LibreOffice/program/soffice.exe',
    '/usr/bin/soffice',
    '/usr/bin/libreoffice',
    '/usr/lib/libreoffice/program/soffice',
    '/usr/lib/libreoffice/program/soffice.bin',
    '/opt/libreoffice/program/soffice',
    '/opt/libreoffice7.6/program/soffice',
  ].filter(Boolean);
  return candidates;
};

const detectCapabilities = () => {
  if (cachedCaps) return cachedCaps;
  // Detection synchrone simple des binaires et chemins connus
  const hasSoffice = findSoffice().some((c) => {
    if (path.isAbsolute(c)) return fs.existsSync(c);
    const dirs = String(process.env.PATH || '').split(path.delimiter);
    const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    return dirs.some((d) => exts.some((ext) => fs.existsSync(path.join(d, c + ext))));
  });
  const hasPdf2Docx = (() => {
    const dirs = String(process.env.PATH || '').split(path.delimiter);
    const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    return dirs.some((d) => exts.some((ext) => fs.existsSync(path.join(d, 'pdf2docx' + ext))));
  })();
  cachedCaps = { officeVersPdf: hasSoffice, pdfVersWord: hasPdf2Docx, soffice: resolveSofficeSync() };
  return cachedCaps;
};

const resolveSofficeSync = () => {
  for (const c of findSoffice()) {
    if (path.isAbsolute(c) && fs.existsSync(c)) return c;
    const dirs = String(process.env.PATH || '').split(path.delimiter);
    const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    for (const d of dirs) {
      for (const ext of exts) {
        const full = path.join(d, c + ext);
        if (fs.existsSync(full)) return full;
      }
    }
  }
  return 'soffice';
};

/**
 * Convertit un document Office (Word/Excel/PowerPoint) en PDF via LibreOffice.
 * Le fichier temporaire est supprime immediatement apres la conversion.
 */
const officeVersPdf = async ({ buffer, nomFichier }) => {
  const caps = detectCapabilities();
  if (!caps.officeVersPdf) {
    const err = new Error("La conversion Office vers PDF n'est pas disponible sur ce serveur (LibreOffice manquant).");
    err.statusCode = 503;
    throw err;
  }
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fayl-office-'));
  try {
    const ext = path.extname(nomFichier || '') || '.docx';
    const input = path.join(tmpDir, `entree${ext}`);
    await fsp.writeFile(input, buffer);
    await run(caps.soffice, [
      '--headless',
      '--norestore',
      '--nolockcheck',
      `-env:UserInstallation=file:///${path.join(tmpDir, 'profil').replace(/\\/g, '/')}`,
      '--convert-to',
      'pdf',
      '--outdir',
      tmpDir,
      input,
    ]);
    const output = path.join(tmpDir, 'entree.pdf');
    if (!fs.existsSync(output)) {
      const err = new Error('La conversion a echoue (aucun PDF produit).');
      err.statusCode = 422;
      throw err;
    }
    const pdf = await fsp.readFile(output);
    const base = path.basename(nomFichier || 'document', path.extname(nomFichier || '')) || 'document';
    return { buffer: pdf, nomFichier: `${base}.pdf`, typeMime: 'application/pdf' };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
};

/**
 * Convertit un PDF en Word (.docx) via pdf2docx si installe.
 */
const pdfVersWord = async ({ buffer, nomFichier, ocr = false }) => {
  // OCR pour PDF scannes : a implementer (tesseract) si disponible.
  // En attendant, si ocr=true, on tente la conversion normale ; si le PDF est
  // scanne, pdf2docx produira un document vide et l'utilisateur sera prevenu.
  const caps = detectCapabilities();
  if (!caps.pdfVersWord) {
    const err = new Error("La conversion PDF vers Word n'est pas disponible sur ce serveur (pdf2docx manquant).");
    err.statusCode = 503;
    throw err;
  }
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fayl-pdf2word-'));
  try {
    const input = path.join(tmpDir, 'entree.pdf');
    const output = path.join(tmpDir, 'sortie.docx');
    await fsp.writeFile(input, buffer);
    await run('pdf2docx', ['convert', input, output]);
    if (!fs.existsSync(output)) {
      const err = new Error('La conversion a echoue (aucun fichier Word produit).');
      err.statusCode = 422;
      throw err;
    }
    const docx = await fsp.readFile(output);
    const base = path.basename(nomFichier || 'document', path.extname(nomFichier || '')) || 'document';
    return {
      buffer: docx,
      nomFichier: `${base}.docx`,
      typeMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
};

module.exports = { detectCapabilities, officeVersPdf, pdfVersWord };
