# 44 — Workspace Business multi-tenant (Mission 4)

**Date :** 2026-12-06

## 1. Objectif
Permettre à un compte Business de partager ses données Business (clients, activités, factures, stock, catalogue, profil) avec des membres invités, avec rôles et isolation, tout en conservant le mode solo pour les comptes Free/Premium.

## 2. Implémentations
- `features/workspace/workspace.service.js` : `canUseCollaboration`, `resolvePushOwnership`, `buildTenantFilter`, `resolveSyncTenant` (utilisé par sync controller).
- `features/workspace/controller/workspace.controller.js` + route.
- `features/workspace/model/workspace.schema.js`.
- `features/auth/device.service.js` : limite d'appareils (Free 1, Premium/Business 3).
- `features/sync/controller/sync.controller.js` :
  - Contexte multi-tenant (`resolveSyncTenant`) : propriétaire du workspace + plan du propriétaire.
  - Entités Business (`customer, activity, invoice, activity_recette, stock, product_catalog, business_profile`) réservées aux plans Premium/Business (ou membres d'un workspace Business actif) → `PLAN_REQUIRED` sinon.
  - Scope des données : Business → propriétaire du workspace + workspaceId (partagé) ; personnelles → toujours privées à l'utilisateur.
  - Fallback solo si le workspace n'est plus collaboratif (plan expiré) : ne bloque jamais la sync.
  - Limite d'appareils enforced avant toute écriture (403 `device_limit_reached`).
- `features/auth/entitlements.registry.js` : `hasMinPlan`, `getEffectivePlan`, `applyExpiration`, `defaultPlanFields`.

## 3. Tests
- Backend `npm run test:unit` : 34 suites / 360 tests (verts), dont `sync.multitenant.test.js`, `workspace.service.test.js`, `workspace.controller.test.js`, `device.service.test.js`.
- Backend `npm run test:security` : 25/25 (verts).

## 4. Limites
- L'invitation de membres et la gestion des rôles (admin/viewer) sont implémentées côté service mais l'UX mobile de gestion d'équipe n'est pas finalisée (à compléter).
- Pas de tests E2E multi-appareils sur émulateur.
- La collaboration Business nécessite un plan Business actif côté propriétaire ; les membres héritent du plan du propriétaire.