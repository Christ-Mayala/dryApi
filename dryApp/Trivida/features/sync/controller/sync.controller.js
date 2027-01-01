const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const crypto = require('crypto');
const { hasMinPlan, getEffectivePlan } = require('../../auth/entitlements.registry');
const { resolveDeviceAccess } = require('../../auth/device.service');
const WorkspaceSchema = require('../../workspace/model/workspace.schema');
const {
    canUseCollaboration,
    resolvePushOwnership,
    buildTenantFilter,
} = require('../../workspace/workspace.service');

const BUSINESS_ENTITIES = new Set([
    'customer', 'activity', 'invoice', 'activity_recette',
    'stock', 'product_catalog', 'business_profile',
]);

// Chargement des schémas Trivida
const TransactionSchema     = require('../../transaction/model/transaction.schema');
const CustomerSchema        = require('../../customer/model/customer.schema');
const ActivitySchema        = require('../../activity/model/activity.schema');
const DebtSchema            = require('../../debt/model/debt.schema');
const SavingsGoalSchema     = require('../../savings/model/savingsGoal.schema');
const InvoiceSchema         = require('../../invoice/model/invoice.schema');
const ActivityRecetteSchema = require('../../activityRecette/model/activityRecette.schema');
const StockSchema           = require('../../stock/model/stock.schema');
const ProductCatalogSchema  = require('../../productCatalog/model/productCatalog.schema');
const BusinessProfileSchema = require('../../businessProfile/model/businessProfile.schema');
const RecurringFlowSchema  = require('../../recurringFlow/model/recurringFlow.schema');
const IntelNoteSchema       = require('../../note/model/intelNote.schema');

// Map nom d'entité → schéma
const SCHEMA_MAP = {
    transaction:      { modelName: 'TrividaTransaction',      schema: TransactionSchema },
    customer:         { modelName: 'TrividaCustomer',         schema: CustomerSchema },
    activity:         { modelName: 'TrividaActivity',         schema: ActivitySchema },
    debt:             { modelName: 'TrividaDebt',             schema: DebtSchema },
    savings_goal:     { modelName: 'TrividaSavingsGoal',      schema: SavingsGoalSchema },
    invoice:          { modelName: 'TrividaInvoice',          schema: InvoiceSchema },
    activity_recette: { modelName: 'TrividaActivityRecette',  schema: ActivityRecetteSchema },
    stock:            { modelName: 'TrividaStock',            schema: StockSchema },
    product_catalog:  { modelName: 'TrividaProductCatalog',   schema: ProductCatalogSchema },
    business_profile: { modelName: 'TrividaBusinessProfile',  schema: BusinessProfileSchema },
    recurring_flow:   { modelName: 'TrividaRecurringFlow',    schema: RecurringFlowSchema },
    intel_note:       { modelName: 'TrividaIntelNote',        schema: IntelNoteSchema },
};

exports.SCHEMA_MAP = SCHEMA_MAP;

/**
 * Utilitaire — Obtenir le modèle MongoDB pour une entité
 */
function getModelForEntity(req, entity) {
    const entry = SCHEMA_MAP[entity];
    if (!entry) return null;
    try {
        return req.getModel(entry.modelName, entry.schema);
    } catch (error) {
        console.error(`[Sync] Modèle ${entry.modelName} non trouvé:`, error.message);
        return null;
    }
}

// ─── Contexte multi-tenant ────────────────────────────────────────────────────
// Charge TOUS les workspaces de l'utilisateur (propriétaire ou membre), quel que
// soit leur nombre (appartenance multiple), ainsi que le plan effectif de chaque
// propriétaire. Sans workspace → comportement solo strictement inchangé. Toute
// erreur de chargement retombe en solo plutôt que de casser la synchronisation.
//
// Retour :
//   - workspaces      : tous les workspaces de l'utilisateur ;
//   - workspaceIds     : ids des workspaces *collaboratifs* (propriétaire Business)
//                        → scope de pull/stats (union) ;
//   - workspace        : workspace principal pour l'attribution des écritures
//                        (priorité au workspace collaboratif possédé) ;
//   - ownerPlan        : plan effectif du propriétaire du workspace principal.
async function resolveSyncTenant(req) {
    const userId = req.user._id;
    const base = { workspace: null, workspaces: [], ownerPlan: getEffectivePlan(req.user), workspaceIds: [] };

    try {
        const Workspace = req.getModel('TrividaWorkspace', WorkspaceSchema);

        const workspaces = await Workspace.find({
            $or: [{ ownerId: userId }, { 'members.userId': userId }],
        }).lean();

        if (!workspaces || workspaces.length === 0) return base;

        const User = req.getModel('User');
        const planCache = new Map();
        const planForOwner = async (ownerId) => {
            if (ownerId == null) return 'free';
            const key = String(ownerId);
            if (planCache.has(key)) return planCache.get(key);
            const owner = await User.findById(ownerId).lean();
            const plan = owner ? getEffectivePlan(owner) : 'free';
            planCache.set(key, plan);
            return plan;
        };

        const idOf = (ws) => (ws._id != null ? ws._id : ws.id);

        const collaborativeWorkspaceIds = [];
        const ownerPlans = new Map();
        for (const ws of workspaces) {
            const plan = await planForOwner(ws.ownerId);
            ownerPlans.set(String(idOf(ws)), plan);
            if (canUseCollaboration(plan)) collaborativeWorkspaceIds.push(idOf(ws));
        }

        const collaborative = workspaces.filter((ws) => canUseCollaboration(ownerPlans.get(String(idOf(ws)))));

        // Workspace principal pour le push : priorité au workspace collaboratif
        // possédé par l'utilisateur, sinon le premier collaboratif, sinon le
        // premier workspace possédé, sinon le tout premier.
        const primary =
            collaborative.find((ws) => String(ws.ownerId) === String(userId)) ||
            collaborative[0] ||
            workspaces.find((ws) => String(ws.ownerId) === String(userId)) ||
            workspaces[0];

        return {
            workspace: primary,
            workspaces,
            ownerPlan: ownerPlans.get(String(idOf(primary))) || getEffectivePlan(req.user),
            workspaceIds: collaborativeWorkspaceIds,
        };
    } catch (error) {
        console.warn('[Sync] Contexte workspace indisponible:', error.message);
        return base;
    }
}

