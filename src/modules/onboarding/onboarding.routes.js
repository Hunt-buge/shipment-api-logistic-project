const express = require('express');
const onboardingController = require('./onboarding.controller');

const router = express.Router();

router.post('/account-user', onboardingController.onboardAccountUser);

module.exports = router;