// Operator-admin-only partner-account linking surface.
//
// These endpoints are intentionally scoped under /operator and are not
// reachable through the generic /partners surface. Linking a partner to a
// global Shanoo logistics account is an onboarding action performed by
// operator admins on behalf of the platform — it is not a self-serve
// account capability.
//
//   GET  /operator/accounts/:accountId/partner-link-candidates
//   PATCH /operator/partners/:partnerId/link-account
//
// Authorization: authMiddleware + requireOperatorAdmin. The active-account
// context is intentionally NOT enforced here so the operator admin can act
// on candidate partners owned by any account.

const express = require('express');

const partnersController = require('./partners.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const requireOperatorAdmin = require('../../middleware/requireOperatorAdmin');
const validateRequest = require('../../middleware/validateRequest');

const {
    operatorPartnerLinkCandidatesValidation,
    operatorPartnerLinkValidation,
} = require('./partners.validation');

const router = express.Router();

router.get(
    '/accounts/:accountId/partner-link-candidates',
    authMiddleware,
    requireOperatorAdmin,
    operatorPartnerLinkCandidatesValidation,
    validateRequest,
    partnersController.getPartnerLinkCandidates
);

router.patch(
    '/partners/:partnerId/link-account',
    authMiddleware,
    requireOperatorAdmin,
    operatorPartnerLinkValidation,
    validateRequest,
    partnersController.linkPartnerAccount
);

module.exports = router;
