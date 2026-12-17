/**
 * Routes Workspace — multi-tenant Business Trivida.
 *
 * Base URL: /api/v1/trivida/workspace/
 * Toutes les routes sont authentifiées. L'identité vient du token.
 */
const express = require('express');
const router = express.Router();

const ctrl = require('../controller/workspace.controller');
const { protect } = require('../../../../../dry/middlewares/protection/auth.middleware');
const { withAudit } = require('../../../../../dry/middlewares/audit');
const { requirePlan } = require('../../auth/middleware/entitlement.middleware');

// /me doit être déclaré AVANT /:id pour ne pas être capturé comme un id.
router.get('/me', protect, withAudit('TRIVIDA_WORKSPACE_GET'), ctrl.getMyWorkspace);

// Invitations en attente pour l'utilisateur connecté (invité). AVANT /:id.
router.get('/invitations', protect, withAudit('TRIVIDA_WORKSPACE_INVITATIONS'), ctrl.listMyInvitations);

// Enforcer le plan Business dès la route (défense en profondeur) : le contrôleur
// revalide, mais la création de workspace est le seul point dont l'autorisation
// dépend du plan de l'ACTEUR (les autres routes dépendent du plan du propriétaire).
router.post('/', protect, requirePlan('business'), withAudit('TRIVIDA_WORKSPACE_CREATE'), ctrl.createWorkspace);
router.get('/:id', protect, withAudit('TRIVIDA_WORKSPACE_GET_ONE'), ctrl.getWorkspace);

// Invitation différée (A-BIZ-1) : création par un gestionnaire, puis
// acceptation/refus par l'invité lui-même.
router.post('/:id/members', protect, withAudit('TRIVIDA_WORKSPACE_INVITE'), ctrl.inviteMember);
router.post('/:id/invitations/accept', protect, withAudit('TRIVIDA_WORKSPACE_INVITE_ACCEPT'), ctrl.acceptInvitation);
router.post('/:id/invitations/decline', protect, withAudit('TRIVIDA_WORKSPACE_INVITE_DECLINE'), ctrl.declineInvitation);
router.delete('/:id/members/:userId', protect, withAudit('TRIVIDA_WORKSPACE_REMOVE'), ctrl.removeMember);
router.patch('/:id/members/:userId', protect, withAudit('TRIVIDA_WORKSPACE_ROLE'), ctrl.changeMemberRole);

router.delete('/:id', protect, withAudit('TRIVIDA_WORKSPACE_DELETE'), ctrl.deleteWorkspace);

module.exports = router;
