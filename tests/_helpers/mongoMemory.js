/**
 * Démarrage d'un MongoDB éphémère pour les tests d'intégration.
 *
 * `mongodb-memory-server` télécharge un binaire mongod (~75 Mo) au premier
 * usage. Sur une machine où ce téléchargement est lent ou bloqué, tous les
 * tests du fichier échouent en timeout `beforeAll`, ce qui ressemble à une
 * régression applicative alors que c'est un problème d'environnement.
 *
 * On réutilise donc le binaire déjà présent dans le cache du paquet
 * (`node_modules/.cache/mongodb-memory-server`) quand il existe, et on laisse
 * le comportement par défaut (téléchargement) sinon — c'est ce qui se passe
 * sur un runner CI vierge.
 *
 * `MONGOMS_SYSTEM_BINARY` reste prioritaire pour pointer un mongod explicite.
 *
 * @module tests/_helpers/mongoMemory
 */

const fs = require('fs');
const path = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server');

const CACHE_DIR = path.join(__dirname, '..', '..', 'node_modules', '.cache', 'mongodb-memory-server');

/** @returns {string|null} Binaire mongod local réutilisable, ou null. */
function resolveSystemBinary() {
  if (process.env.MONGOMS_SYSTEM_BINARY && fs.existsSync(process.env.MONGOMS_SYSTEM_BINARY)) {
    return process.env.MONGOMS_SYSTEM_BINARY;
  }
  try {
    const entry = fs
      .readdirSync(CACHE_DIR)
      .find((f) => f.startsWith('mongod') && !f.endsWith('.lock'));
    return entry ? path.join(CACHE_DIR, entry) : null;
  } catch {
    return null;
  }
}

/**
 * Démarre une instance MongoDB en mémoire.
 * @returns {Promise<MongoMemoryServer>}
 */
async function startMongoMemoryServer() {
  const systemBinary = resolveSystemBinary();
  return MongoMemoryServer.create(systemBinary ? { binary: { systemBinary } } : {});
}

module.exports = { startMongoMemoryServer, resolveSystemBinary };