exports.resolveSyncTenant = resolveSyncTenant;

// ─── Push helpers ─────────────────────────────────────────────────────────────

// Normalisation défensive du localId
function normalizeLocalId(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw === 'object') {
        const inner = raw.localId ?? raw.id ?? raw._id;
        return inner === undefined ? null : normalizeLocalId(inner);
    }
    return String(raw);
}

// Toutes les variantes scalaire d'un localId (number/string) pour matcher
// l'ancienne base de données côté serveur où le type peut être différent.
function idVariants(raw) {
    const out = [];
    const push = (v) => {
        if (v === null || v === undefined || v === '') return;
        out.push(v);
    };
    push(raw);
    if (typeof raw === 'string' && /^-?\d+$/.test(raw)) push(Number(raw));
    if (typeof raw === 'number' && Number.isFinite(raw)) push(String(raw));
    return [...new Set(out)];
}

// ── Comparaison de contenu ─────────────────────────────────────────────────────
// Compare deux documents (doc = document stocké, payload = dataWithUser côté client)
// pour décider s'il s'agit du MÊME enregistrement (ré-écriture/idempotence) ou
// de DEUX enregistrements distincts ayant un même localId (conflit inter-appareils).

const COMPARE_SKIP_KEYS = new Set([
    '_id', 'userId', 'localId', 'deviceId', 'id', 'aliases',
    'deleted', 'deletedAt', 'updatedAt', 'createdAt', 'synced', 'serverId',
]);

function normalizeVal(v) {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'object' && v && typeof v.getTime === 'function') return v.getTime();
    if (typeof v === 'string' && /^\d+$/.test(v) && v.length <= 15) return Number(v);
    return v;
}

function equiv(a, b) {
    const na = normalizeVal(a);
    const nb = normalizeVal(b);
    if (na === nb) return true;
    if (na === null && nb === null) return true;
    if (na === null || nb === null) return false;
    if (typeof na === 'number' && typeof nb === 'number') {
        return Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) < 1e-9;
    }
    return String(na) === String(nb);
}

/**
 * Renvoie true si le contenu de `doc` correspond à `incoming`.
 * Ignore les métadonnées (userId, localId, timestamps, etc.).
 */
function contentEquals(doc, incoming) {
    if (!doc || !incoming) return false;
    const incomingKeys = Object.keys(incoming).filter(k => !COMPARE_SKIP_KEYS.has(k));
    if (incomingKeys.length === 0) return false;
    for (const k of incomingKeys) {
        if (doc[k] === undefined) continue; // champ absent côté serveur (legacy / whitelist)
        if (!equiv(doc[k], incoming[k])) return false;
    }
    return true;
}

// ── Recherche de documents candidats (localId OU aliases) ─────────────────────
// Cherche dans une collection toutes les lignes dont le localId OU un alias
// correspond aux variantes du localId demandé. Ne retourne JAMAIS les docs
// soft-deletés (suppression par le pre-find hook).

async function findCandidates(Model, userId, variants) {
    const clauses = [{ localId: { $in: variants } }];
    for (const v of variants) clauses.push({ aliases: v });
    return Model.find({ userId, $or: clauses }).lean();
}

// ── Allouer un localId unique (anti-collision) ────────────────────────────────
// Dérivé de sha1(originalLocalId:userId:deviceId) → entier positif 32 bits.
// En cas de collision (probabilité ≈ 1e-7), on progresse via LCG borné.

function hashLocalId(original, userId, deviceId) {
    const seed = String(original) + ':' + String(userId) + ':' + String(deviceId || '');
    const digest = crypto.createHash('sha1').update(seed).digest('hex');
    return (parseInt(digest.slice(0, 8), 16) >>> 0) || 1;
}

