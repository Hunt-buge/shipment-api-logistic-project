const { body } = require('express-validator');
const { messageKeys } = require('../../config/messageKeys');

const updateCurrentOperatorSettingsValidation = [
    body('preferred_logistics_partner_account_id')
        .isMongoId()
        .withMessage(messageKeys.validation.operatorSettingsPreferredLogisticsPartnerInvalid),
];

module.exports = {
    updateCurrentOperatorSettingsValidation,
};
