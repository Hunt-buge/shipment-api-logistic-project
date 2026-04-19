const onboardingService = require('./onboarding.service');

async function onboardAccountUser(req, res) {
    try {
        const {
            phone_number,
            account_name,
            account_type,
            account_profile,
            role,
        } = req.body;

        const result = await onboardingService.onboardAccountUser({
            phone_number,
            account_name,
            account_type,
            account_profile,
            role,
        });

        return res.status(201).json({
            message: 'account_user_onboarded',
            data: {
                user: {
                    id: result.user._id,
                    phone_number: result.user.phone_number,
                    is_phone_verified: result.user.is_phone_verified,
                },
                account: {
                    id: result.account._id,
                    name: result.account.name,
                    account_type: result.account.account_type,
                    account_profile: result.account.account_profile,
                    is_active: result.account.is_active,
                },
                user_role: {
                    id: result.user_role._id,
                    user_id: result.user_role.user_id,
                    account_id: result.user_role.account_id,
                    role: result.user_role.role,
                    is_active: result.user_role.is_active,
                },
            },
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    onboardAccountUser,
};