async function allocateUniqueLocalId(Model, userId, original, deviceId) {
    let candidate = hashLocalId(original, userId, deviceId);
    let guard = 50;
    while (guard-- > 0) {
        const exists = await Model.findOne({
            userId,
            $or: [{ localId: candidate }, { aliases: String(candidate) }],
        }).select('_id').lean();
        if (!exists) break;
        candidate = ((candidate * 2654435761) >>> 0) || 1; // LCG borné, évite 0
    }
    return candidate;
}

// ── Invoice : unicité du numéro par utilisateur ───────────────────────────────
// Au sein des factures non supprimées d'un même utilisateur, on garantit que
// deux live factures ne partagent pas le même `invoiceNumber` — sinon
// l'INSERT OR REPLACE côté client (SQLite UNIQUE) échouerait en pull.

async function nextFreeInvoiceNumber(req, Model, scopeUserId, baseNumber, excludeId, takenNumbers) {
    if (baseNumber === undefined || baseNumber === null) return baseNumber;
    const str = String(baseNumber);
    let candidate = str;
    let n = 2;
    const guard = 500;
    while (n <= guard) {
        const inMemoryTaken = takenNumbers && takenNumbers.has(candidate);
        if (!inMemoryTaken) {
            const taken = await Model.findOne({
                userId: scopeUserId,
                invoiceNumber: candidate,
                ...(excludeId ? { _id: { $ne: excludeId } } : {}),
            }).select('_id').lean();
            if (!taken) break;
        }
        candidate = `${str}-${n}`;
        n++;
    }
    return candidate;
}

// ─── Push ─────────────────────────────────────────────────────────────────────
// Clé unique de sync : { userId, localId, deviceId }.
// Les clients récents envoient un deviceId; il reste facultatif pour les
// anciennes installations qui migrent encore leurs opérations en attente.

exports.push = asyncHandler(async (req, res) => {
    const { operations } = req.body;
    const userId = req.user._id;

    if (!operations || !Array.isArray(operations)) {
        throw new Error('Le champ operations est requis et doit être un tableau');
    }

    // Contexte multi-tenant (workspace Business) ou solo par défaut.
    // La collaboration est active dès qu'au moins un workspace de l'utilisateur
    // est collaboratif (appartenance multiple possible).
    const tenant = await resolveSyncTenant(req);
    const workspaceCollaboration = tenant.workspaceIds.length > 0;

    // Limite d'appareils (Mission 5 / A7) : Free 1, Premium/Business 3.
    // On évalue chaque appareil distinct du lot avant toute écriture ; un
    // appareil inconnu au-delà de la limite bloque le push (403) plutôt que
    // d'écrire partiellement. Le premier appareil est enregistré de façon
    // atomique (garde `$expr` pour éviter une course multi-requêtes).
    const batchDeviceIds = [
        ...new Set(
            operations
                .map((op) => (op && op.payload ? op.payload.deviceId : null))
                .filter((id) => id != null && String(id).trim() !== '')
                .map((id) => String(id).trim())
        ),
    ];
    if (batchDeviceIds.length > 0) {
        const UserModel = req.getModel('User');
        for (const deviceId of batchDeviceIds) {
            const access = resolveDeviceAccess(req.user, deviceId);
            if (!access.ok) {
                return sendResponse(
                    res,
                    { reason: access.reason, plan: access.plan, limit: access.limit },
                    "Limite d'appareils atteinte pour ce plan",
                    false,
                    undefined,
                    403
                );
            }
            if (access.register) {
                const registration = await UserModel.updateOne(
                    {
                        _id: userId,
                        deviceIds: { $ne: deviceId },
                        $expr: {
                            $lt: [
                                { $size: { $ifNull: ['$deviceIds', []] } },
                                access.limit,
                            ],
                        },
                    },
                    { $addToSet: { deviceIds: deviceId } }
                );
                // La garde atomique peut perdre une course contre un autre
                // appareil. Sans vérifier le résultat, ce lot serait quand
                // même écrit alors que le quota vient d'être atteint.
                if (registration?.modifiedCount === 0) {
                    return sendResponse(
                        res,
                        { reason: 'device_limit_reached', plan: access.plan, limit: access.limit },
                        "Limite d'appareils atteinte pour ce plan",
                        false,
                        undefined,
                        403
                    );
                }
                if (!Array.isArray(req.user.deviceIds)) req.user.deviceIds = [];
                if (!req.user.deviceIds.includes(deviceId)) req.user.deviceIds.push(deviceId);
            }
        }
    }

    console.log(`📥 [Sync Push] ${operations.length} op(s) de l'utilisateur ${userId}`);

    if(req.intelAtomic){
        // Ne pas journaliser les montants ou les libellés en cas de nouvelle tentative.
        req.body={batchId:req.body.batchId,count:operations.length};
        const { atomicPush }=require('./intelAtomic');
        try {
            const results=await atomicPush({operations,batchId:req.body.batchId,userId,model:entity=>getModelForEntity(req,entity)});
            return sendResponse(res,{results,errors:[],syncedCount:results.length,batchId:req.body.batchId},'Liste synchronisée');
        } catch(error) {
            const invalid=error.message.startsWith('Lot Intel');
            if(!invalid) console.warn('[Sync Intel] Échec de transaction',error.name,error.codeName||error.code);
            if(error.code===20) return res.status(503).json({success:false,code:'TRANSACTIONS_UNAVAILABLE',error:'Le serveur MongoDB ne permet pas les transactions groupées. La liste reste sur cet appareil.'});
            return res.status(invalid?409:503).json({success:false,error:invalid?error.message:'Transaction indisponible. Liste conservée sur cet appareil.'});
        }
    }
    const results = [];
    const errors  = [];
    let lastSyncAtUpdated = false;

    for (const op of operations) {
        try {
            const { entity, localId: rawLocalId, operation, payload } = op;
            const localId = normalizeLocalId(rawLocalId);

            const isBusiness = BUSINESS_ENTITIES.has(entity);

            // Enforcement backend : les entités Business nécessitent un plan
            // Premium/Business, OU l'accès à un workspace Business actif
            // (la collaboration est payée par le propriétaire).
            if (isBusiness && !hasMinPlan(req.user, 'premium') && !workspaceCollaboration) {
                errors.push({ entity, localId, error: 'Fonctionnalité Business réservée à un abonnement Premium ou Business', code: 'PLAN_REQUIRED' });
                continue;
            }
            if (localId === null) {
                errors.push({ entity, localId: rawLocalId, error: 'localId invalide ou manquant' });
                continue;
            }
            const deviceId = payload?.deviceId || null;

            const Model = getModelForEntity(req, entity);
            if (!Model) {
                errors.push({ entity, localId, error: 'Entité non supportée' });
                continue;
            }

            // Portée des données :
            // - entités Business → propriétaire du workspace + workspaceId (partagé) ;
            // - entités personnelles → toujours privées à l'utilisateur (mode solo).
            // Si le workspace n'est plus collaboratif (plan expiré), on retombe en
            // solo pour ne jamais bloquer la synchronisation.
            let scopeUserId = userId;
            let workspaceId = null;
            if (isBusiness) {
                const ownership = resolvePushOwnership({
                    userId,
                    workspace: tenant.workspace,
                    ownerPlan: tenant.ownerPlan,
                });
                if (ownership.ok) {
                    scopeUserId = ownership.ownerId;
                    workspaceId = ownership.workspaceId;
                }
            }

            // Liste noire des champs serveur : un payload client ne doit jamais
            // pouvoir écraser _id, userId, workspaceId, les timestamps ou la version.
            const { _id, userId: _ignoredUserId, workspaceId: _ignoredWorkspaceId, createdAt, updatedAt, __v, ...safePayload } = payload || {};
            // Compatibilité avec les anciens clients web et leurs files hors ligne.
            if (entity === 'intel_note' && safePayload.kind === 'rappel') safePayload.kind = 'reminder';
            if (entity === 'savings_goal' && !safePayload.status) delete safePayload.status;
            if (entity === 'transaction' && safePayload.expenseKind === '') delete safePayload.expenseKind;
            // Les mises à jour par opérateur ne valident pas les énumérations par défaut.
            if (operation !== 'DELETE') {
                const checks = {
                    intel_note: ['kind','status'], transaction: ['moduleType','expenseKind'],
                    savings_goal: ['status'], recurring_flow: ['frequency'],
                };
                for (const field of checks[entity] || []) {
                    const value = safePayload[field];
                    const options = Model.schema?.path?.(field)?.options?.enum;
                    if (value !== undefined && options && !options.includes(value)) throw Error('Valeur invalide pour '+field);
                }
            }
            const dataWithUser = { ...safePayload, userId: scopeUserId, localId, deviceId };
            if (workspaceId != null) dataWithUser.workspaceId = workspaceId;
            const variants = idVariants(localId);

            // ── INSERT ──────────────────────────────────────────────────────
            if (operation === 'INSERT') {
                const candidates = await findCandidates(Model, scopeUserId, variants);
                const sameRecord = candidates.find(d => contentEquals(d, dataWithUser));

                if (sameRecord) {
                    // Idempotence ou ré-écriture du MÊME enregistrement →
                    // on met à jour en conservant le localId canonique existant.
                    const updated = await Model.findOneAndUpdate(
                        { _id: sameRecord._id },
                        { $set: dataWithUser },
                        { returnDocument: 'after' }
                    );
                    results.push({ entity, localId, serverId: updated._id, status: 'created' });

                    // Invoice : garantir unicité du numéro même sur mise à jour
                    if (entity === 'invoice' && dataWithUser.invoiceNumber) {
                        await Model.updateOne(
                            { _id: updated._id },
                            { $set: { invoiceNumber: await nextFreeInvoiceNumber(req, Model, scopeUserId, dataWithUser.invoiceNumber, updated._id) } }
                        );
                    }

                } else if (candidates.length > 0) {
                    // ╔═══════════════════════════════════════════════════════╗
                    // ║  COLLISION INTER-APPAREILS (différent contenu)       ║
                    // ║  → On préserve les DEUX enregistrements.            ║
                    // ║  → Le nouveau document reçoit un localId unique       ║
                    // ║    dérivé de sha1 pour ne pas écraser l'original.     ║
                    // ║  → Le localId original est stocké dans `aliases`      ║
                    // ║    pour que les futurs UPDATE/DELETE retrouvent bien   ║
                    // ║    le bon document via ce localId.                   ║
                    // ╚═══════════════════════════════════════════════════════╝
                    const newLocalId = await allocateUniqueLocalId(Model, scopeUserId, localId, deviceId);
                    const created = await Model.findOneAndUpdate(
                        { localId: newLocalId, userId: scopeUserId, deviceId },
                        { $set: { ...dataWithUser, localId: newLocalId },
                          $addToSet: { aliases: String(localId) } },
                        { returnDocument: 'after', upsert: true }
                    );
                    // echo le localId ORIGINAL pour que l'app confirme l'op
                    // (confirmedKeys se base sur `entity|localId` côté client)
                    results.push({ entity, localId, serverId: created._id, status: 'created', reassignedLocalId: newLocalId });

                    // Invoice : garantir unicité
                    if (entity === 'invoice' && dataWithUser.invoiceNumber) {
                        await Model.updateOne(
                            { _id: created._id },
                            { $set: { invoiceNumber: await nextFreeInvoiceNumber(req, Model, scopeUserId, dataWithUser.invoiceNumber, created._id) } }
                        );
                    }

                } else {
                    // Nouveau document → insert upsert classique
                    const created = await Model.findOneAndUpdate(
                        { localId: variants[0] ?? localId, userId: scopeUserId, deviceId },
                        { $set: dataWithUser },
                        { returnDocument: 'after', upsert: true }
                    );
                    results.push({ entity, localId, serverId: created._id, status: 'created' });

                    if (entity === 'invoice' && dataWithUser.invoiceNumber) {
                        await Model.updateOne(
                            { _id: created._id },
                            { $set: { invoiceNumber: await nextFreeInvoiceNumber(req, Model, scopeUserId, dataWithUser.invoiceNumber, created._id) } }
                        );
                    }
                }

            // ── UPDATE ─────────────────────────────────────────────────────
            } else if (operation === 'UPDATE') {
                const query = payload.serverId
                    ? { _id: payload.serverId, userId: scopeUserId }
                    : { userId: scopeUserId, $or: [{ localId: { $in: variants } }, { aliases: { $in: variants } }] };

                let existing;
                if (payload.serverId) {
                    existing = await Model.findOne(query);
                } else {
                    const candidates = await Model.find(query).lean();
                    // Préférer le document dont le contenu correspond à l'incoming
                    existing = candidates.find(d => contentEquals(d, dataWithUser)) || candidates[0] || null;
                    if (existing) existing = await Model.findOne({ _id: existing._id });
                }

                if (!existing) {
                    // UPSERT : le client envoie un UPDATE alors que le serveur
                    // n'a jamais vu ce document. Cas réel et fréquent :
                    //   - enregistrement créé hors ligne sur un autre appareil ;
                    //   - donnée créée avant que le client ne mette l'entité
                    //     en file (les INSERT manquants sont alors joués en UPDATE).
                    // Échouer ici perdait définitivement la donnée.
                    //
                    // Sûr vis-à-vis des suppressions : findCandidates ne filtre
                    // PAS `deleted`, donc un enregistrement soft-deleted aurait
                    // été trouvé plus haut. existing === null implique donc
                    // qu'aucun document (ni vivant ni tombstone) n'existe, et
                    // cette branche ne peut pas ressusciter une suppression.
                    //
                    // Seule la dernière sous-branche de l'INSERT est atteignable
                    // ici : `candidates` est vide, donc ni `sameRecord` ni la
                    // collision inter-appareils ne peuvent s'appliquer.
                    const created = await Model.findOneAndUpdate(
                        { localId: variants[0] ?? localId, userId: scopeUserId, deviceId },
                        { $set: dataWithUser },
                        { returnDocument: 'after', upsert: true }
                    );
                    results.push({ entity, localId, serverId: created._id, status: 'created' });
                    continue;
                }

                // Notes/rappels Intel : règle de conflit déterministe quand deux
                // appareils modifient la même note hors ligne. L'horodatage de
                // modification client (clientUpdatedAt) le plus récent gagne ;
                // à égalité, le deviceId le plus grand gagne. Le client perdant
                // reçoit la version gagnante et l'applique en local.
                if (entity === 'intel_note') {
                    const incomingTs = dataWithUser.clientUpdatedAt == null ? null : Number(dataWithUser.clientUpdatedAt);
                    const existingTs = existing.clientUpdatedAt == null ? null : Number(existing.clientUpdatedAt);
                    if (incomingTs != null && existingTs != null && Number.isFinite(incomingTs) && Number.isFinite(existingTs)) {
                        const incomingDevice = String(dataWithUser.deviceId || '');
                        const existingDevice = String(existing.deviceId || '');
                        const incomingWins = incomingTs > existingTs || (incomingTs === existingTs && incomingDevice > existingDevice);
                        if (!incomingWins) {
                            results.push({
                                entity,
                                localId,
                                serverId: existing._id,
                                status: 'conflict_server_wins',
                                serverData: {
                                    localId: existing.localId,
                                    kind: existing.kind === 'rappel' ? 'reminder' : existing.kind,
                                    clientUpdatedAt: existing.clientUpdatedAt,
                                    title: existing.title,
                                    content: existing.content ?? '',
                                    remindAt: existing.remindAt || null,
                                    status: existing.status || 'active',
                                    createdAt: existing.createdAt,
                                    updatedAt: existing.updatedAt,
                                },
                            });
                            continue;
                        }
                    }
                }

                const updated = await Model.findOneAndUpdate(
                    { _id: existing._id },
                    { $set: dataWithUser },
                    { returnDocument: 'after' }
                );
                results.push({ entity, localId, serverId: updated._id, status: 'updated' });

                if (entity === 'invoice' && dataWithUser.invoiceNumber) {
                    await Model.updateOne(
                        { _id: updated._id },
                        { $set: { invoiceNumber: await nextFreeInvoiceNumber(req, Model, scopeUserId, dataWithUser.invoiceNumber, updated._id) } }
                    );
                }

            // ── DELETE ─────────────────────────────────────────────────────
            } else if (operation === 'DELETE') {
                const query = payload.serverId
                    ? { _id: payload.serverId, userId: scopeUserId }
                    : { userId: scopeUserId, $or: [{ localId: { $in: variants } }, { aliases: { $in: variants } }] };

                let existing;
                if (payload.serverId) {
                    existing = await Model.findOne(query);
                } else {
                    const candidates = await Model.find(query).lean();
                    // Pour un DELETE sans serverId, préférer le doc dont
                    // localId correspond exactement (propriétaire original)
                    existing = candidates.find(d => variants.includes(d.localId)) || candidates[0] || null;
                    if (existing) existing = await Model.findOne({ _id: existing._id });
                }

                if (!existing) {
                    // Un DELETE sur un document déjà absent atteint l'état
                    // recherché : c'est un succès, pas une erreur. Le traiter
                    // comme un échec faisait boucler l'opération dans la file
                    // jusqu'au dead-letter, alors qu'il n'y a rien à corriger.
                    // Cas réel : un flux créé puis supprimé hors ligne, dont
                    // l'INSERT n'a jamais abouti.
                    results.push({ entity, localId, status: 'already_absent' });
                    continue;
                }

                await Model.findOneAndUpdate(
                    { _id: existing._id },
                    { $set: { deleted: true, deletedAt: new Date() } },
                    { returnDocument: 'after' }
                );
                results.push({ entity, localId, status: 'deleted' });
            }
        } catch (error) {
            console.error(`[Sync Push] Erreur ${op.entity}:`, error.message);
            errors.push({ entity: op.entity, localId: op.localId, error: error.message });
        }
    }

    // Mettre à jour lastSyncAt uniquement si au moins une opération a réussi.
    try {
        const User = req.getModel('User');
        if (results.length > 0) {
            await User.findByIdAndUpdate(userId, { lastSyncAt: new Date() });
            lastSyncAtUpdated = true;
        }
    } catch (e) {
        console.warn('[Sync] Impossible de mettre à jour lastSyncAt:', e.message);
    }

    console.log(`✅ [Sync Push] ${results.length} sync, ${errors.length} erreur(s)`);

    // Récompense parrainage
    if (operations.some(op => op.entity === 'transaction' && op.operation === 'INSERT')) {
        require('../../referral/controller/referral.controller')
            .maybeActivateRewardForUser(userId)
            .catch(e => console.warn('[Sync] Récompense parrainage non vérifiée:', e.message));
    }

    sendResponse(res, { results, errors, syncedCount: results.length }, 'Synchronisation terminée');
});

// ─── Pull ─────────────────────────────────────────────────────────────────────

const PULL_CURSOR_VERSION = 1;
const PULL_DEFAULT_LIMIT = 200;
const PULL_MAX_LIMIT = 500;

/** Encode les clés de pagination (une par entité) dans un curseur opaque. */
function encodePullCursor(keysByEntity) {
    return Buffer.from(JSON.stringify({ v: PULL_CURSOR_VERSION, k: keysByEntity }), 'utf8').toString('base64url');
}

/**
 * Décode le curseur de pull :
 *  - opaque (base64url JSON) → { keys } : clé (updatedAt, createdAt, _id) par entité ;
 *  - numérique (anciens clients) → { legacyDate } : équivaut à `since` ;
 *  - illisible → { invalid: true }.
 */
function decodePullCursor(raw) {
    if (!raw) return null;
    const value = String(raw).trim();
    if (!value) return null;
    if (/^\d+$/.test(value)) return { legacyDate: new Date(Number(value)) };
    try {
        const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
        if (parsed && parsed.v === PULL_CURSOR_VERSION && parsed.k && typeof parsed.k === 'object') {
            return { keys: parsed.k };
        }
    } catch (_) { /* curseur illisible */ }
    return { invalid: true };
}

/** Clé de tri stable d'un document : (updatedAt, createdAt, _id). */
function toPullKey(doc) {
    const updated = doc.updatedAt ? new Date(doc.updatedAt).getTime() : 0;
    const rawCreated = doc.createdAt ? new Date(doc.createdAt).getTime() : updated;
    const created = Number.isFinite(rawCreated) ? rawCreated : updated;
    return {
        t: Number.isFinite(updated) ? updated : 0,
        c: created,
        id: String(doc._id ?? ''),
    };
}

/**
 * Filtre keyset : documents strictement après `key` dans l'ordre
 * (updatedAt ASC, createdAt ASC, _id ASC). `_id` est casté en ObjectId quand
 * le schéma l'exige (sinon comparaison de chaînes pour les tests/mocks).
 */
function buildKeysetFilter(key, Model) {
    if (!key || typeof key !== 'object') return null;
    const t = Number(key.t) || 0;
    const c = Number(key.c) || t;
    const updatedAt = new Date(t);
    const createdAt = new Date(c);
    let id = String(key.id ?? '');
    try {
        if (id && Model?.schema?.path?.('_id')?.instance === 'ObjectId' && /^[a-f0-9]{24}$/i.test(id)) {
            id = new (Model.base.Types.ObjectId)(id);
        }
    } catch (_) { /* garde l'identifiant en chaîne */ }
    return {
        $or: [
            { updatedAt: { $gt: updatedAt } },
            { updatedAt, createdAt: { $gt: createdAt } },
            { updatedAt, createdAt, _id: { $gt: id } },
        ],
    };
}

exports.pull = asyncHandler(async (req, res) => {
    const userId    = req.user._id;
    const sinceRaw  = req.query.since ? parseInt(req.query.since, 10) : null;
    const decodedCursor = decodePullCursor(req.query.cursor);
    if (decodedCursor?.invalid) {
        sendResponse(res, null, 'Curseur de synchronisation invalide', false, undefined, 400);
        return;
    }
    // Compatibilité : un curseur numérique historique équivaut à `since`.
    const sinceDate = (sinceRaw ? new Date(sinceRaw) : null) || decodedCursor?.legacyDate || null;
    const cursorKeys = decodedCursor?.keys || null;
    const limit     = Math.min(Math.max(parseInt(req.query.limit, 10) || PULL_DEFAULT_LIMIT, 1), PULL_MAX_LIMIT);

    console.log(`📤 [Sync Pull] userId=${userId} since=${sinceDate || 'le début'} limit=${limit} cursor=${cursorKeys ? 'page' : 'aucun'}`);

    const changes = [];
    const meta    = { total: 0, entities: {}, hasMore: false, nextCursor: null, errors: [] };
    const nextKeys = { ...(cursorKeys || {}) };
    let hasMore = false;

    // Un curseur keyset opaque borne déjà les résultats par entité ; le filtre
    // temporel `since` ne s'applique qu'aux pulls incrémentaux.
    const isIncremental = Boolean(sinceDate);

    // Contexte multi-tenant : les membres d'un ou plusieurs workspaces Business
    // reçoivent aussi les entités Business partagées (plans des propriétaires
    // vérifiés par workspace). Le scope est l'union de tous les espaces actifs.
    const tenant = await resolveSyncTenant(req);
    const workspaceCollaboration = tenant.workspaceIds.length > 0;
    const scopedWorkspaceIds = tenant.workspaceIds;

    for (const [entity, { modelName, schema }] of Object.entries(SCHEMA_MAP)) {
        try {
            if (BUSINESS_ENTITIES.has(entity) && !hasMinPlan(req.user, 'premium') && !workspaceCollaboration) {
                meta.entities[entity] = { total: 0, returned: 0, skipped: 'plan_required' };
                continue;
            }
            const Model = req.getModel(modelName, schema);

            const baseQuery = buildTenantFilter({
                userId,
                workspaceIds: scopedWorkspaceIds,
                incremental: isIncremental,
                since: sinceDate || undefined,
                // Sync par curseur (pages suivantes ou pull incrémental keyset) :
                // les tombstones doivent être renvoyés pour propager les DELETE.
                includeDeleted: Boolean(cursorKeys),
            });

            const totalForEntity = await Model.countDocuments(baseQuery);
            meta.total += totalForEntity;

            const keyset = buildKeysetFilter(cursorKeys?.[entity], Model);
            const query = keyset ? { $and: [baseQuery, keyset] } : baseQuery;

            const fetched = await Model.find(query)
                // Inclure les tombstones (soft-deleted) pour propager les DELETE
                // entre appareils (sinon le pre-hook /^find/ les exclurait).
                .setOptions({ includeDeleted: true })
                .sort({ updatedAt: 1, createdAt: 1, _id: 1 })
                .limit(limit + 1)
                .lean();

            const candidates = Array.isArray(fetched) ? fetched : [];
            const entityHasMore = candidates.length > limit;
            const docs = entityHasMore ? candidates.slice(0, limit) : candidates;
            if (entityHasMore) hasMore = true;

            meta.entities[entity] = { total: totalForEntity, returned: docs.length, hasMore: entityHasMore };
            if (docs.length > 0) {
                nextKeys[entity] = toPullKey(docs[docs.length - 1]);
            }

            // Pour les factures : déduplication `invoiceNumber` dans la réponse
            // afin que le client SQLite UNIQUE ne soit jamais violé.
            const seenInvoiceNumbers = entity === 'invoice' ? new Set() : null;

            for (const doc of docs) {
                const data = { ...doc };
                if (entity === 'intel_note' && data.kind === 'rappel') data.kind = 'reminder';

                // localId fallback (stable, basé sur _id)
                if (data.localId === undefined || data.localId === null) {
                    if (doc._id && typeof doc._id === 'object' && doc._id.toString) {
                        const idStr = String(doc._id);
                        const digest = crypto.createHash('sha1').update(idStr).digest('hex');
                        const num = parseInt(digest.slice(0, 8), 16);
                        data.localId = (num >>> 0) || Date.now();
                    } else {
                        data.localId = Date.now();
                    }
                }

                // Invoice deduplication : renommer dans la réponse ET persister
                // pour que les pulls futurs restent cohérents.
                if (seenInvoiceNumbers && data.invoiceNumber !== null && data.invoiceNumber !== undefined) {
                    let number = String(data.invoiceNumber);
                    if (seenInvoiceNumbers.has(number)) {
                        number = await nextFreeInvoiceNumber(req, Model, doc.userId, number, doc._id, seenInvoiceNumbers);
                        // Persister au mieux-effort (best effort)
                        if (number !== String(data.invoiceNumber)) {
                            await Model.updateOne(
                                { _id: doc._id },
                                { $set: { invoiceNumber: number } }
                            ).catch(() => {});
                        }
                    }
                    seenInvoiceNumbers.add(number);
                    data.invoiceNumber = number;
                }

                changes.push({
                    entity,
                    operation: doc.deleted ? 'DELETE' : 'INSERT',
                    data,
                    cursor: doc.updatedAt ? doc.updatedAt.getTime() : (doc.createdAt?.getTime() || Date.now()),
                    timestamp: doc.updatedAt || doc.createdAt,
                });
            }
        } catch (error) {
            console.error(`[Sync Pull] Erreur ${entity}:`, error.message);
            meta.errors.push(entity);
        }
    }

    meta.hasMore = hasMore;
    // Toujours renvoyer la position atteinte dès qu'au moins une clé existe :
    // le client la stocke comme curseur de reprise (même sur la dernière page),
    // puis la renvoie au pull suivant pour ne récupérer que les nouveautés.
    meta.nextCursor = hasMore || Object.keys(nextKeys).length > 0
        ? encodePullCursor(nextKeys)
        : null;

    console.log(`✅ [Sync Pull] ${changes.length} modification(s) à envoyer (total candidats: ${meta.total}, hasMore=${meta.hasMore})`);
    sendResponse(res, { changes, meta }, 'Modifications récupérées');
});

// ─── Stats ────────────────────────────────────────────────────────────────────
exports.stats = asyncHandler(async (req, res) => {
    const userId = req.user._id;
    const stat   = {};

    // Les stats suivent la même portée que le pull (solo ou workspaces Business).
    const tenant = await resolveSyncTenant(req);
    const workspaceCollaboration = tenant.workspaceIds.length > 0;
    const scopedWorkspaceIds = tenant.workspaceIds;

    for (const [entity, { modelName, schema }] of Object.entries(SCHEMA_MAP)) {
        try {
            // Entité Business hors plan et hors workspace → 0 (jamais exposée).
            if (BUSINESS_ENTITIES.has(entity) && !hasMinPlan(req.user, 'premium') && !workspaceCollaboration) {
                stat[entity] = 0;
                continue;
            }
            const Model = req.getModel(modelName, schema);
            const filter = buildTenantFilter({ userId, workspaceIds: scopedWorkspaceIds });
            stat[entity] = await Model.countDocuments(filter);
        } catch (e) {
            stat[entity] = 0;
        }
    }

    sendResponse(res, { ...stat, lastSync: req.user.lastSyncAt || null }, 'Statistiques de synchronisation');
});
